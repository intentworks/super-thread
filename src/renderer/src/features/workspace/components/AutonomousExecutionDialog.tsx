import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, CirclePlay, Loader2, Square } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import type { ModeStatus } from "@/shared/server-mode";
import { TaskCodexSession } from "./CodexSessionList";
import { Field, Modal } from "./Modal";
import { toast } from "sonner";

export function AutonomousExecutionDialog({ tasks, thread, snapshot, onClose }: { tasks?: import("@/shared/tasks").TaskView; thread: WorkThread; snapshot: AppSnapshot; onClose(): void }) {
  const client = useQueryClient();
  const current = thread.autonomousExecution;
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [workspaceId, setWorkspaceId] = useState(current?.workspaceId ?? snapshot.workspaces.find((item) => item.workThreadId === thread.id && item.status === "ready")?.id ?? "");
  const [dailyTime, setDailyTime] = useState(current?.dailyTime ?? "22:00");
  const [timeZone, setTimeZone] = useState(current?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
  const [pending, setPending] = useState<"save" | "run-thread" | "cancel-thread" | null>(null);
  const busy = pending !== null;
  const mode = useQuery<ModeStatus>({
    queryKey: ["server-mode"],
    queryFn: () => window.desktop.serverMode({ action: "status" }),
    refetchInterval: 15_000,
  });
  const [latest, ...previous] = [
    ...(tasks?.board.runs ?? []),
    ...(mode.data?.autonomousRuns ?? []).filter(run => run.workThreadId === thread.id && !run.taskId),
  ];
  const queued = tasks?.board.tasks.filter(t => t.status === "queued").length ?? 0;
  const active = tasks?.board.tasks.some(t => t.status === "running") ?? (latest?.status === "running" || latest?.status === "queued");
  const workspaces = snapshot.workspaces.filter((item) => item.workThreadId === thread.id && item.status === "ready");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending("save");
    try {
      await window.desktop.setWorkThreadAutonomy({ id: thread.id, enabled, workspaceId, dailyTime, timeZone });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success(enabled ? "Autonomous execution enabled." : "Autonomous execution paused.");
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save autonomous execution settings.");
    } finally {
      setPending(null);
    }
  }

  async function control(action: "run-thread" | "cancel-thread") {
    setPending(action);
    try {
      if (action === "run-thread") {
        await window.desktop.setWorkThreadAutonomy({ id: thread.id, enabled, workspaceId, dailyTime, timeZone });
        await client.invalidateQueries({ queryKey: ["snapshot"] });
      }
      await window.desktop.serverMode({ action, workThreadId: thread.id });
      await client.invalidateQueries({ queryKey: ["server-mode"] });
      await client.invalidateQueries({ queryKey: ["thread-tasks", thread.id] });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update the autonomous run.");
    } finally {
      setPending(null);
    }
  }

  return <Modal open title="Autonomous execution" description={thread.name} busy={busy} submitLabel="Save" submitDisabled={enabled && !workspaceId || !dailyTime || !timeZone} onClose={onClose} onSubmit={save}>
    <label className="checkbox-field"><input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} /> Run queued tasks automatically</label>
    <Field label="Workspace" hint="The Server runs Codex in this Workspace’s directory.">
      <select value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}>
        <option value="">Choose a ready Workspace</option>
        {workspaceId && !workspaces.some((item) => item.id === workspaceId) && <option value={workspaceId} disabled>Configured Workspace unavailable</option>}
        {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name} · {snapshot.devices.find((device) => device.id === workspace.deviceId)?.name ?? "Device"}</option>)}
      </select>
    </Field>
    <div className="form-row">
      <Field label="Daily run time"><input type="time" value={dailyTime} onChange={(event) => setDailyTime(event.target.value)} /></Field>
      <Field label="Time zone"><input value={timeZone} onChange={(event) => setTimeZone(event.target.value)} /></Field>
    </div>
    <section className="autonomous-run-status" aria-live="polite">
      <div><Bot size={15} /> <strong>{mode.data?.mode === "server" ? "Server" : "Server mode is off"}</strong>{mode.data?.deviceId ? ` · ${snapshot.devices.find((device) => device.id === mode.data?.deviceId)?.name ?? "Server Device"}` : ""}</div>
      {mode.data?.mode !== "server" ? <p>Activate Server mode in Settings to schedule runs.</p> : !mode.data.deviceId ? <p>Select the Server using a saved Device connection so its Device identity is known.</p> : null}
      {pending === "run-thread" ? <p>Starting run…</p> : latest ? (
        <p>
          <strong>{mode.data?.online === false ? "Last known status" : active ? "Current run" : "Latest run"}</strong>
          {latest.task && ` · ${latest.task.title}`}{" · "}{latest.status} · {new Date(latest.startedAt).toLocaleString()}
          {latest.summary && <span>{latest.summary}</span>}
          {latest.error && <span className="autonomous-run-error">{latest.error}</span>}
        </p>
      ) : <p>No runs yet.</p>}
      {latest?.taskId && <TaskCodexSession snapshot={snapshot} run={latest} onOpen={onClose}/>}
      <p>{queued} queued · Only tasks you enqueue can run.</p>
      <div className="autonomous-run-actions">
        <button type="button" className="button" disabled={busy || active || !queued || tasks?.offline || !enabled || mode.data?.mode !== "server" || !mode.data.deviceId} onClick={() => void control("run-thread")}><CirclePlay size={14} /> Run now</button>
        {active && <button type="button" className="button" disabled={busy || tasks?.offline} onClick={() => void control("cancel-thread")}><Square size={13} /> Cancel run</button>}
        {mode.isFetching && <Loader2 className="spinning" size={14} aria-label="Refreshing run status" />}
      </div>
      {previous.length > 0 && (
        <details className="autonomous-run-history" key={latest?.id}>
          <summary>Previous runs</summary>
          <ul>
            {previous.slice(0, 5).map((run) => (
              <li key={run.id}>
                <strong>{run.status}</strong> · {new Date(run.startedAt).toLocaleString()}
                {run.error && <span>{run.error}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  </Modal>;
}
