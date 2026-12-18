import type { PluginContext } from "../../../plugins/sdk";
import type { AppSnapshot } from "../../shared/domain";
import { requireWorkspace } from "../application/records";

export function pluginWorkspaceScope(snapshot: AppSnapshot, workspaceId: string): string {
  const workspace = requireWorkspace(snapshot, workspaceId);
  if (workspace.status !== "ready" || workspace.deletion) throw new Error("Workspace unavailable");
  return JSON.stringify([workspace.path, workspace.deviceId, snapshot.connections.find(item => item.deviceId === workspace.deviceId)]);
}

// Copy only v1 fields. Never spread domain objects into guest data.
export function pluginContext(snapshot: AppSnapshot, workspaceId: string): PluginContext {
  const workspace = snapshot.workspaces.find(w => w.id === workspaceId);
  if (!workspace || workspace.status !== "ready" || workspace.deletion) throw new Error("Workspace unavailable");
  const project = snapshot.projects.find(p => p.id === workspace.projectId);
  const device = snapshot.devices.find(d => d.id === workspace.deviceId);
  if (!project || !device) throw new Error("Missing workspace project or device");
  const thread = snapshot.workThreads.find(t => t.id === workspace.workThreadId);
  const sessions = snapshot.sessions.filter(s => s.workspaceId === workspaceId);
  const todos = thread?.todos ?? [];
  const completedTodos = todos.filter(t => t.completedAt).length;
  return {
    workspace: { name: workspace.name, kind: workspace.kind ?? "worktree", branch: workspace.branch, baseBranch: workspace.baseBranch, status: "ready" },
    project: { name: project.name, code: project.code },
    device: { name: device.name, type: device.type, status: device.status },
    thread: thread ? { name: thread.name, status: thread.status } : null,
    stats: {
      totalTerminals: sessions.length, runningTerminals: sessions.filter(s => s.status === "running").length,
      openTodos: todos.length - completedTodos, completedTodos
    }
  };
}
