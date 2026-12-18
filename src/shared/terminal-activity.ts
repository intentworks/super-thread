import type { AppSnapshot } from "./domain";

export function activeTerminalIds(snapshot: AppSnapshot): Set<string> {
  return new Set([
    ...(snapshot.runningCodexSessions ?? []).map((item) => item.terminalId),
    ...(snapshot.terminalPrograms ?? []).filter((item) => item.programs.length > 0).map((item) => item.sessionId)
  ]);
}
