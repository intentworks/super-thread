import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AppSnapshot } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { activityEntries } from "../activity-entries";
import { ActivityRow } from "./ActivityRow";

export function ActivityList({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const store = useWorkbenchStore();
  const [tooltipKey, setTooltipKey] = useState<string | null>(null);
  const idsFor = (type: "local" | "remote"): string[] => snapshot.sessions.filter((session) => {
    const workspace = snapshot.workspaces.find((item) => item.id === session.workspaceId);
    return session.status === "running" && snapshot.devices.some((device) => device.id === workspace?.deviceId && device.type === type);
  }).map((session) => `${session.id}:${session.pid ?? ""}`).sort();
  const localIds = idsFor("local");
  const remoteIds = idsFor("remote");
  const local = useQuery({
    queryKey: ["terminal-activity", "local", localIds],
    queryFn: () => window.desktop.inspectTerminalActivity({ scope: "local" }),
    enabled: !store.sidebarCollapsed && localIds.length > 0, refetchInterval: 2_000, retry: false
  });
  const remote = useQuery({
    queryKey: ["terminal-activity", "remote", remoteIds],
    queryFn: () => window.desktop.inspectTerminalActivity({ scope: "remote" }),
    enabled: !store.sidebarCollapsed && remoteIds.length > 0, staleTime: 0, refetchOnMount: "always",
    refetchOnWindowFocus: false, refetchOnReconnect: false, retry: false
  });
  const entries = activityEntries(snapshot);
  const unchecked = (snapshot.terminalPrograms ?? []).filter((item) => item.error);
  const refreshing = local.isFetching || remote.isFetching;
  return <nav className="sidebar-scroll no-drag" aria-label="Activity">
    <div className="section-heading activity-heading">
      <h2>Activity <span>{entries.length}</span></h2>
      <button type="button" className="icon-button" aria-label="Refresh terminal activity" title="Refresh terminal activity" disabled={refreshing} onClick={() => {
        if (localIds.length) void local.refetch();
        if (remoteIds.length) void remote.refetch();
      }}><RefreshCw size={13} aria-hidden="true" /></button>
    </div>
    {remoteIds.length > 0 && <p className="sidebar-empty">Remote terminals are checked when you open Activity or refresh.</p>}
    {(local.isError || remote.isError) && <p className="sidebar-empty" role="status">Could not refresh terminal activity. Try Refresh again.</p>}
    {entries.length === 0 && <p className="sidebar-empty">{refreshing ? "Checking terminal activity…" : "No active terminals. Foreground programs occupying the shell and recorded Codex sessions appear here."}</p>}
    <ul className="scope-list activity-list">
      {entries.map((entry) => <ActivityRow key={entry.key} entry={entry}
        selected={store.activeWorkspaceId === entry.workspace.id && store.activeSessionIds[entry.workspace.id] === entry.terminal.id}
        open={tooltipKey === entry.key} onOpen={() => setTooltipKey(entry.key)} onClose={() => setTooltipKey((key) => key === entry.key ? null : key)}
        onSelect={() => { store.openWorkspace(entry.workspace); store.setActiveSession(entry.workspace.id, entry.terminal.id); }} />)}
    </ul>
    {unchecked.length > 0 && <details className="activity-unchecked">
      <summary>Could not check terminals ({unchecked.length})</summary>
      <ul>{unchecked.map((item) => {
        const terminal = snapshot.sessions.find((session) => session.id === item.sessionId);
        const workspace = snapshot.workspaces.find((workspace) => workspace.id === terminal?.workspaceId);
        return <li key={item.sessionId}><strong>{workspace?.name} / {terminal?.name}</strong><span>{item.error}</span></li>;
      })}</ul>
    </details>}
  </nav>;
}
