import type { AppSnapshot, RunningCodexSession, Session, Workspace } from "@/shared/domain";

export interface ActivityEntry {
  key: string;
  terminal: Session;
  workspace: Workspace;
  title: string;
  context: string;
  tooltip: string;
  codex?: boolean;
  live?: RunningCodexSession;
}

export function activityEntries(snapshot: AppSnapshot): ActivityEntry[] {
  const entries: ActivityEntry[] = [];
  const codexTerminals = new Set<string>();
  const add = (terminalId: string, key: string, title: string, detail: string | undefined, cwd?: string, live?: RunningCodexSession): boolean => {
    const terminal = snapshot.sessions.find((item) => item.id === terminalId && item.status === "running");
    const workspace = snapshot.workspaces.find((item) => item.id === terminal?.workspaceId);
    if (!terminal || !workspace) return false;
    const thread = snapshot.workThreads.find((item) => item.id === workspace.workThreadId);
    const device = snapshot.devices.find((item) => item.id === workspace.deviceId);
    const project = snapshot.projects.find((item) => item.id === workspace.projectId);
    const context = [detail, workspace.name, device?.name, project?.name, thread?.name, thread?.status === "pending" ? "Pending" : undefined].filter(Boolean).join(" · ");
    entries.push({ key, terminal, workspace, title, context, tooltip: [title, context, cwd ?? terminal.cwd, live?.codexSessionId].filter(Boolean).join("\n"), codex: Boolean(live), live });
    return true;
  };
  for (const item of [...(snapshot.runningCodexSessions ?? [])].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))) {
    const terminal = snapshot.sessions.find((session) => session.id === item.terminalId);
    const workspace = snapshot.workspaces.find((workspace) => workspace.id === terminal?.workspaceId);
    const thread = snapshot.workThreads.find((thread) => thread.id === workspace?.workThreadId);
    const saved = thread?.codexSessions?.find((record) => record.codexSessionId === item.codexSessionId &&
      record.projectId === workspace?.projectId && record.deviceId === workspace?.deviceId);
    const title = (item.sessionTitle ?? saved?.sessionTitle) || item.title || saved?.title || `Codex · ${item.codexSessionId.slice(0, 8)}`;
    if (add(item.terminalId, `${item.terminalId}:${item.runId}`, title, terminal?.name, item.cwd, item)) {
      codexTerminals.add(item.terminalId);
    }
  }
  for (const item of snapshot.terminalPrograms ?? []) {
    if (!item.programs.length || codexTerminals.has(item.sessionId)) continue;
    const name = snapshot.sessions.find((session) => session.id === item.sessionId)?.name ?? "Terminal";
    const command = item.programs.join(", ");
    add(item.sessionId, item.sessionId, command, name);
  }
  return entries;
}
