import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkspaceService, type WorkspaceGitRuntime } from "../src/main/application/workspace-service";
import { sortedWorkThreads } from "../src/shared/work-thread-order";
import { JsonStore } from "../src/main/persistence/json-store";
import { ProcessCommandRunner, type CommandRunner } from "../src/main/runtime/command-runner";
import { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { CURRENT_SCHEMA_VERSION, emptySnapshot, type Session } from "../src/shared/domain";
import { defaultAppSettings } from "../src/shared/app-settings";

test("creation persists the submitted document atomically and settings never rewrite it", async () => {
  const { service, store } = await setup();
  const content = "\n## Goal\n\nSearchable description 描述\n\n";
  await service.createWorkThread({ name: "Defined", content });
  const thread = service.snapshot().workThreads[0]!;
  assert.equal(thread.document, content);
  assert.equal(thread.documentUpdatedAt, thread.createdAt);
  await service.saveSettings({ ...defaultAppSettings(), workThreadTemplate: "New template", workThreadReminderDays: 2, workThreadStrongReminderDays: 5 });
  assert.deepEqual(service.snapshot().workThreads[0], thread);
  await service.createWorkThread({ name: "Empty", content: "" });
  await service.createWorkThread({ name: "Legacy caller" });
  assert.equal(service.snapshot().workThreads[1]!.document, "");
  assert.equal(service.snapshot().workThreads[2]!.document, "");
  assert.equal(store.snapshot().workThreads[0]!.document, content);
});

test("embedded Markdown images survive restart and a stale document save", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-image-"));
  const path = join(directory, "state.json");
  const service = new WorkspaceService(new JsonStore(path));
  await service.initialize();
  const id = await service.createWorkThread({ name: "Screenshots", content: "" });
  const content = "![image](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==)";
  await service.saveWorkThreadDocument({ id, baseRevision: 0, content });
  const stale = await service.saveWorkThreadDocument({ id, baseRevision: 0, content: "old" });
  assert.equal(stale.status, "conflict");
  assert.equal(stale.content, content);
  assert.equal((await new JsonStore(path).load()).workThreads[0]?.document, content);
});

test("settings updates and document saves preserve both writes and survive reload", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-settings-"));
  const path = join(directory, "state.json");
  const service = new WorkspaceService(new JsonStore(path));
  await service.initialize();
  await service.createWorkThread({ name: "Concurrent", content: "Before" });
  const thread = service.snapshot().workThreads[0]!;
  const settings = { ...defaultAppSettings(), workThreadTemplate: "", workThreadReminderDays: 1, workThreadStrongReminderDays: 4 };
  await Promise.all([
    service.saveSettings(settings),
    service.saveWorkThreadDocument({ id: thread.id, baseRevision: 0, content: "After" })
  ]);
  const loaded = await new JsonStore(path).load();
  assert.deepEqual(loaded.settings, settings);
  assert.equal(loaded.workThreads[0]!.document, "After");
  await assert.rejects(() => service.saveSettings({ ...settings, workThreadReminderDays: 5 }));
  assert.deepEqual(service.snapshot().settings, settings);
});

test("failed writes leave settings and creation unchanged and permit a complete retry", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-settings-failure-"));
  const path = join(directory, "state.json");
  const service = new WorkspaceService(new JsonStore(path));
  await service.initialize();
  const before = service.snapshot();
  await mkdir(`${path}.tmp`);
  const settings = { ...defaultAppSettings(), workThreadTemplate: "Retry template" };
  await assert.rejects(() => service.saveSettings(settings));
  await assert.rejects(() => service.createWorkThread({ name: "Retry", content: "Complete document" }));
  assert.deepEqual(service.snapshot(), before);
  await rm(`${path}.tmp`, { recursive: true });
  await service.saveSettings(settings);
  await service.createWorkThread({ name: "Retry", content: "Complete document" });
  const loaded = await new JsonStore(path).load();
  assert.deepEqual(loaded.settings, settings);
  assert.equal(loaded.workThreads[0]!.document, "Complete document");
});

async function setup(gitRuntime?: WorkspaceGitRuntime, terminals?: TerminalRuntime, commandRunner?: CommandRunner): Promise<{ service: WorkspaceService; store: JsonStore }> {
  const directory = await mkdtemp(join(tmpdir(), "superthread-work-thread-"));
  const store = new JsonStore(join(directory, "state.json"));
  const service = new WorkspaceService(store, terminals, gitRuntime ? () => gitRuntime : undefined, undefined, undefined, commandRunner ? () => commandRunner : undefined);
  await service.initialize();
  return { service, store };
}

function fakeTerminals(created: Session[] = [], failIds = new Set<string>()): TerminalRuntime {
  const terminals = new EventEmitter() as TerminalRuntime;
  Object.assign(terminals, {
    has: () => false,
    create: (session: Session) => {
      created.push(session);
      if (failIds.has(session.id)) throw new Error(`cannot restore ${session.name}`);
      return 900 + created.length;
    },
    attach: () => ({ data: "", sequence: 0 }),
    write: () => {},
    resize: () => {},
    kill: () => {}
  });
  return terminals;
}

test("workspace creation persists its fixed Git baseline before starting the first terminal", async () => {
  const order: string[] = [];
  const baseline = { source: "created" as const, capturedAt: "2026-11-18T00:00:00Z", commit: "a".repeat(40), submodules: [{ path: "libs/core", commit: "b".repeat(40) }] };
  const runtime: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "/repo", name: "Demo", defaultBranch: "main" }), clone: async () => ({ root: "/repo", name: "Demo" }),
    createWorktree: async () => ({ path: "/work/baseline", branch: "work/baseline" }),
    listWorkspaceLinkCandidates: async () => [], linkWorktreePaths: async () => { order.push("links"); },
    captureWorkspaceBaseline: async (path) => { assert.equal(path, "/work/baseline"); order.push("baseline"); return baseline; },
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }), deleteWorktree: async () => {}
  };
  const terminals = fakeTerminals();
  const { service, store } = await setup(runtime, terminals);
  terminals.create = async () => {
    assert.deepEqual(service.snapshot().workspaces[0]!.gitBaseline, baseline);
    order.push("terminal"); return 999;
  };
  await store.update((draft) => {
    draft.projects.push({ id: "project", code: "demo", name: "Demo", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout", projectId: "project", deviceId: "dev_local", path: "/repo", isGit: true, defaultBranch: "main", createdAt: "now" });
  });
  await service.createWorkspace({ projectId: "project", deviceId: "dev_local", name: "baseline", kind: "worktree", baseBranch: "main" });
  assert.deepEqual(order, ["baseline", "links", "terminal"]);
});

