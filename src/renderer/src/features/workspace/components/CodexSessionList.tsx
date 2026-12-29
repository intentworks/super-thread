import type { AutonomousRun } from "@/shared/server-mode";
import type { AppSnapshot, CodexSessionRecord, WorkThread } from "@/shared/domain";
import { taskSessionRecord, codexResumeUnavailable, codexSessionGroups } from "@/shared/codex-session";
import { localTodoDate } from "@/shared/todos";
import { useEffect, useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Loader2, Terminal, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Modal } from "./Modal";

export const recordKey = (record: CodexSessionRecord): string => JSON.stringify([record.projectId, record.deviceId, record.codexSessionId]);
const sessionTitle = (record: CodexSessionRecord): string => record.sessionTitle || record.title || "Untitled session";

export function CodexSessionRow({ record, projectName, deviceName, unavailable, resuming, opening, onResume, onUnlink }: {
  record: CodexSessionRecord;
  projectName: string;
  deviceName: string;
  unavailable?: string;
  resuming: boolean;
  opening: boolean;
  onResume(): void;
  onUnlink?(trigger: HTMLButtonElement): void;
}): React.ReactNode {
  const detailsId = useId();
  const [expanded, setExpanded] = useState(false);
  const title = sessionTitle(record);
  const context = `${projectName} · ${deviceName} · ${record.workspaceName}`;

  return <li>
    <div className="codex-session-row">
      <button type="button" className="codex-session-disclosure no-drag" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setExpanded(!expanded)}>
        <ChevronRight size={14} aria-hidden="true" />
        <span>
          <strong title={title}>{title}</strong>
          <small title={context}>{context}</small>
        </span>
      </button>
      <div className="codex-session-actions no-drag">
        <button type="button" className="button codex-session-resume" disabled={resuming} aria-disabled={Boolean(unavailable)}
          aria-description={unavailable} aria-label={`${opening ? "Opening" : "Resume"} ${title}`} title={unavailable ?? "Resume in terminal"}
          onClick={() => { if (!unavailable) onResume(); }}>
          {opening ? <Loader2 size={14} className="spinning" aria-hidden="true" /> : <Terminal size={14} aria-hidden="true" />}
          <span>{opening ? "Opening…" : "Resume"}</span>
        </button>
        {onUnlink && <button type="button" className="button danger-button codex-session-unlink" title="Remove link" aria-label={`Remove link to ${title}`}
          disabled={resuming} onClick={(event) => onUnlink(event.currentTarget)}>
          <Trash2 size={15} aria-hidden="true" />
          <span>Remove link</span>
        </button>}
      </div>
    </div>
    <div id={detailsId} hidden={!expanded} className="codex-session-details selectable">
      {unavailable && <p>{unavailable}</p>}
      <dl>
        <dt>Project</dt><dd>{projectName}</dd>
        <dt>Device</dt><dd>{deviceName}</dd>
        <dt>Workspace</dt><dd>{record.workspaceName}</dd>
        <dt>Session ID</dt><dd><code>{record.codexSessionId}</code></dd>
        <dt>Directory</dt><dd><code>{record.cwd}</code></dd>
        <dt>First seen</dt><dd><time dateTime={record.firstSeenAt}>{new Date(record.firstSeenAt).toLocaleString()}</time></dd>
        <dt>Last seen</dt><dd><time dateTime={record.lastSeenAt}>{new Date(record.lastSeenAt).toLocaleString()}</time></dd>
      </dl>
    </div>
  </li>;
}

function linkInput(workThreadId: string, { projectId, deviceId, codexSessionId }: CodexSessionRecord) {
  return { workThreadId, projectId, deviceId, codexSessionId };
}

function reportError(cause: unknown): void {
  toast.error(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(cause));
}

export function useCodexSessionResume(workThreadId: string, onOpen?: () => void) {
  const client = useQueryClient();
  const opening = useRef(false);
  const [resuming, setResuming] = useState<string | null>(null);
  const resume = async (record: CodexSessionRecord, taskRunId?: string): Promise<void> => {
    if (opening.current) return;
    opening.current = true;
    setResuming(recordKey(record));
    try {
      const { session } = await window.desktop.resumeCodexSession({
        ...linkInput(workThreadId, record),
        ...(taskRunId && {task: {runId: taskRunId, workspaceId: record.workspaceId}}),
      });
      const latest = await window.desktop.snapshot();
      client.setQueryData(["snapshot"], latest);
      const workspace = latest.workspaces.find((item) => item.id === session.workspaceId);
      if (!workspace) throw new Error("The original workspace is no longer available.");
      const store = useWorkbenchStore.getState();
      store.setActiveSession(workspace.id, session.id);
      onOpen?.();
      store.openWorkspace(workspace);
    } catch (cause) {
      reportError(cause);
    } finally {
      opening.current = false;
      setResuming(null);
    }
  };
  return { resume, resuming };
}

