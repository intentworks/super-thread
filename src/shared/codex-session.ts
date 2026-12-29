import type { AppSnapshot, CodexSessionIdentity, CodexSessionRecord } from "./domain";
import { localTodoDate } from "./todos";

export function codexSessionGroups(records: readonly CodexSessionRecord[]): Map<string | undefined, CodexSessionRecord[]> {
  const timestamp = (record: CodexSessionRecord): number => {
    const time = Date.parse(record.lastSeenAt);
    return Number.isFinite(time) ? time : -Infinity;
  };
  const sorted = [...records].sort((a, b) => timestamp(b) - timestamp(a)
    || a.projectId.localeCompare(b.projectId) || a.deviceId.localeCompare(b.deviceId) || a.codexSessionId.localeCompare(b.codexSessionId));
  const groups = new Map<string | undefined, CodexSessionRecord[]>();
  for (const record of sorted) {
    const time = timestamp(record);
    const day = Number.isFinite(time) ? localTodoDate(new Date(time)) : undefined;
    const group = groups.get(day) ?? [];
    group.push(record);
    groups.set(day, group);
  }
  return groups;
}

export function sameCodexSession(a: CodexSessionIdentity, b: CodexSessionIdentity): boolean {
  return a.projectId === b.projectId && a.deviceId === b.deviceId && a.codexSessionId === b.codexSessionId;
}

export function codexResumeUnavailable(snapshot: AppSnapshot, workThreadId: string, record: CodexSessionRecord,
  localWindows = false): string | undefined {
  const thread = snapshot.workThreads.find((item) => item.id === workThreadId);
  if (!thread || thread.status !== "active") return "Continue or reopen this Work Thread before resuming a Codex session.";
  const workspace = snapshot.workspaces.find((item) => item.id === record.workspaceId);
  if (!workspace || workspace.workThreadId !== workThreadId || workspace.projectId !== record.projectId || workspace.deviceId !== record.deviceId) {
    return "The original workspace is no longer available.";
  }
  if (workspace.status !== "ready") return "The original workspace is not ready.";
  const connection = snapshot.connections.find((item) => item.deviceId === record.deviceId);
  if (!snapshot.devices.some((item) => item.id === record.deviceId) || !connection) {
    return "The original device is no longer available.";
  }
  if (connection.transport === "local" && localWindows) {
    return "Recorded Codex sessions cannot resume on this Windows device.";
  }
  if (!record.cwd || /[\u0000\r\n]/.test(record.cwd)) return "The recorded working directory is unavailable.";
  return undefined;
}

// Derive the directory from this desktop's workspace, never from the Server or IPC.
export function taskSessionRecord(snapshot: AppSnapshot, run: import("./server-mode").AutonomousRun,
  workspaceId?: string | null): CodexSessionRecord | undefined {
  if (!run.codexSessionId || !run.deviceId || !run.workspaceId || !run.projectId) return;
  const current = snapshot.workspaces.find(w => w.id === workspaceId && w.workThreadId === run.workThreadId &&
    w.deviceId === run.deviceId && w.status === "ready");
  const workspace = current ?? snapshot.workspaces.find(w => w.id === run.workspaceId &&
    w.workThreadId === run.workThreadId && w.deviceId === run.deviceId && w.projectId === run.projectId);
  const projectId = workspace?.projectId ?? run.projectId;
  const project = snapshot.projects.find(p => p.id === projectId);
  return {
    codexSessionId: run.codexSessionId, deviceId: run.deviceId, projectId,
    workspaceId: workspace?.id ?? run.workspaceId, workspaceName: workspace?.name ?? "Unavailable workspace",
    deviceName: snapshot.devices.find(d => d.id === run.deviceId)?.name ?? run.deviceId,
    projectName: project?.name ?? projectId, projectCode: project?.code ?? "",
    cwd: workspace?.path ?? "", terminalId: "", firstSeenAt: run.startedAt, lastSeenAt: run.finishedAt ?? run.startedAt,
    sessionTitle: run.task?.title ?? "Autonomous task",
  };
}
