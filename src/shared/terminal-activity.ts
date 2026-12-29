import type { AppSnapshot, RunningCodexSession } from "./domain";

export function activeTerminalIds(snapshot: AppSnapshot): Set<string> {
  return new Set([
    ...(snapshot.runningCodexSessions ?? []).map((item) => item.terminalId),
    ...(snapshot.terminalPrograms ?? []).filter((item) => item.programs.length > 0).map((item) => item.sessionId)
  ]);
}

export function availableForContext(snapshot: AppSnapshot, item: RunningCodexSession) {
  const session = snapshot.sessions.find(s => s.id === item.terminalId && s.status === "running");
  const workspace = snapshot.workspaces.find(w => w.id === session?.workspaceId);
  if (!item.idleVersion || !workspace || workspace.status !== "ready" || workspace.deletion ||
      !snapshot.devices.some(d => d.id === workspace.deviceId && d.codexRecordingEnabled) ||
      snapshot.runningCodexSessions?.filter(i => i.terminalId === item.terminalId).length !== 1) return false;
  return true;
}