export function TaskCodexSession({ snapshot, run, showTitle, onOpen }: {
  snapshot: AppSnapshot; run: AutonomousRun; showTitle?: boolean; onOpen?(): void;
}) {
  const workspaceId = useWorkbenchStore(state => state.activeWorkspaceId);
  const {resume, resuming} = useCodexSessionResume(run.workThreadId, onOpen);
  const record = taskSessionRecord(snapshot, run, workspaceId);
  if (!record) return run.status === "running" ? <p role="status">Waiting for Codex session ID…</p> : null;
  const unavailable = codexResumeUnavailable(snapshot, run.workThreadId, record, window.desktop.platform === "win32");
  return <div className="task-codex-session">
    {showTitle && <strong>{record.sessionTitle} · {run.status} · {new Date(run.startedAt).toLocaleString()}</strong>}
    <div className="task-line">
      <span className="selectable" title={record.codexSessionId}>Codex · {record.codexSessionId}</span>
      <button type="button" className="button" disabled={!!unavailable || !!resuming}
        title={unavailable ?? "Open this Codex conversation in a new terminal"}
        onClick={() => void resume(record, run.id)}>
        <Terminal size={14}/>{resuming ? "Opening…" : "Resume"}
      </button>
    </div>
    <small>{unavailable ?? `Opens in ${record.workspaceName} · ${record.deviceName}`}</small>
    {run.status === "running" && !unavailable && <small>Resume opens the conversation on the execution device. Sending a message may affect the running task.</small>}
  </div>;
}

export function CodexSessionList({ thread, snapshot, runs = [] }: { thread: WorkThread; snapshot: AppSnapshot; runs?: AutonomousRun[] }): React.ReactNode {
  const client = useQueryClient();
  const { resume, resuming } = useCodexSessionResume(thread.id);
  const [unlinkRequest, setUnlinkRequest] = useState<{ record: CodexSessionRecord; trigger: HTMLButtonElement } | null>(null);
  const [unlinking, setUnlinking] = useState(false);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    const refresh = (): void => setClock(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  const unlink = async (record: CodexSessionRecord): Promise<void> => {
    if (unlinking) return;
    setUnlinking(true);
    try {
      await window.desktop.unlinkCodexSession(linkInput(thread.id, record));
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      setUnlinkRequest(null);
      toast.success("Codex session unlinked");
    } catch (cause) {
      reportError(cause);
    } finally {
      setUnlinking(false);
    }
  };
  const taskRuns = runs;
  const groups = codexSessionGroups(thread.codexSessions ?? []);
  const today = localTodoDate(new Date(clock));
  return <div className="codex-session-list">
    {taskRuns.length > 0 && <section className="codex-date-group">
      <h2>Task sessions</h2>
      {taskRuns.map(run => <TaskCodexSession key={run.id} run={run} snapshot={snapshot} showTitle/>)}
    </section>}
    {!groups.size && !taskRuns.length && <p className="creation-note">No linked Codex sessions. To start recording, enable it in Devices and run Codex in a new terminal in this work thread.</p>}
    {[...groups].map(([day, records]) => {
      return <section key={day ?? "undated"} className="codex-date-group" aria-label={`${day ?? "Unknown date"} Codex sessions`}>
        <h2>{day ? <><time dateTime={day}>{day}</time>{day === today && " · Today"}</> : "Unknown recording date"}</h2>
        <ul>{records.map((record) => <CodexSessionRow key={recordKey(record)}
          projectName={snapshot.projects.find((project) => project.id === record.projectId)?.name ?? record.projectName}
          record={record} deviceName={snapshot.devices.find((device) => device.id === record.deviceId)?.name ?? record.deviceName}
          unavailable={codexResumeUnavailable(snapshot, thread.id, record, window.desktop.platform === "win32")} resuming={resuming !== null} opening={resuming === recordKey(record)}
          onResume={() => void resume(record)} onUnlink={(trigger) => setUnlinkRequest({ record, trigger })} />)}</ul>
      </section>;
    })}
    {unlinkRequest && <Modal open title="Remove Codex session link?" description="The original conversation stays in Codex."
      busy={unlinking} onClose={() => setUnlinkRequest(null)}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        const { trigger } = unlinkRequest;
        (trigger.isConnected ? trigger : document.getElementById(`codex-tab-${thread.id}`))?.focus();
      }}
      onSubmit={(event) => { event.preventDefault(); void unlink(unlinkRequest.record); }}
      footer={<>
        <button type="button" className="button" disabled={unlinking} onClick={() => setUnlinkRequest(null)}>Cancel</button>
        <button type="submit" className="button danger-button" disabled={unlinking}>{unlinking ? "Removing…" : "Remove link"}</button>
      </>}>
      <p className="codex-unlink-title">{sessionTitle(unlinkRequest.record)}</p>
    </Modal>}
  </div>;
}