test("work thread creation protects its thread while running and resumes after a real workspace failure", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let fail = true;
  const runtime: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "/repo", name: "Demo", defaultBranch: "main" }),
    clone: async () => ({ root: "/repo", name: "Demo" }),
    createWorktree: async (_checkout, _code, name) => { await held; if (fail) throw new Error("missing branch"); return { path: `/work/${name}`, branch: `work/${name}` }; },
    linkWorktreePaths: async () => {}, listWorkspaceLinkCandidates: async () => [],
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }),
    deleteWorktree: async () => {}
  };
  const { service, store } = await setup(runtime, fakeTerminals());
  await store.update((draft) => {
    draft.projects.push({ id: "project", name: "Demo", code: "demo", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout", projectId: "project", deviceId: "dev_local", path: "/repo", isGit: true, defaultBranch: "main", createdAt: "now" });
  });
  const input = { operationId: "integration", name: "Integrated", content: "Doc", workspaces: [{ entryId: "one", configuration: { projectId: "project", deviceId: "dev_local", name: "one", kind: "worktree" as const, baseBranch: "main" } }] };
  service.workThreadCreation.submit(input);
  const threadId = service.workThreadCreation.current()!.threadId!;
  await assert.rejects(() => service.pendingWorkThread({ id: threadId }), /Wait for workspace creation/);
  await assert.rejects(() => service.inspectWorkThreadFinish(threadId), /Wait for workspace creation/);
  await assert.rejects(() => service.finishWorkThread({ id: threadId, workspaceIds: [], forceWorkspaceIds: [] }), /Wait for workspace creation/);
  await assert.rejects(() => service.deleteWorkThread(threadId), /Wait for workspace creation/);
  release();
  const settled = async () => { for (let count = 0; count < 100 && service.workThreadCreation.current()?.status === "running"; count += 1) await new Promise((resolve) => setTimeout(resolve, 5)); };
  await settled();
  assert.equal(service.workThreadCreation.current()?.status, "paused");
  assert.equal(service.snapshot().workspaces.length, 0);
  fail = false;
  service.workThreadCreation.submit(input); await settled();
  assert.equal(service.workThreadCreation.current()?.status, "completed");
  assert.equal(service.snapshot().workThreads.length, 1);
  assert.equal(service.snapshot().workspaces[0]?.workThreadId, threadId);
  assert.equal(service.snapshot().sessions.length, 1);
});

