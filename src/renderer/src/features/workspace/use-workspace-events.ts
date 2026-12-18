import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { DesktopBridge, MenuAction } from "@/shared/contract";
import { useWorkbenchStore } from "../../state/workbench-store";

function handleMenuAction(action: MenuAction): void {
  const store = useWorkbenchStore.getState();
  if (store.dialog) return;
  if (action === "settings") return store.showSettings();
  if (store.settingsOpen) return;
  switch (action) {
    case "new-work-thread": return store.openDialog("workThread");
    case "new-workspace": return store.openWorkspaceDialog(store.scope.type === "work-thread" ? store.scope.id : undefined);
    case "add-project": return store.openDialog("project");
    case "add-device": return store.openDialog("device");
    // Terminal and tab commands belong to their visible panes.
  }
}

type WorkspaceEvents = Pick<DesktopBridge, "onBrowserCreated" | "onMenuAction"> & {
  plugins: { filePreview: Pick<DesktopBridge["plugins"]["filePreview"], "onCreated"> };
};

export function subscribeWorkspaceEvents(bridge: WorkspaceEvents, refresh: () => Promise<void>, blocked = false): () => void {
  let latest = 0;
  const selectCreatedTab = async ({ workspaceId, id }: { workspaceId: string; id: string }): Promise<void> => {
    const request = ++latest;
    const before = useWorkbenchStore.getState();
    await refresh();
    const current = useWorkbenchStore.getState();
    // A late refresh must not redirect a newer workspace or tab selection.
    if (request !== latest || current.scope !== before.scope || current.activeWorkspaceId !== workspaceId ||
        current.activeSessionIds[workspaceId] !== before.activeSessionIds[workspaceId]) return;
    current.setActiveSession(workspaceId, id);
  };
  const offBrowser = bridge.onBrowserCreated(selectCreatedTab);
  const offFile = bridge.plugins.filePreview.onCreated(selectCreatedTab);
  const offMenu = bridge.onMenuAction(action => { if (!blocked) handleMenuAction(action); });
  return () => {
    latest++;
    offBrowser();
    offFile();
    offMenu();
  };
}

export function useWorkspaceEvents(blocked = false): void {
  const client = useQueryClient();
  useEffect(() => subscribeWorkspaceEvents(window.desktop, () => client.invalidateQueries({ queryKey: ["snapshot"] }), blocked), [client, blocked]);
}
