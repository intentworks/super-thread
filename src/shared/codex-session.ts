import type { AppSnapshot, CodexSessionIdentity, CodexSessionRecord } from "./domain";

export function sameCodexSession(a: CodexSessionIdentity, b: CodexSessionIdentity): boolean {
  return a.projectId === b.projectId && a.deviceId === b.deviceId && a.codexSessionId === b.codexSessionId;
}

export function codexResumeUnavailable(snapshot: AppSnapshot, workThreadId: string, record: CodexSessionRecord): string | undefined {
  const thread = snapshot.workThreads.find((item) => item.id === workThreadId);
  if (!thread || thread.status !== "active") return "Continue or reopen this Work Thread before resuming a Codex session.";
  const workspace = snapshot.workspaces.find((item) => item.id === record.workspaceId);
  if (!workspace || workspace.workThreadId !== workThreadId || workspace.projectId !== record.projectId || workspace.deviceId !== record.deviceId) {
    return "The original workspace is no longer available.";
  }
  if (workspace.status !== "ready") return "The original workspace is not ready.";
  if (!snapshot.devices.some((item) => item.id === record.deviceId) || !snapshot.connections.some((item) => item.deviceId === record.deviceId)) {
    return "The original device is no longer available.";
  }
  if (!record.cwd || /[\u0000\r\n]/.test(record.cwd)) return "The recorded working directory is unavailable.";
  return undefined;
}