test("a default terminal exiting during initialization rolls back its workspace", async () => {
  const terminals = fakeTerminals();
  Object.assign(terminals, { create: (session: Session) => {
    terminals.emit("exit", { sessionId: session.id, exitCode: 255 });
    return 123;
  } });
  const { service, store } = await setup(undefined, terminals);
  await store.update((draft) => {
    draft.projects.push({ id: "project", name: "Folder", code: "folder", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout", projectId: "project", deviceId: "dev_local", path: "/folder", isGit: false, createdAt: "now" });
  });
  const threadId = await service.createWorkThread({ name: "Failed creation" });
  await assert.rejects(() => service.createWorkspace({ workThreadId: threadId, projectId: "project", deviceId: "dev_local", name: "main", kind: "main" }), /terminal exited/);
  assert.equal(service.snapshot().workspaces.length, 0);
  assert.equal(service.snapshot().sessions.length, 0);
  assert.equal(service.snapshot().workThreads[0]!.projectIds, undefined);
});

test("a failed default-session save kills its PTY and rolls back the workspace", async () => {
  const terminals = fakeTerminals();
  const killed: string[] = [];
  Object.assign(terminals, { kill: (sessionId: string) => killed.push(sessionId) });
  const { service, store } = await setup(undefined, terminals);
  await store.update((draft) => {
    draft.projects.push({ id: "project", name: "Folder", code: "folder", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout", projectId: "project", deviceId: "dev_local", path: "/folder", isGit: false, createdAt: "now" });
  });
  const update = store.update.bind(store);
  let writes = 0;
  store.update = (mutator) => ++writes === 2 ? Promise.reject(new Error("disk full")) : update(mutator);
  await assert.rejects(() => service.createWorkspace({ projectId: "project", deviceId: "dev_local", name: "main", kind: "main" }), /disk full/);
  assert.equal(killed.length, 1);
  assert.equal(service.snapshot().workspaces.length, 0);
  assert.equal(service.snapshot().sessions.length, 0);
});

function workspaceFixture(deviceId = "dev_local"): { threadId: string; projectId: string; checkoutId: string; workspaceId: string } {
  return { threadId: "thread-1", projectId: "project-1", checkoutId: "checkout-1", workspaceId: `workspace-${deviceId}` };
}

function addReadyWorkspace(snapshot: ReturnType<typeof emptySnapshot>, ids = workspaceFixture()): void {
  snapshot.workThreads.push({ id: ids.threadId, name: "Runtime", status: "active", pinned: false, createdAt: "now", updatedAt: "now" });
  snapshot.projects.push({ id: ids.projectId, name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
  snapshot.checkouts.push({ id: ids.checkoutId, projectId: ids.projectId, deviceId: "dev_local", path: "/tmp/demo", createdAt: "now" });
  snapshot.workspaces.push({
    id: ids.workspaceId, name: "demo", workThreadId: ids.threadId, projectId: ids.projectId, deviceId: "dev_local",
    checkoutId: ids.checkoutId, path: "/tmp/demo-worktree", branch: "work/demo", baseBranch: "main",
    status: "ready", createdAt: "now", updatedAt: "now"
  });
}

test("default terminal names skip occupied names after closing an earlier terminal", async () => {
  const { service, store } = await setup(undefined, fakeTerminals());
  const workspaceId = workspaceFixture().workspaceId;
  await store.update((draft) => addReadyWorkspace(draft));
  const first = await service.createSession({ workspaceId });
  await service.createSession({ workspaceId });
  await service.createSession({ workspaceId });
  await service.killSession(first.session.id);

  const next = await service.createSession({ workspaceId });

  assert.equal(next.session.name, "Terminal 4");
  assert.deepEqual(service.snapshot().sessions.map((session) => session.name), ["Terminal 2", "Terminal 3", "Terminal 4"]);
  assert.deepEqual((await store.load()).sessions.map((session) => session.name), ["Terminal 2", "Terminal 3", "Terminal 4"]);
});

test("default terminal names skip consecutive occupied names in every status within their workspace", async () => {
  const { service, store } = await setup(undefined, fakeTerminals());
  const workspaceId = workspaceFixture().workspaceId;
  await store.update((draft) => {
    addReadyWorkspace(draft);
    draft.sessions.push(
      { id: "exited", workspaceId, name: "Terminal 3", status: "exited", shell: "zsh", createdAt: "now" },
      { id: "failed", workspaceId, name: "Terminal 4", status: "restore-failed", shell: "zsh", createdAt: "now" },
      { id: "other", workspaceId: "other-workspace", name: "Terminal 5", status: "running", shell: "zsh", createdAt: "now" }
    );
  });

  assert.equal((await service.createSession({ workspaceId })).session.name, "Terminal 5");
  assert.equal((await service.createSession({ workspaceId, name: "Build" })).session.name, "Build");
});

test("default terminal naming uses the latest persisted names when a rename is queued", async () => {
  const { service, store } = await setup(undefined, fakeTerminals());
  const workspaceId = workspaceFixture().workspaceId;
  await store.update((draft) => addReadyWorkspace(draft));
  const first = await service.createSession({ workspaceId });

  const rename = service.renameSession({ id: first.session.id, name: "Terminal 2" });
  const creation = service.createSession({ workspaceId });
  const [, result] = await Promise.all([rename, creation]);

  assert.equal(result.session.name, "Terminal 3");
  assert.deepEqual(service.snapshot().sessions.map((session) => session.name), ["Terminal 2", "Terminal 3"]);
});

test("WorkThread names are globally unique ignoring case and whitespace", async () => {
  const { service } = await setup();
  await service.createWorkThread({ name: "  Terminal polish  " });

  assert.equal(service.snapshot().workThreads[0]?.name, "Terminal polish");
  assert.equal(service.snapshot().workThreads[0]?.pinned, false);
  await assert.rejects(() => service.createWorkThread({ name: "terminal POLISH" }), /already exists/);
});

test("renaming a WorkThread preserves its identity, document, and workspaces", async () => {
  const { service, store } = await setup();
  const snapshot = service.snapshot();
  addReadyWorkspace(snapshot);
  snapshot.workThreads[0]!.document = "# Notes";
  await store.update((draft) => { Object.assign(draft, snapshot); });
  await service.createWorkThread({ name: "Other" });

  await service.renameWorkThread({ id: "thread-1", name: "  New runtime  " });
  const renamed = service.snapshot().workThreads.find((thread) => thread.id === "thread-1");
  assert.equal(renamed?.name, "New runtime");
  assert.equal(renamed?.document, "# Notes");
  assert.equal(service.snapshot().workspaces[0]?.workThreadId, "thread-1");
  await assert.rejects(() => service.renameWorkThread({ id: "thread-1", name: "other" }), /already exists/);
  await assert.rejects(() => service.renameWorkThread({ id: "missing", name: "Unused" }), /not found/);
  assert.equal(service.snapshot().workThreads.find((thread) => thread.id === "thread-1")?.name, "New runtime");
});

test("WorkThread can be pinned and unpinned", async () => {
  const { service } = await setup();
  await service.createWorkThread({ name: "Important work" });
  const thread = service.snapshot().workThreads[0];
  assert.equal(thread?.pinned, false);

  await service.setWorkThreadPinned({ id: thread!.id, pinned: true });
  assert.equal(service.snapshot().workThreads[0]?.pinned, true);

  await service.setWorkThreadPinned({ id: thread!.id, pinned: false });
  assert.equal(service.snapshot().workThreads[0]?.pinned, false);
});

test("Pending and Continue for a WorkThread preserves its workspaces and sessions", async () => {
  const { service, store } = await setup();
  await service.createWorkThread({ name: "Runtime work" });
  const threadId = service.snapshot().workThreads[0]?.id;
  assert.ok(threadId);
  await store.update((draft) => {
    draft.workspaces.push({
      id: "workspace-1", name: "runtime", workThreadId: threadId, projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "/tmp/runtime", branch: "work/runtime", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
    draft.sessions.push({ id: "session-1", workspaceId: "workspace-1", name: "Terminal 1", status: "running", shell: "/bin/zsh", pid: 123, createdAt: "now" });
  });

  await service.pendingWorkThread({ id: threadId });
  const pending = service.snapshot();
  assert.equal(pending.workThreads[0]?.status, "pending");
  assert.equal(pending.workspaces[0]?.id, "workspace-1");
  assert.equal(pending.sessions[0]?.id, "session-1");
  assert.equal(pending.sessions[0]?.status, "running");
  await assert.rejects(() => service.createWorkspace({ workThreadId: threadId, projectId: "project-1", deviceId: "dev_local", name: "new", kind: "worktree", baseBranch: "main" }), /pending/);

  await service.continueWorkThread(threadId);
  assert.equal(service.snapshot().workThreads[0]?.status, "active");
  assert.equal(service.snapshot().workThreads[0]?.finishedAt, undefined);
});

test("a WorkThread must be empty before it can be deleted", async () => {
  const { service, store } = await setup();
  await service.createWorkThread({ name: "Delete guard" });
  const threadId = service.snapshot().workThreads[0]?.id;
  assert.ok(threadId);
  await store.update((draft) => {
    draft.workspaces.push({
      id: "workspace-1", name: "guarded", workThreadId: threadId, projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "/tmp/guarded", branch: "work/guarded", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
  });

  await assert.rejects(() => service.deleteWorkThread(threadId), /Remove every workspace/);
  await store.update((draft) => { draft.workspaces = []; });
  await service.deleteWorkThread(threadId);
  assert.deepEqual(service.snapshot().workThreads, []);
});

test("deleting the final workspace leaves its WorkThread intact", async () => {
  let deleted = false;
  const fakeGit: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    clone: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    listWorkspaceLinkCandidates: async () => [],
    linkWorktreePaths: async () => {},
    createWorktree: async () => ({ path: "", branch: "" }),
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }),
    deleteWorktree: async () => { deleted = true; }
  };
  const { service, store } = await setup(fakeGit);
  await service.createWorkThread({ name: "Keep me" });
  const threadId = service.snapshot().workThreads[0]?.id;
  assert.ok(threadId);
  await store.update((draft) => {
    draft.projects.push({ id: "project-1", name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout-1", projectId: "project-1", deviceId: "dev_local", path: "/tmp/demo", createdAt: "now" });
    draft.workspaces.push({
      id: "workspace-1", name: "demo", workThreadId: threadId, projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "/tmp/demo-worktree", branch: "work/demo", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
  });

  await service.deleteWorkspace("workspace-1");

  assert.equal(deleted, true);
  assert.equal(service.snapshot().workspaces.length, 0);
  assert.equal(service.snapshot().workThreads[0]?.id, threadId);
  assert.deepEqual(service.snapshot().workThreads[0]?.projectIds, ["project-1"]);
});

test("renaming a workspace changes only its display name", async () => {
  const { service, store } = await setup();
  await store.update((draft) => {
    addReadyWorkspace(draft);
    const workspace = draft.workspaces.find((item) => item.id === "workspace-dev_local");
    if (workspace) workspace.tmuxSessionName = "demo";
  });

  await service.renameWorkspace({ id: "workspace-dev_local", name: "  nvfp4-kernel  " });

  const workspace = service.snapshot().workspaces[0];
  assert.equal(workspace?.name, "nvfp4-kernel");
  assert.equal(workspace?.path, "/tmp/demo-worktree");
  assert.equal(workspace?.branch, "work/demo");
  assert.equal(workspace?.baseBranch, "main");
  assert.equal(workspace?.tmuxSessionName, "demo");
});

test("renaming a workspace rejects an empty, unknown, or device-duplicate name", async () => {
  const { service, store } = await setup();
  await store.update((draft) => {
    addReadyWorkspace(draft);
    draft.workspaces.push({
      id: "workspace-2", name: "benchmark", workThreadId: "thread-1", projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "/tmp/benchmark", branch: "work/benchmark", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
  });

  await assert.rejects(() => service.renameWorkspace({ id: "workspace-dev_local", name: "   " }), /name is required/);
  await assert.rejects(() => service.renameWorkspace({ id: "workspace-missing", name: "other" }), /Workspace not found/);
  await assert.rejects(() => service.renameWorkspace({ id: "workspace-dev_local", name: "benchmark" }), /already exists on/);
  assert.equal(service.snapshot().workspaces.map((workspace) => workspace.name).join(","), "demo,benchmark");
});

test("failed standalone workspace creation removes the pending workspace record", async () => {
  const fakeGit: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    clone: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    listWorkspaceLinkCandidates: async () => [],
    linkWorktreePaths: async () => {},
    createWorktree: async () => { throw new Error("worktree creation failed"); },
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }),
    deleteWorktree: async () => {}
  };
  const { service, store } = await setup(fakeGit);
  await store.update((draft) => {
    draft.projects.push({ id: "project-1", name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout-1", projectId: "project-1", deviceId: "dev_local", path: "/tmp/demo", createdAt: "now" });
  });

  await assert.rejects(
    () => service.createWorkspace({ projectId: "project-1", deviceId: "dev_local", name: "broken", kind: "worktree", baseBranch: "main" }),
    /worktree creation failed/
  );

  assert.deepEqual(service.snapshot().workspaces, []);
  assert.deepEqual(service.snapshot().sessions, []);
});

test("different threads share a main checkout with independent sessions and cleanup", async () => {
  let worktreeCalled = false;
  let deleteCalled = false;
  const created: Session[] = [];
  const fakeGit: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    clone: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    listWorkspaceLinkCandidates: async () => [],
    linkWorktreePaths: async () => {},
    createWorktree: async () => { worktreeCalled = true; return { path: "", branch: "" }; },
    inspectWorkspaceDeleteRisk: async () => { throw new Error("Main workspace deletion must not inspect Git risk"); },
    deleteWorktree: async () => { deleteCalled = true; }
  };
  const { service, store } = await setup(fakeGit, fakeTerminals(created));
  await service.createWorkThread({ name: "Main owner" });
  await service.createWorkThread({ name: "Other thread" });
  const [owner, other] = service.snapshot().workThreads;
  await store.update((draft) => {
    draft.projects.push({ id: "project-1", name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout-1", projectId: "project-1", deviceId: "dev_local", path: "/tmp/demo", createdAt: "now" });
  });

  await service.createWorkspace({ workThreadId: owner!.id, projectId: "project-1", deviceId: "dev_local", name: "main-demo", kind: "main" });
  const workspace = service.snapshot().workspaces[0];
  assert.equal(workspace?.path, "/tmp/demo");
  assert.equal(workspace?.kind, "main");
  assert.equal(worktreeCalled, false);
  assert.equal(created[0]?.cwd, "/tmp/demo");

  await assert.rejects(
    () => service.createWorkspace({ workThreadId: owner!.id, projectId: "project-1", deviceId: "dev_local", name: "duplicate", kind: "main" }),
    /already used by.*Main owner/
  );

  const sharedId = await service.createWorkspace({ workThreadId: other!.id, projectId: "project-1", deviceId: "dev_local", name: "shared-main", kind: "main" });
  assert.equal(service.snapshot().workspaces[1]!.path, workspace!.path);
  const sharedSession = service.snapshot().sessions.find((item) => item.workspaceId === sharedId)!;
  assert.ok(sharedSession);
  assert.notEqual(sharedSession.id, service.snapshot().sessions.find((item) => item.workspaceId === workspace!.id)!.id);
  await service.finishWorkThread({ id: owner!.id, workspaceIds: [workspace!.id], forceWorkspaceIds: [] });
  assert.equal(deleteCalled, false);
  assert.deepEqual(service.snapshot().workspaces.map((item) => item.id), [sharedId]);
  assert.deepEqual(service.snapshot().sessions.map((item) => item.id), [sharedSession.id]);
  assert.equal(service.snapshot().workThreads.find((item) => item.id === owner!.id)!.status, "finished");
  assert.equal(service.snapshot().checkouts[0]?.path, "/tmp/demo");
});

test("standalone and thread creation share atomic workspace uniqueness rules", async () => {
  const runtime: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "/tmp/demo", name: "demo" }), clone: async () => ({ root: "/tmp/demo", name: "demo" }),
    createWorktree: async () => { throw new Error("unexpected worktree creation"); },
    listWorkspaceLinkCandidates: async () => [], linkWorktreePaths: async () => {},
    inspectWorkspaceChanges: async () => ({ baseline: { source: "unknown", capturedAt: "now" }, submodules: [] }),
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }), deleteWorktree: async () => {}
  };
  const { service, store } = await setup(runtime, fakeTerminals());
  await store.update((draft) => {
    draft.projects.push({ id: "project-1", name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout-1", projectId: "project-1", deviceId: "dev_local", path: "/tmp/demo", createdAt: "now" });
  });
  const main = { kind: "main" as const, projectId: "project-1", deviceId: "dev_local", name: "standalone" };
  await assert.rejects(() => service.createWorkspace({ ...main, workThreadId: "missing" }), /work thread not found/i);
  assert.deepEqual(service.snapshot().workspaces, []);

  await service.createWorkThread({ name: "Other thread" });
  const thread = service.snapshot().workThreads[0]!;
  const [standalone, linked] = await Promise.allSettled([
    service.createWorkspace(main),
    service.createWorkspace({ ...main, name: "duplicate-main", workThreadId: thread.id })
  ]);
  assert.equal(standalone.status, "fulfilled");
  assert.equal(linked.status, "fulfilled");
  const duplicateResults = await Promise.allSettled([
    service.createWorkspace({ ...main, name: "another-standalone" }),
    service.createWorkspace({ ...main, name: "another-linked", workThreadId: thread.id })
  ]);
  assert.ok(duplicateResults.every((result) => result.status === "rejected" && /already used/.test(String(result.reason))));
  await assert.rejects(
    () => service.createWorkspace({ ...main, kind: "worktree", baseBranch: "main", workThreadId: thread.id }),
    /A workspace named standalone already exists/
  );

  if (linked.status === "fulfilled") await service.deleteWorkspace(linked.value);
  await service.deleteWorkThread(thread.id);
  const workspace = service.snapshot().workspaces[0]!;
  assert.equal(workspace.id, standalone.value);
  assert.equal("workThreadId" in workspace, false);
  assert.equal(service.snapshot().sessions[0]?.workspaceId, workspace.id);
  await service.deleteWorkspace(workspace.id);
  assert.deepEqual(service.snapshot().sessions, []);
  assert.equal(service.snapshot().checkouts[0]?.path, "/tmp/demo");
});

test("deleting a legacy failed workspace only removes its metadata", async () => {
  let gitCalled = false;
  const fakeGit: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    clone: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    listWorkspaceLinkCandidates: async () => [],
    linkWorktreePaths: async () => {},
    createWorktree: async () => ({ path: "", branch: "" }),
    inspectWorkspaceDeleteRisk: async () => { gitCalled = true; throw new Error("Git should not be called"); },
    deleteWorktree: async () => { gitCalled = true; }
  };
  const { service, store } = await setup(fakeGit);
  await service.createWorkThread({ name: "Legacy failure" });
  const threadId = service.snapshot().workThreads[0]?.id;
  assert.ok(threadId);
  await store.update((draft) => {
    draft.workspaces.push({
      id: "workspace-error", name: "broken", workThreadId: threadId, projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "", branch: "work/broken", baseBranch: "main", status: "error",
      error: "Permission denied (publickey)", createdAt: "now", updatedAt: "now"
    });
  });

  await service.deleteWorkspace("workspace-error");

  assert.equal(gitCalled, false);
  assert.deepEqual(service.snapshot().workspaces, []);
});

for (const kind of [undefined, "worktree"] as const) {
  for (const force of [false, true]) {
    test(`deleting a base-checkout workspace preserves Git when kind=${kind}, force=${force}`, async () => {
      const killed: string[] = [];
      const terminals = fakeTerminals();
      terminals.kill = (id) => { killed.push(id); };
      const fakeGit: WorkspaceGitRuntime = {
        inspect: async () => { throw new Error("Must not inspect the base checkout"); },
        clone: async () => { throw new Error("Must not clone"); },
        listWorkspaceLinkCandidates: async () => [],
        linkWorktreePaths: async () => {},
        createWorktree: async () => { throw new Error("Must not create a worktree"); },
        inspectWorkspaceDeleteRisk: async () => { throw new Error("Must not inspect deletion risk"); },
        deleteWorktree: async () => { throw new Error("Must not delete the base checkout or its branch"); }
      };
      const { service, store } = await setup(fakeGit, terminals);
      const ids = workspaceFixture();
      await store.update((draft) => {
        addReadyWorkspace(draft, ids);
        Object.assign(draft.workspaces[0]!, { kind, path: "/tmp/demo/./", branch: "main" });
        draft.sessions.push({ id: "main-session", workspaceId: ids.workspaceId, name: "Terminal 1", status: "running", shell: "/bin/zsh", createdAt: "now" });
        draft.sessions.push({ id: "other-session", workspaceId: "other-workspace", name: "Terminal 2", status: "running", shell: "/bin/zsh", createdAt: "now" });
      });
      const checkout = service.snapshot().checkouts[0];
      const project = service.snapshot().projects[0];

      await service.deleteWorkspace(ids.workspaceId, force);

      assert.deepEqual(killed, ["main-session"]);
      assert.deepEqual(service.snapshot().workspaces, []);
      assert.deepEqual(service.snapshot().sessions.map((item) => item.id), ["other-session"]);
      assert.deepEqual(service.snapshot().checkouts, [checkout]);
      assert.deepEqual(service.snapshot().projects, [project]);
    });
  }
}

test("deleting main and legacy base-checkout workspaces preserves a real repository and its files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-main-delete-"));
  const runner = new ProcessCommandRunner();
  await runner.run("git", ["init", "-b", "main", directory]);
  await writeFile(join(directory, "local-work.txt"), "keep my work", "utf8");
  for (const kind of ["main", undefined] as const) {
    for (const force of [false, true]) {
      const { service, store } = await setup(undefined, fakeTerminals());
      const ids = workspaceFixture();
      await store.update((draft) => {
        addReadyWorkspace(draft, ids);
        draft.checkouts[0]!.path = directory;
        Object.assign(draft.workspaces[0]!, { kind, path: directory, branch: "main" });
      });

      await service.deleteWorkspace(ids.workspaceId, force);

      assert.deepEqual(service.snapshot().workspaces, []);
      assert.equal(service.snapshot().checkouts[0]?.path, directory);
      assert.equal(await readFile(join(directory, "local-work.txt"), "utf8"), "keep my work");
      assert.equal((await runner.run("git", ["-C", directory, "branch", "--show-current"])).stdout, "main");
    }
  }
});

test("worktree links are created before its first session", async () => {
  const events: string[] = [];
  const terminals = fakeTerminals();
  terminals.create = async () => { events.push("session"); return 123; };
  const runtime: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    clone: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    createWorktree: async () => { events.push("worktree"); return { path: "/tmp/linked", branch: "work/linked" }; },
    listWorkspaceLinkCandidates: async (path) => { assert.equal(path, "/tmp/demo"); return [{ path: ".env", kind: "file" }]; },
    linkWorktreePaths: async (source, target, paths) => {
      assert.equal(source, "/tmp/demo"); assert.equal(target, "/tmp/linked"); assert.deepEqual(paths, [".env"]); events.push("links");
    },
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }),
    deleteWorktree: async () => {}
  };
  const { service, store } = await setup(runtime, terminals);
  await store.update((draft) => { addReadyWorkspace(draft); draft.workspaces = []; });
  assert.deepEqual(await service.listWorkspaceLinkCandidates({ projectId: "project-1", deviceId: "dev_local" }), [{ path: ".env", kind: "file" }]);
  await service.createWorkspace({ workThreadId: "thread-1", projectId: "project-1", deviceId: "dev_local", name: "linked", kind: "worktree", baseBranch: "main", linkPaths: [".env"] });
  assert.deepEqual(events, ["worktree", "links", "session"]);
  assert.equal(service.snapshot().workspaces[0]?.status, "ready");
});

for (const rollbackFails of [false, true]) {
  test(`failed workspace links roll back creation; rollback failure=${rollbackFails}`, async () => {
    let deleted = false;
    const sessions: Session[] = [];
    const runtime: WorkspaceGitRuntime = {
      inspect: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
      clone: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
      createWorktree: async () => ({ path: "/tmp/linked", branch: "work/linked" }),
      listWorkspaceLinkCandidates: async () => [],
      linkWorktreePaths: async () => { throw new Error("link destination already exists"); },
      inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }),
      deleteWorktree: async (source, path, branch, force) => {
        assert.equal(source, "/tmp/demo"); assert.equal(path, "/tmp/linked"); assert.equal(branch, "work/linked"); assert.equal(force, true);
        deleted = true; if (rollbackFails) throw new Error("rollback failed");
      }
    };
    const { service, store } = await setup(runtime, fakeTerminals(sessions));
    await store.update((draft) => { addReadyWorkspace(draft); draft.workspaces = []; });
    await assert.rejects(() => service.createWorkspace({ workThreadId: "thread-1", projectId: "project-1", deviceId: "dev_local", name: "linked", kind: "worktree", baseBranch: "main", linkPaths: [".env"] }), /link destination/);
    assert.equal(deleted, true);
    assert.deepEqual(sessions, []);
    if (rollbackFails) {
      assert.equal(service.snapshot().workspaces[0]?.status, "error");
      assert.equal(service.snapshot().workspaces[0]?.path, "/tmp/linked");
      assert.match(service.snapshot().workspaces[0]?.error ?? "", /rollback failed/);
    } else assert.deepEqual(service.snapshot().workspaces, []);
  });
}

test("deleting a workspace blocks dirty or unmerged work until force is confirmed", async () => {
  const deleted: Array<{ branch: string; force: boolean }> = [];
  const fakeGit: WorkspaceGitRuntime = {
    inspect: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    clone: async () => ({ root: "", name: "", remote: "", defaultBranch: "main" }),
    listWorkspaceLinkCandidates: async () => [],
    linkWorktreePaths: async () => {},
    createWorktree: async () => ({ path: "", branch: "" }),
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: true, hasUntrackedFiles: true, unmergedCommitCount: 2 }),
    deleteWorktree: async (_checkout, _path, branch, force) => { deleted.push({ branch, force }); }
  };
  const { service, store } = await setup(fakeGit);
  await service.createWorkThread({ name: "Risky delete" });
  const threadId = service.snapshot().workThreads[0]?.id;
  assert.ok(threadId);
  await store.update((draft) => {
    draft.projects.push({ id: "project-1", name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout-1", projectId: "project-1", deviceId: "dev_local", path: "/tmp/demo", createdAt: "now" });
    draft.workspaces.push({
      id: "workspace-1", name: "demo", workThreadId: threadId, projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "/tmp/demo-worktree", branch: "work/demo", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
    draft.sessions.push({ id: "session-1", workspaceId: "workspace-1", name: "Terminal 1", status: "running", shell: "/bin/zsh", pid: 123, createdAt: "now" });
  });

  await assert.rejects(() => service.deleteWorkspace("workspace-1"), /uncommitted changes.*untracked files.*2 commits/);
  assert.equal(service.snapshot().workspaces.length, 1);
  await service.deleteWorkspace("workspace-1", true);

  assert.deepEqual(deleted, [{ branch: "work/demo", force: true }]);
  assert.equal(service.snapshot().workspaces.length, 0);
  assert.equal(service.snapshot().sessions.length, 0);
});

test("terminal close removes the persisted session and rename persists", async () => {
  const { service, store } = await setup();
  await store.update((draft) => {
    draft.sessions.push({ id: "session-1", workspaceId: "workspace-1", name: "Terminal 1", status: "running", shell: "/bin/zsh", pid: 123, createdAt: "now" });
    draft.sessions.push({ id: "session-2", workspaceId: "workspace-1", name: "Terminal 2", status: "running", shell: "/bin/zsh", pid: 456, createdAt: "now" });
    draft.sessions.push({ id: "session-3", workspaceId: "workspace-1", name: "Exited", status: "exited", shell: "/bin/zsh", exitedAt: "now", createdAt: "now" });
  });

  await service.renameSession({ id: "session-2", name: "logs" });
  await service.killSession("session-1");
  await service.killSession("session-3");

  assert.deepEqual(service.snapshot().sessions.map((item) => [item.id, item.name]), [["session-2", "logs"]]);
});

test("terminal close cannot be resurrected by its PTY exit event", async () => {
  const terminals = new EventEmitter() as TerminalRuntime;
  let running = true;
  Object.assign(terminals, {
    has: () => running,
    attach: () => ({ data: "", sequence: 0 }),
    write: () => {},
    resize: () => {},
    kill: (sessionId: string) => {
      running = false;
      terminals.emit("exit", { sessionId, exitCode: 0 });
    }
  });
  const { service, store } = await setup(undefined, terminals);
  await store.update((draft) => {
    draft.sessions.push({ id: "session-1", workspaceId: "workspace-1", name: "Terminal 1", status: "running", shell: "/bin/zsh", pid: 123, createdAt: "now" });
  });

  await service.killSession("session-1");
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(service.snapshot().sessions, []);
});

test("close summaries use live programs instead of stored activity and omit idle or exited terminals", async () => {
  const terminals = fakeTerminals();
  terminals.has = (id) => id !== "exited-shell";
  terminals.inspectPrograms = async () => [
    { sessionId: "busy-shell", programs: ["node", "sleep"] },
    { sessionId: "idle-shell", programs: [] },
    { sessionId: "remote-shell", programs: [] },
    { sessionId: "waiting-shell", programs: [] },
    { sessionId: "exited-shell", programs: ["vim"] },
    { sessionId: "unchecked-shell", programs: [], error: "SSH unavailable" }
  ];
  const { service, store } = await setup(undefined, terminals);
  await store.update((draft) => {
    draft.sessions.push(
      { id: "busy-shell", workspaceId: "workspace-1", name: "build", status: "running", kind: "shell", shell: "/bin/zsh", activityStatus: "busy", createdAt: "now" },
      { id: "idle-shell", workspaceId: "workspace-1", name: "prompt", status: "running", kind: "shell", shell: "/bin/zsh", activityStatus: "idle", createdAt: "now" },
      { id: "remote-shell", workspaceId: "workspace-1", name: "remote", status: "running", kind: "shell", shell: "ssh", activityStatus: "unknown", createdAt: "now" },
      { id: "waiting-shell", workspaceId: "workspace-1", name: "agent", status: "running", kind: "shell", shell: "/bin/zsh", activityStatus: "waiting-input", createdAt: "now" },
      { id: "exited-shell", workspaceId: "workspace-1", name: "exited", status: "exited", kind: "shell", shell: "/bin/zsh", createdAt: "now" },
      { id: "unchecked-shell", workspaceId: "workspace-1", name: "disconnected", status: "running", kind: "shell", shell: "ssh", createdAt: "now" }
    );
  });

  assert.deepEqual(await service.inspectTerminalPrograms(), {
    running: ["Unknown workspace / build — node, sleep"],
    unchecked: ["Unknown workspace / disconnected — SSH unavailable"]
  });
});

test("shell command completion also waits until the result is viewed", async () => {
  const terminals = fakeTerminals();
  const { service, store } = await setup(undefined, terminals);
  await store.update((draft) => {
    draft.sessions.push({
      id: "shell-1", workspaceId: "workspace-1", name: "build", status: "running", kind: "shell",
      shell: "/bin/zsh", activityStatus: "busy", createdAt: "now"
    });
  });
  const changed = new Promise<void>((resolve) => service.once("changed", resolve));
  terminals.emit("activity", { sessionId: "shell-1", activityStatus: "idle", resultReady: true });
  await changed;

  assert.equal(service.snapshot().sessions[0]?.activityStatus, "waiting-input");
  assert.equal(service.snapshot().sessions[0]?.resultUnread, true);

  await service.markSessionViewed("shell-1");
  assert.equal(service.snapshot().sessions[0]?.activityStatus, "idle");
  assert.equal(service.snapshot().sessions[0]?.resultUnread, false);
});

test("a remote session that exits during startup remains retryable in place", async () => {
  const created: Session[] = [];
  let failImmediately = true;
  const terminals = new EventEmitter() as TerminalRuntime;
  Object.assign(terminals, {
    has: () => false,
    create: (session: Session) => {
      created.push({ ...session });
      if (failImmediately) terminals.emit("exit", { sessionId: session.id, exitCode: 255 });
      return 900 + created.length;
    },
    attach: () => ({ data: "", sequence: 0 }),
    write: () => {},
    resize: () => {},
    kill: () => {}
  });
  const commandRunner: CommandRunner = {
    run: async () => ({ stdout: "", stderr: "", exitCode: 0 })
  };
  const { service, store } = await setup(undefined, terminals, commandRunner);
  await store.update((draft) => {
    draft.devices.push({ id: "dev_remote", name: "GPU host", type: "remote", status: "online", createdAt: "now" });
    draft.connections.push({ deviceId: "dev_remote", transport: "ssh", config: { host: "gpu.example", user: "builder" } });
    draft.workThreads.push({ id: "thread-1", name: "Runtime", status: "active", pinned: false, createdAt: "now", updatedAt: "now" });
    draft.projects.push({ id: "project-1", name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout-1", projectId: "project-1", deviceId: "dev_remote", path: "/srv/demo", createdAt: "now" });
    draft.workspaces.push({
      id: "workspace-1", name: "demo", workThreadId: "thread-1", projectId: "project-1", deviceId: "dev_remote",
      checkoutId: "checkout-1", path: "/srv/demo-worktree", branch: "work/demo", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
  });

  const result = await service.createSession({ workspaceId: "workspace-1", kind: "shell" });
  const failed = service.snapshot().sessions.find((session) => session.id === result.session.id);

  assert.equal(failed?.status, "exited");
  assert.equal(failed?.exitCode, 255);

  failImmediately = false;
  await service.resumeSession(result.session.id);

  const resumed = service.snapshot().sessions.find((session) => session.id === result.session.id);
  assert.equal(resumed?.status, "running");
  assert.deepEqual(created.map((session) => session.id), [result.session.id, result.session.id]);
});

test("terminal order persists when sessions are reordered", async () => {
  const { service, store } = await setup();
  await store.update((draft) => {
    draft.workThreads.push({ id: "thread-1", name: "Runtime", status: "active", pinned: false, createdAt: "now", updatedAt: "now" });
    draft.workspaces.push({
      id: "workspace-1", name: "demo", workThreadId: "thread-1", projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "/tmp/demo-worktree", branch: "work/demo", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
    draft.sessions.push(
      { id: "session-1", workspaceId: "workspace-1", name: "one", status: "running", shell: "/bin/zsh", order: 0, createdAt: "now" },
      { id: "session-2", workspaceId: "workspace-1", name: "two", status: "running", shell: "/bin/zsh", order: 1, createdAt: "now" }
    );
  });

  await service.reorderSessions({ workspaceId: "workspace-1", sessionIds: ["session-2", "session-1"] });

  assert.deepEqual(
    service.snapshot().sessions.sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((session) => session.id),
    ["session-2", "session-1"]
  );
});

test("startup restores interrupted sessions and isolates restore failures", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-restore-"));
  const path = join(directory, "state.json");
  const snapshot = emptySnapshot();
  snapshot.devices.push({ id: "dev_local", name: "Local", type: "local", status: "online", createdAt: "now" });
  snapshot.connections.push({ deviceId: "dev_local", transport: "local", config: {} });
  addReadyWorkspace(snapshot);
  snapshot.sessions.push(
    { id: "session-ok", workspaceId: "workspace-dev_local", name: "ok", status: "running", kind: "shell", shell: "/bin/zsh", pid: 111, cwd: "/tmp/demo-worktree/subdir", createdAt: "now" },
    { id: "session-fail", workspaceId: "workspace-dev_local", name: "bad", status: "running", kind: "shell", shell: "/bin/zsh", pid: 222, createdAt: "now" }
  );
  snapshot.schemaVersion = CURRENT_SCHEMA_VERSION;
  await writeFile(path, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  const created: Session[] = [];
  const service = new WorkspaceService(new JsonStore(path), fakeTerminals(created, new Set(["session-fail"])));

  await service.initialize();

  const restored = service.snapshot().sessions;
  assert.equal(restored.find((session) => session.id === "session-ok")?.pid, 901);
  assert.equal(restored.find((session) => session.id === "session-ok")?.cwd, "/tmp/demo-worktree/subdir");
  assert.equal(restored.find((session) => session.id === "session-fail")?.status, "restore-failed");
  assert.match(restored.find((session) => session.id === "session-fail")?.restoreError ?? "", /cannot restore/);
});

test("resuming an exited session restarts it in place", async () => {
  const created: Session[] = [];
  const { service, store } = await setup(undefined, fakeTerminals(created));
  await store.update((draft) => {
    draft.workThreads.push({ id: "thread-1", name: "Runtime", status: "active", pinned: false, createdAt: "now", updatedAt: "now" });
    draft.projects.push({ id: "project-1", name: "demo", code: "demo", repositoryUrl: "git@example.com:demo.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout-1", projectId: "project-1", deviceId: "dev_local", path: "/tmp/demo", createdAt: "now" });
    draft.workspaces.push({
      id: "workspace-1", name: "demo", workThreadId: "thread-1", projectId: "project-1", deviceId: "dev_local",
      checkoutId: "checkout-1", path: "/tmp/demo-worktree", branch: "work/demo", baseBranch: "main",
      status: "ready", createdAt: "now", updatedAt: "now"
    });
    draft.sessions.push({ id: "session-1", workspaceId: "workspace-1", name: "logs", status: "exited", shell: "/bin/zsh", exitedAt: "then", createdAt: "now" });
  });

  await service.resumeSession("session-1");

  assert.equal(created.length, 1);
  assert.equal(created[0]?.id, "session-1");
  assert.equal(created[0]?.name, "logs");
  const resumed = service.snapshot().sessions[0];
  assert.equal(resumed?.status, "running");
  assert.equal(resumed?.pid, 901);
  assert.equal(resumed?.cwd, "/tmp/demo-worktree");
  assert.equal(resumed?.name, "logs");
  await assert.rejects(() => service.resumeSession("session-1"), /Only an exited or failed terminal session/);
});

test("work thread Markdown is isolated, persists across restart and survives Pending/Continue", async () => {
  const { service, store } = await setup();
  await service.createWorkThread({ name: "Document A" });
  await service.createWorkThread({ name: "Document B" });
  const [a, b] = service.snapshot().workThreads;
  assert.equal(a?.document, "");
  const content = "# 中文标题\n\n- [ ] TODO\n\n```ts\nconst x = 1;\n```\n  ";
  await service.saveWorkThreadDocument({ id: a!.id, baseRevision: 0, content });
  await service.pendingWorkThread({ id: a!.id });
  await service.continueWorkThread(a!.id);
  const restarted = new WorkspaceService(store);
  await restarted.initialize();
  assert.equal(restarted.snapshot().workThreads.find((thread) => thread.id === a!.id)?.document, content);
  assert.equal(restarted.snapshot().workThreads.find((thread) => thread.id === b!.id)?.document, "");
  assert.ok(service.snapshot().workThreads[0]?.documentUpdatedAt);
  const conflict = await service.saveWorkThreadDocument({ id: a!.id, baseRevision: 0, content: "stale" });
  assert.deepEqual(conflict, { status: "conflict", content, revision: 1 });
  assert.equal(service.snapshot().workThreads.find((thread) => thread.id === a!.id)?.document, content);
  await service.saveWorkThreadDocument({ id: a!.id, baseRevision: 1, content: "" });
  assert.equal(service.snapshot().workThreads[0]?.document, "");
  await service.deleteWorkThread(a!.id);
  await assert.rejects(service.saveWorkThreadDocument({ id: a!.id, baseRevision: 0, content: "stale" }), /Work thread not found/);
});


test("sidebar reordering persists without changing document order or workspace ownership", async () => {
  const { service, store } = await setup();
  const snapshot = service.snapshot();
  addReadyWorkspace(snapshot);
  snapshot.workThreads.push(
    { id: "thread-2", name: "Second", status: "active", pinned: false, createdAt: "z2", updatedAt: "later", document: "# Second", documentUpdatedAt: "latest" },
    { id: "thread-3", name: "Third", status: "active", pinned: false, createdAt: "z3", updatedAt: "last" },
    { id: "pinned", name: "Pinned", status: "active", pinned: true, createdAt: "first", updatedAt: "first" }
  );
  await store.update((draft) => { Object.assign(draft, snapshot); });
  const original = service.snapshot();
  await service.reorderWorkThreads({ id: "thread-3", targetId: "thread-1", placement: "before" });
  const order = () => sortedWorkThreads(service.snapshot().workThreads).map((thread) => thread.id);
  assert.deepEqual(order(), ["pinned", "thread-3", "thread-1", "thread-2"]);
  await service.reorderWorkThreads({ id: "thread-3", targetId: "thread-2", placement: "after" });
  assert.deepEqual(order(), ["pinned", "thread-1", "thread-2", "thread-3"]);
  for (const thread of service.snapshot().workThreads) {
    const { sidebarOrder, ...rest } = thread;
    assert.deepEqual(rest, original.workThreads.find((item) => item.id === thread.id));
  }
  assert.deepEqual(service.snapshot().workspaces, original.workspaces);
  await service.pendingWorkThread({ id: "thread-2" });
  await service.continueWorkThread("thread-2");
  assert.deepEqual(order(), ["pinned", "thread-1", "thread-2", "thread-3"]);
  // Reload the same store from disk as an application restart would.
  await store.load();
  assert.deepEqual(order(), ["pinned", "thread-1", "thread-2", "thread-3"]);
  await service.createWorkThread({ name: "New" });
  assert.equal(sortedWorkThreads(service.snapshot().workThreads).at(-1)?.name, "New");
});

test("sidebar reordering rejects missing, finished, and cross-pin targets without changing data", async () => {
  const { service, store } = await setup();
  await store.update((draft) => {
    draft.workThreads = [
      { id: "a", name: "A", status: "active", pinned: false, createdAt: "1", updatedAt: "1" },
      { id: "b", name: "B", status: "active", pinned: true, createdAt: "2", updatedAt: "2" },
      { id: "c", name: "C", status: "finished", pinned: false, createdAt: "3", updatedAt: "3" }
    ];
  });
  const before = service.snapshot();
  for (const targetId of ["missing", "b", "c"]) {
    await assert.rejects(service.reorderWorkThreads({ id: "a", targetId, placement: "before" }));
    assert.deepEqual(service.snapshot(), before);
  }
  await assert.rejects(service.reorderWorkThreads({ id: "c", targetId: "a", placement: "before" }), /Only unfinished/);
  await service.reorderWorkThreads({ id: "a", targetId: "a", placement: "after" });
  assert.deepEqual(service.snapshot(), before);
});

test("ordinary project folders create main workspaces without Git and survive reload and deletion", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-plain-workspace-"));
  const projectPath = join(directory, "notes");
  await mkdir(projectPath);
  await writeFile(join(projectPath, "note.md"), "Keep this file");
  const created: Session[] = [];
  const { service, store } = await setup(undefined, fakeTerminals(created));
  await service.addProject({ projectCode: "demo", mode: "import", deviceId: "dev_local", path: projectPath });
  const project = service.snapshot().projects[0]!;
  const checkout = service.snapshot().checkouts[0]!;
  assert.equal(checkout.isGit, false);
  const alias = join(directory, "alias");
  await symlink(projectPath, alias);
  await assert.rejects(() => service.addProject({ projectCode: "alias", mode: "import", deviceId: "dev_local", path: alias }), /already exists on this device/);
  assert.equal(service.snapshot().projects.length, 1);
  await assert.rejects(() => service.createWorkspace({ projectId: project.id, deviceId: "dev_local", name: "isolated", kind: "worktree", baseBranch: "main" }), /require a Git repository/);
  await assert.rejects(() => service.listWorkspaceLinkCandidates({ projectId: project.id, deviceId: "dev_local" }), /requires a Git repository/);
  assert.deepEqual(service.snapshot().workspaces, []);
  const workspaceId = await service.createWorkspace({ projectId: project.id, deviceId: "dev_local", name: "notes", kind: "main" });
  assert.equal(created[0]?.cwd, checkout.path);
  assert.equal(service.snapshot().workspaces[0]?.branch, "");
  assert.equal(service.snapshot().workspaces[0]?.baseBranch, "");
  await store.load();
  assert.equal(store.snapshot().checkouts[0]?.isGit, false);
  assert.equal(store.snapshot().projects[0]?.repositoryUrl, undefined);
  await service.deleteWorkspace(workspaceId, true);
  await service.deleteProject(project.id);
  assert.equal(await readFile(join(projectPath, "note.md"), "utf8"), "Keep this file");
});

test("same-name projects create worktrees under their unique project codes", async () => {
  const namespaces: string[] = [];
  const git = {
    inspect: async (path: string) => ({ root: path, name: "demo", defaultBranch: "main" }),
    clone: async () => { throw new Error("unused"); },
    listWorkspaceLinkCandidates: async () => [],
    linkWorktreePaths: async () => {},
    createWorktree: async (_path: string, projectNamespace: string, name: string) => {
      namespaces.push(projectNamespace);
      return { path: `/work/${projectNamespace}/${name}`, branch: `work/${name}` };
    },
    inspectWorkspaceDeleteRisk: async () => ({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }),
    deleteWorktree: async () => {}
  };
  const { service } = await setup(git, fakeTerminals());
  await service.addProject({ projectCode: "demo", mode: "import", deviceId: "dev_local", path: "/one/demo" });
  await service.addProject({ projectCode: "demo-2", mode: "import", deviceId: "dev_local", path: "/two/demo" });
  const [first, second] = service.snapshot().projects;
  await service.createWorkspace({ projectId: first!.id, deviceId: "dev_local", name: "first", kind: "worktree", baseBranch: "main" });
  await service.createWorkspace({ projectId: second!.id, deviceId: "dev_local", name: "second", kind: "worktree", baseBranch: "main" });
  assert.deepEqual(namespaces, ["demo", "demo-2"]);
  const historicalWorkspaces = service.snapshot().workspaces;
  await service.updateProject({ id: first!.id, name: "Renamed display", code: "new-code" });
  assert.deepEqual(service.snapshot().workspaces, historicalWorkspaces);
  await service.createWorkspace({ projectId: first!.id, deviceId: "dev_local", name: "third", kind: "worktree", baseBranch: "main" });
  assert.deepEqual(namespaces, ["demo", "demo-2", "new-code"]);
  assert.equal(service.snapshot().workspaces[2]!.path, "/work/new-code/third");
});


test("standalone workspace pins survive reload, unpin without runtime changes and reject invalid targets", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-pins-"));
  const path = join(directory, "state.json");
  const store = new JsonStore(path);
  const service = new WorkspaceService(store);
  await service.initialize();
  await store.update((draft) => {
    addReadyWorkspace(draft);
    const source = draft.workspaces[0]!;
    draft.workspaces.push({ ...source, id: "standalone", name: "Standalone", workThreadId: undefined });
  });
  const before = service.snapshot();
  assert.equal(before.workspaces[1]!.pinned, undefined);
  let changes = 0;
  service.on("changed", () => changes++);
  await service.setWorkspacePinned({ id: "standalone", pinned: true });
  const saved = (await new JsonStore(path).load()).workspaces[1]!;
  assert.equal(saved.pinned, true);
  assert.deepEqual(JSON.parse(JSON.stringify({ ...saved, pinned: undefined, updatedAt: before.workspaces[1]!.updatedAt })), JSON.parse(JSON.stringify({ ...before.workspaces[1], kind: "worktree" })));
  assert.equal(changes, 1);
  await service.setWorkspacePinned({ id: "standalone", pinned: false });
  assert.equal((await new JsonStore(path).load()).workspaces[1]!.pinned, false);
  const unpinned = service.snapshot();
  await service.setWorkspacePinned({ id: "standalone", pinned: false });
  assert.deepEqual(service.snapshot(), unpinned);
  for (const id of ["missing", before.workspaces[0]!.id]) {
    await assert.rejects(() => service.setWorkspacePinned({ id, pinned: true }));
    assert.deepEqual(service.snapshot(), unpinned);
  }
  await assert.rejects(() => service.setWorkspacePinned({ id: "standalone", pinned: "true" as unknown as boolean }));
  assert.deepEqual(service.snapshot(), unpinned);
  await rm(directory, { recursive: true, force: true });
});

test("ongoing mode persists through configuration without changing active time", async () => {
  const { service, store } = await setup();
  const id = await service.createWorkThread({ name: "Maintenance", ongoing: true });
  const thread = service.snapshot().workThreads.find((item) => item.id === id)!;
  assert.equal(thread.ongoing, true);
  await service.configureThread({ id, action: "save", environment: { checkoutIds: [], workspaces: [] },
    general: { name: thread.name, ongoing: false } });
  const saved = store.snapshot().workThreads.find((item) => item.id === id)!;
  assert.equal(saved.ongoing, false);
  assert.equal(saved.activeSince, thread.activeSince);
  assert.equal(saved.elapsedMs, thread.elapsedMs);
});


test("color tags group unfinished threads, validate moves, and survive restart", async () => {
  const { service, store } = await setup();
  await store.update((draft) => {
    draft.workThreads = [
      { id: "a", name: "A", status: "active", pinned: false, createdAt: "1", updatedAt: "1" },
      { id: "b", name: "B", status: "active", pinned: false, createdAt: "2", updatedAt: "2" },
      { id: "c", name: "C", status: "active", pinned: false, createdAt: "3", updatedAt: "3" }
    ];
  });
  await Promise.all([
    service.setWorkThreadColor({ id: "a", color: "blue" }),
    service.setWorkThreadColor({ id: "b", color: "red" }),
    service.setWorkThreadColor({ id: "c", color: "red" })
  ]);
  const order = () => sortedWorkThreads(service.snapshot().workThreads).map(thread => thread.id);
  assert.deepEqual(order(), ["b", "c", "a"]);
  await service.reorderWorkThreads({ id: "c", targetId: "b", placement: "before" });
  assert.deepEqual(order(), ["c", "b", "a"]);
  const before = service.snapshot();
  await assert.rejects(service.reorderWorkThreads({ id: "a", targetId: "b", placement: "before" }), /same color/);
  await assert.rejects(service.setWorkThreadColor({ id: "missing", color: "red" }));
  await assert.rejects(service.setWorkThreadColor({ id: "a", color: "invalid" as "red" }));
  assert.deepEqual(service.snapshot(), before);
  await store.load();
  assert.deepEqual(order(), ["c", "b", "a"]);
  assert.equal(service.snapshot().workThreads.find(thread => thread.id === "a")?.color, "blue");
  await service.setWorkThreadColor({ id: "c", color: null });
  assert.deepEqual(order(), ["b", "a", "c"]);
  await store.load();
  assert.equal(service.snapshot().workThreads.find(thread => thread.id === "c")?.color, undefined);
  // The queued move must recheck the color committed ahead of it.
  const recolor = service.setWorkThreadColor({ id: "a", color: "purple" });
  const move = service.reorderWorkThreads({ id: "a", targetId: "b", placement: "after" });
  await recolor;
  await assert.rejects(move, /same color/);
  assert.equal(service.snapshot().workThreads.find(thread => thread.id === "a")?.color, "purple");
});


test("reordering rechecks status after a queued pause and rejects cross-status moves", async () => {
  const { service, store } = await setup();
  await store.update(draft => {
    draft.workThreads = ["a", "b"].map(id => ({
      id, name: id, status: "active", color: "red", pinned: false, createdAt: id, updatedAt: id
    }));
    draft.workThreads.push({ id: "p", name: "Plan", status: "planned", color: "red", pinned: false, createdAt: "p", updatedAt: "p" });
  });
  const before = service.snapshot();
  await assert.rejects(service.reorderWorkThreads({ id: "p", targetId: "a", placement: "before" }), /same status/);
  assert.deepEqual(service.snapshot(), before);
  const pause = service.pendingWorkThread({ id: "a" });
  const move = service.reorderWorkThreads({ id: "a", targetId: "b", placement: "before" });
  await pause;
  const paused = service.snapshot();
  await assert.rejects(move, /same status/);
  assert.deepEqual(service.snapshot(), paused);
  await store.load();
  assert.equal(service.snapshot().workThreads.find(thread => thread.id === "a")?.sidebarOrder, undefined);
});
