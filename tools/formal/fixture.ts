import { EventEmitter } from "node:events";
import { join } from "node:path";
import { JsonStore } from "../../src/main/persistence/json-store";
import { WorkspaceService, type WorkspaceGitRuntime } from "../../src/main/application/workspace-service";
import type { TerminalRuntime } from "../../src/main/runtime/terminal-runtime";
import type { Session, Workspace } from "../../src/shared/domain";

export const dates = { createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" };
export const ws: Workspace = { ...dates, id: "ws", name: "ws", projectId: "project", checkoutId: "checkout",
  deviceId: "dev_local", workThreadId: "t", kind: "main", path: "/repo", branch: "main", baseBranch: "main", status: "ready" };

export function runtime() {
  const live = new Map<string, number>();
  return Object.assign(new EventEmitter(), {
    live, generation: 0, fail: false,
    has: (id: string) => live.has(id),
    async create(session: Session) {
      if (this.fail) throw Error("offline");
      live.set(session.id, ++this.generation);
      return this.generation;
    },
    kill(id: string) { live.delete(id); },
    attach: () => ({ data: "", sequence: 0 }), resize() {}, write() {}
  });
}
export function serviceFor(store: JsonStore, pty: ReturnType<typeof runtime>, overrides: Partial<WorkspaceGitRuntime> = {}) {
  const unexpected = async () => { throw Error("Unexpected external operation"); };
  return new WorkspaceService(store, pty as unknown as TerminalRuntime, () => ({
    clone: unexpected, inspect: unexpected, linkWorktreePaths: unexpected, createWorktree: unexpected,
    listWorkspaceLinkCandidates: unexpected, inspectWorkspaceDeleteRisk: unexpected, deleteWorktree: unexpected, ...overrides
  }), undefined, { sync() {}, statuses: () => [], reconnectAll() {}, setReconnectEnabled() {}, stop() {} },
    () => ({ run: unexpected }));
}
export async function fixture(root: string, git: Partial<WorkspaceGitRuntime> = {}) {
  const file = join(root, "state.json");
  const store = new JsonStore(file);
  const pty = runtime();
  const service = serviceFor(store, pty, git);
  await service.initialize();
  await store.update(d => {
    d.projects.push({ ...dates, id: "project", name: "Repo", code: "repo" });
    d.checkouts.push({ ...dates, id: "checkout", projectId: "project", deviceId: "dev_local", path: "/repo", defaultBranch: "main" });
  });
  await service.createWorkThread({ name: "Work", content: "Notes" }, "t");
  return { service, file, store, pty };
}

export function gate() {
  let release!: () => void;
  const waiting = new Promise<void>(resolve => release = resolve);
  return { release, waiting };
}
