import type { AppSnapshot, CodexSessionRecord, WorkThread } from "@/shared/domain";
import { codexResumeUnavailable } from "@/shared/codex-session";
import { useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Terminal } from "lucide-react";
import { toast } from "sonner";
import { useWorkbenchStore } from "../../../state/workbench-store";

const recordKey = (record: CodexSessionRecord): string => JSON.stringify([record.projectId, record.deviceId, record.codexSessionId]);

function ResumeButton({ record, unavailable, busy, opening, onResume }: { record: CodexSessionRecord; unavailable?: string; busy: boolean; opening: boolean; onResume(): void }): React.ReactNode {
  const reasonId = useId();
  return <div className="codex-session-actions no-drag">
    <button type="button" className="button" disabled={busy} aria-disabled={Boolean(unavailable)} aria-describedby={unavailable ? reasonId : undefined}
      aria-label={`${opening ? "Opening…" : "Resume"} Codex session ${record.codexSessionId}`} onClick={() => { if (!unavailable) onResume(); }}>
      {opening ? <Loader2 size={14} className="spinning" aria-hidden="true" /> : <Terminal size={14} aria-hidden="true" />} {opening ? "Opening…" : "Resume"}
    </button>
    {unavailable && <span id={reasonId} className="codex-session-hint">{unavailable}</span>}
  </div>;
}

export function CodexSessionList({ thread, snapshot }: { thread: WorkThread; snapshot: AppSnapshot }): React.ReactNode {
  const client = useQueryClient();
  const opening = useRef(false);
  const [resuming, setResuming] = useState<string | null>(null);
  const resume = async (record: CodexSessionRecord): Promise<void> => {
    if (opening.current) return;
    opening.current = true;
    setResuming(recordKey(record));
    try {
      const { session } = await window.desktop.resumeCodexSession({ workThreadId: thread.id, projectId: record.projectId, deviceId: record.deviceId, codexSessionId: record.codexSessionId });
      const latest = await window.desktop.snapshot();
      client.setQueryData(["snapshot"], latest);
      const workspace = latest.workspaces.find((item) => item.id === session.workspaceId);
      if (!workspace) throw new Error("The original workspace is no longer available.");
      const store = useWorkbenchStore.getState();
      store.setActiveSession(workspace.id, session.id);
      store.openWorkspace(workspace);
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(cause));
    } finally {
      opening.current = false;
      setResuming(null);
    }
  };
  const sessions = thread.codexSessions ?? [];
  const groups = new Map<string, CodexSessionRecord[]>();
  for (const session of sessions) {
    const group = groups.get(session.projectId) ?? [];
    group.push(session);
    groups.set(session.projectId, group);
  }
  return <div className="codex-session-list selectable">
    <p>{sessions.length} Codex {sessions.length === 1 ? "session" : "sessions"} · grouped by project</p>
    <p className="codex-session-hint">Only sessions observed after recording was enabled are listed. Resuming a recorded session does not add another entry. Session names are shown when available, otherwise the first observed prompt summary.</p>
    {!sessions.length && <p>No Codex sessions recorded. Enable Codex session recording in Devices, then run codex in a new embedded terminal belonging to this Work Thread. Recent Codex versions record shared-daemon sessions while keeping desktop sharing. If unavailable, update Codex or explicitly use --no-daemon with trusted SuperThread hooks in Codex /hooks.</p>}
    {[...groups].map(([projectId, records]) => {
      const project = snapshot.projects.find((item) => item.id === projectId);
      const first = records[0]!;
      return <section key={projectId} className="codex-project-group" aria-label={`${project?.name ?? first.projectName} Codex sessions`}>
        <h2>{project?.name ?? first.projectName} <span>{project?.code ?? first.projectCode} · {records.length}</span></h2>
        <ul>{[...records].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt)).map((record) => <li key={`${record.deviceId}:${record.codexSessionId}`}>
          <strong>{record.sessionTitle || record.title || "Untitled Codex session"}</strong>
          {!record.sessionTitle && record.title && <span className="codex-session-hint">提问摘要</span>}
          <code>{record.codexSessionId}</code>
          <span>{snapshot.devices.find((device) => device.id === record.deviceId)?.name ?? record.deviceName} · {record.workspaceName}</span>
          <code>{record.cwd}</code>
          <span>First observed: <time dateTime={record.firstSeenAt}>{new Date(record.firstSeenAt).toLocaleString()}</time></span>
          <span>Last observed: <time dateTime={record.lastSeenAt}>{new Date(record.lastSeenAt).toLocaleString()}</time></span>
          <ResumeButton record={record} unavailable={codexResumeUnavailable(snapshot, thread.id, record)} busy={resuming !== null} opening={resuming === recordKey(record)} onResume={() => void resume(record)} />
        </li>)}</ul>
      </section>;
    })}
  </div>;
}
