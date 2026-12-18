import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { AppSnapshot, Workspace, WorkThread } from "@/shared/domain";
import { useWorkbenchStore, type WorkspaceScope } from "../../state/workbench-store";
import { visibleWorkspaces } from "./selection";

export type WorkspacePage =
  | Exclude<WorkspaceScope, { type: "project" | "work-thread" }>
  | { type: "document"; thread: WorkThread }
  | { type: "workspace"; workspace: Workspace; thread?: WorkThread }
  | { type: "empty-project"; title: string };

export function resolveWorkspacePage(snapshot: AppSnapshot, scope: WorkspaceScope, selectedId: string | null): WorkspacePage {
  switch (scope.type) {
    case "all-workspaces": {
      const workspace = selectedId && visibleWorkspaces(snapshot, scope).find(item => item.id === selectedId);
      return workspace ? { type: "workspace", workspace } : scope;
    }
    case "project": {
      const candidates = visibleWorkspaces(snapshot, scope);
      const workspace = candidates.find(item => item.id === selectedId) ?? candidates[0];
      if (workspace) return { type: "workspace", workspace };
      const project = snapshot.projects.find(item => item.id === scope.id);
      return { type: "empty-project", title: project?.name || "Workspaces" };
    }
    case "work-thread": {
      const thread = snapshot.workThreads.find(item => item.id === scope.id);
      if (!thread) return { type: "all-work-threads" };
      if (selectedId) {
        const candidates = visibleWorkspaces(snapshot, scope);
        const workspace = candidates.find(item => item.id === selectedId) ?? candidates[0];
        if (workspace) return { type: "workspace", workspace, thread };
      }
      return { type: "document", thread };
    }
    default: return scope;
  }
}

export function useWorkspacePage(snapshot: AppSnapshot): WorkspacePage {
  const client = useQueryClient();
  const scope = useWorkbenchStore(state => state.scope);
  const selectedId = useWorkbenchStore(state => state.activeWorkspaceId);
  const page = resolveWorkspacePage(snapshot, scope, selectedId);
  const resolvedId = page.type === "workspace" ? page.workspace.id : null;

  useEffect(() => {
    const { activeSessionIds, scope, showAllWorkThreads } = useWorkbenchStore.getState();
    // Validate on snapshot changes. A newly created thread may be selected before its refresh arrives.
    if (scope.type === "work-thread" && !snapshot.workThreads.some(thread => thread.id === scope.id)) showAllWorkThreads();
    const valid = new Set(snapshot.workspaces.map(workspace => workspace.id));
    const entries = Object.entries(activeSessionIds).filter(([id]) => valid.has(id));
    if (entries.length !== Object.keys(activeSessionIds).length) {
      useWorkbenchStore.setState({ activeSessionIds: Object.fromEntries(entries) });
    }
  }, [snapshot.workspaces, snapshot.workThreads]);

  useEffect(() => {
    if (resolvedId === selectedId || client.getQueryData(["snapshot"]) !== snapshot) return;
    const current = useWorkbenchStore.getState();
    if (current.scope !== scope || current.activeWorkspaceId !== selectedId) return;
    if (scope.type === "work-thread" && page.type === "all-work-threads") return;
    current.setActiveWorkspace(resolvedId);
  }, [client, snapshot, scope, page.type, resolvedId, selectedId]);
  return page;
}
