import { localCalendarWeek } from "../src/shared/weekly-review";
import { FILE_PREVIEW_PLUGIN_ID, type FilePreviewTab } from "../src/shared/plugins/file-preview";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkspaceService, type WorkspaceGitRuntime, type WorkspaceDeleteRisk } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";
import { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { finishWorkThreadSchema } from "../src/shared/contract";
import { MAX_WORK_THREAD_FINISH_NOTE_LENGTH } from "../src/shared/work-thread-finish";
import type { WorkspaceChangeInspection } from "../src/shared/workspace-changes";

async function fixture(overrides: Partial<WorkspaceGitRuntime> = {}) {
  const statePath = join(await mkdtemp(join(tmpdir(), "superthread-finish-")), "state.json");
  const store = new JsonStore(statePath);
  const killed: string[] = [];
  const terminals = Object.assign(new EventEmitter(), { has: () => false, kill: (id: string) => killed.push(id) }) as unknown as TerminalRuntime;
  const risks = new Map<string, WorkspaceDeleteRisk>();
  const changes = new Map<string, WorkspaceChangeInspection>();
  const failedChecks = new Set<string>();
  const failedDeletes = new Set<string>();
  const calls: Array<{ path: string; force: boolean; deviceId: string }> = [];
  let inspectionGate: Promise<void> | undefined;
  let inspected = 0;
  let afterInspection: (() => void) | undefined;
  const runtime = (deviceId: string): WorkspaceGitRuntime => ({
    inspect: async () => ({ root: "/repo", name: "Repo" }), clone: async () => ({ root: "/repo", name: "Repo" }),
    createWorktree: async () => { throw new Error("unexpected creation"); },
    linkWorktreePaths: async () => {}, listWorkspaceLinkCandidates: async () => [],
    inspectWorkspaceChanges: async (path) => changes.get(path)!,
    inspectWorkspaceDeleteRisk: async (_checkout, path) => {
      inspected += 1; await inspectionGate;
      if (failedChecks.has(path)) throw new Error("SSH unavailable");
      const risk = risks.get(path) ?? { hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 };
      afterInspection?.();
      return risk;
    },
    deleteWorktree: async (_checkout, path, _branch, force) => {
      const evidence = risks.get(path)?.changes;
      if (evidence) assert.deepEqual((await new JsonStore(statePath).load()).workThreads[0]!.workspaceChanges!.find((record) => record.path === path)?.changes, evidence);
      if (failedDeletes.has(path)) throw new Error("deletion failed");
      calls.push({ path, force, deviceId });
    },
    ...overrides
  });
  const service = new WorkspaceService(store, terminals, (device) => runtime(device.id));
  await service.initialize();
  const threadId = await service.createWorkThread({ name: "Finish me", content: "Keep my Doc" });
  await store.update((draft) => {
    draft.workThreads[0]!.todos = [{ id: "todo", title: "Keep TODO", date: "2026-11-13", createdAt: "now", updatedAt: "now" }];
    draft.projects.push({ id: "project", name: "Repo", code: "repo", createdAt: "now", updatedAt: "now" });
    draft.devices.push({ id: "remote", name: "SSH", type: "remote", status: "unknown", createdAt: "now" });
    draft.connections.push({ deviceId: "remote", transport: "ssh", config: { host: "example.invalid" } });
    for (const deviceId of ["dev_local", "remote"]) draft.checkouts.push({ id: `checkout-${deviceId}`, projectId: "project", deviceId, path: "/repo", isGit: true, defaultBranch: "main", createdAt: "now" });
    for (const name of ["one", "two", "main"]) {
      const deviceId = name === "two" ? "remote" : "dev_local";
      draft.workspaces.push({ id: name, name, workThreadId: threadId, projectId: "project", deviceId, checkoutId: `checkout-${deviceId}`, kind: name === "main" ? "main" : "worktree", path: name === "main" ? "/repo" : `/work/${name}`, branch: `work/${name}`, baseBranch: "main", status: "ready", createdAt: "now", updatedAt: "now" });
      draft.sessions.push({ id: `session-${name}`, workspaceId: name, name: "Terminal", kind: "shell", order: 0, shell: "sh", status: "running", createdAt: "now" });
      draft.browserTabs.push({ id: `browser-${name}`, workspaceId: name, url: "https://example.com", title: "Browser", order: 1, createdAt: "now", updatedAt: "now" });
      const preview: FilePreviewTab = { pluginId: FILE_PREVIEW_PLUGIN_ID, id: `preview-${name}`, workspaceId: name, path: "README.md", fileType: "markdown", order: 2, createdAt: "now", updatedAt: "now" };
      (draft.pluginTabs ??= []).push(preview);
    }
  });
  const input = () => ({ id: threadId, workspaceIds: service.snapshot().workspaces.filter((item) => item.workThreadId === threadId).map((item) => item.id), forceWorkspaceIds: [] as string[] });
  return { service, store, statePath, terminals, threadId, risks, changes, failedChecks, failedDeletes, killed, calls, input,
    hold: (gate: Promise<void>) => { inspectionGate = gate; },
    inspected: () => inspected,
    afterInspection: (callback: () => void) => { afterInspection = callback; }
  };
}

test("finish IPC requires exact, unique workspace IDs and explicit per-workspace force approvals", () => {
  const valid = { id: "thread", workspaceIds: ["one"], forceWorkspaceIds: [] };
  assert.equal(finishWorkThreadSchema.safeParse(valid).success, true);
  assert.equal(finishWorkThreadSchema.safeParse({ ...valid, forceWorkspaceIds: ["one"] }).success, true);
  for (const patch of [{ force: true }, { forceWorkspaceIds: ["foreign"] }, { workspaceIds: ["one", "one"] }, { forceWorkspaceIds: ["one", "one"] }, { id: "" }]) assert.equal(finishWorkThreadSchema.safeParse({ ...valid, ...patch }).success, false);
});

test("finish IPC defaults to completed and validates outcomes and note limits", () => {
  const input = { id: "thread", workspaceIds: [], forceWorkspaceIds: [] };
  assert.deepEqual(finishWorkThreadSchema.parse(input), { ...input, outcome: "completed", note: "" });
  assert.equal(finishWorkThreadSchema.parse({ ...input, outcome: "cancelled", note: "  原因\n保留格式  " }).note, "  原因\n保留格式  ");
  assert.equal(finishWorkThreadSchema.safeParse({ ...input, note: "a".repeat(MAX_WORK_THREAD_FINISH_NOTE_LENGTH) }).success, true);
  for (const patch of [{ outcome: "unknown" }, { outcome: null }, { note: 1 }, { note: null }, { note: "a".repeat(MAX_WORK_THREAD_FINISH_NOTE_LENGTH + 1) }]) {
    assert.equal(finishWorkThreadSchema.safeParse({ ...input, ...patch }).success, false);
  }
});

for (const outcome of ["completed", "cancelled"] as const) {
  test(`${outcome} outcome and multiline note persist with successful Finish and survive restore`, async () => {
    const f = await fixture();
    const note = "  收尾说明\n保留 <script>literal text</script>  ";
    await f.service.finishWorkThread({ ...f.input(), outcome, note });
    const thread = f.service.snapshot().workThreads[0]!;
    assert.deepEqual(thread.completion, { outcome, note, finishedAt: thread.finishedAt, workspaceIds: ["one", "two", "main"] });
    assert.equal(thread.completion!.finishedAt, thread.updatedAt);
    assert.deepEqual((await new JsonStore(f.statePath).load()).workThreads[0]!.completion, thread.completion);
    await f.service.reopenWorkThread(f.threadId);
    await f.service.saveWorkThreadDocument({ id: f.threadId, baseRevision: 0, content: "New draft" });
    assert.deepEqual(f.service.snapshot().workThreads[0]!.completion, thread.completion);
    await f.service.finishWorkThread(f.input());
    assert.deepEqual(f.service.snapshot().workThreads[0]!.completion, { outcome: "completed", note: "", finishedAt: f.service.snapshot().workThreads[0]!.finishedAt, workspaceIds: [] });
  });
}

test("Finish keeps earlier deletions in history outside the final workspace list", async () => {
  const f = await fixture();
  await f.service.deleteWorkspace("one");
  await f.service.finishWorkThread(f.input());
  const thread = (await new JsonStore(f.statePath).load()).workThreads[0]!;
  assert.deepEqual(thread.completion?.workspaceIds, ["two", "main"]);
  assert.deepEqual(thread.workspaceChanges?.map(record => record.workspaceId), ["one", "two"]);
});

test("Pending does not infer a Finish outcome", async () => {
  const f = await fixture();
  await f.service.pendingWorkThread({ id: f.threadId });
  assert.equal((await new JsonStore(f.statePath).load()).workThreads[0]!.completion, undefined);
});

test("finish previews checks without mutation, deletes all owned workspaces and finishes while preserving Doc/TODO", async () => {
  const f = await fixture();
  const before = f.service.snapshot();
  const preview = await f.service.inspectWorkThreadFinish(f.threadId);
  assert.deepEqual(f.service.snapshot(), before);
  assert.equal(preview.workspaces.length, 3);
  assert.equal(preview.workspaces.find((item) => item.workspaceId === "main")?.keepsDirectory, true);
  assert.equal(preview.workspaces[0]!.runningSessionCount, 1);
  await f.service.finishWorkThread(f.input());
  const after = f.service.snapshot();
  assert.equal(after.workThreads[0]!.status, "finished");
  assert.match(after.workThreads[0]!.document!, /^Keep my Doc\n\n## Work Summary/);
  assert.deepEqual(after.workThreads[0]!.projectIds, ["project"]);
  assert.deepEqual(after.workThreads[0]!.todos, before.workThreads[0]!.todos);
  assert.ok(after.workThreads[0]!.finishedAt);
  assert.deepEqual(after.workThreads[0]!.completion, { outcome: "completed", note: "", finishedAt: after.workThreads[0]!.finishedAt, workspaceIds: ["one", "two", "main"] });
  assert.equal(after.workspaces.length + after.sessions.length + after.browserTabs.length + (after.pluginTabs?.length ?? 0), 0);
  assert.deepEqual(f.calls, [{ path: "/work/one", force: false, deviceId: "dev_local" }, { path: "/work/two", force: false, deviceId: "remote" }]);
  assert.deepEqual(f.killed, ["session-one", "session-two", "session-main"]);
  await f.service.reopenWorkThread(f.threadId);
  assert.equal(f.service.snapshot().workspaces.length, 0);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
  assert.deepEqual((await new JsonStore(f.statePath).load()).workThreads[0]!.projectIds, ["project"]);
  await f.service.deleteProject("project");
  assert.deepEqual(f.service.snapshot().workThreads[0]!.projectIds, []);
});

test("dirty, untracked and unmerged changes block the entire group until that workspace is explicitly approved", async () => {
  const f = await fixture();
  f.risks.set("/work/two", { hasUncommittedChanges: true, hasUntrackedFiles: true, unmergedCommitCount: 2 });
  const preview = await f.service.inspectWorkThreadFinish(f.threadId);
  assert.deepEqual(preview.workspaces[1]!.risks, ["uncommitted changes", "untracked files", "2 commits not merged into the base branch"]);
  await assert.rejects(() => f.service.finishWorkThread(f.input()), /Workspace delete blocked/);
  assert.equal(f.calls.length + f.killed.length, 0);
  await assert.rejects(() => f.service.finishWorkThread({ ...f.input(), forceWorkspaceIds: ["one"] }), /Workspace delete blocked/);
  await f.service.finishWorkThread({ ...f.input(), forceWorkspaceIds: ["two"] });
  assert.equal(f.calls[0]!.force, false);
  assert.equal(f.calls[1]!.force, true);
});

test("failed checks cannot be bypassed with force and do not delete any workspace", async () => {
  const f = await fixture(); f.failedChecks.add("/work/two");
  assert.match((await f.service.inspectWorkspaceDeletion("two")).error!, /SSH unavailable/);
  await assert.rejects(() => f.service.deleteWorkspace("two", true), /SSH unavailable/);
  assert.match((await f.service.inspectWorkThreadFinish(f.threadId)).workspaces[1]!.error!, /SSH unavailable/);
  await assert.rejects(() => f.service.finishWorkThread({ ...f.input(), forceWorkspaceIds: ["two"] }), /SSH unavailable/);
  assert.equal(f.calls.length + f.killed.length, 0);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
});

for (const submodule of [
  { path: "deps/child", hasUncommittedChanges: true, hasUntrackedFiles: true, unmergedCommitCount: 2 },
  { path: "deps/unknown", activity: "unchanged" as const, hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0, warning: "could not verify commits" }
]) {
  test(`submodule ${submodule.path} warnings allow workspace deletion and Finish after confirmation`, async () => {
    const f = await fixture();
    const risk = { hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0, submodules: [submodule] };
    f.risks.set("/work/one", risk);
    f.risks.set("/work/two", risk);
    const preview = await f.service.inspectWorkThreadFinish(f.threadId);
    const inspected = preview.workspaces[0]!;
    assert.equal(inspected.error, undefined);
    assert.match(inspected.risks.join("\n"), new RegExp(submodule.path));
    if (submodule.hasUncommittedChanges) assert.match(inspected.risks.join("\n"), /uncommitted changes.*untracked files.*2 commit\(s\) not merged/);
    if (submodule.warning) assert.match(inspected.risks.join("\n"), /could not verify commits/);
    await assert.rejects(() => f.service.deleteWorkspace("one"), /Workspace delete blocked.*Submodule/);
    assert.equal(f.calls.length + f.killed.length, 0);
    assert.equal(f.service.snapshot().workspaces.length, 3);
    await f.service.deleteWorkspace("one", true);
    await assert.rejects(() => f.service.finishWorkThread(f.input()), /Workspace delete blocked.*Submodule/);
    assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
    await f.service.finishWorkThread({ ...f.input(), forceWorkspaceIds: ["two"] });
    assert.deepEqual(f.calls.map((call) => call.force), [true, true]);
    assert.equal(f.service.snapshot().workspaces.length, 0);
    assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
  });
}

test("unchanged submodules do not warn or require approval for deletion and Finish", async () => {
  const f = await fixture();
  const submodules = [
    { path: "vendor/llama.cpp", initialized: true, activity: "unchanged" as const, hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 },
    { path: "vendor/llama-cpp-python/vendor/llama.cpp", initialized: true, activity: "unchanged" as const, hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 1890 }
  ];
  const changes: WorkspaceChangeInspection = { baseline: { source: "created", capturedAt: "start" }, submodules };
  const risk = { hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0, submodules, changes };
  f.risks.set("/work/one", risk);
  f.risks.set("/work/two", risk);
  assert.deepEqual((await f.service.inspectWorkspaceDeletion("one")).risks, []);
  assert.ok((await f.service.inspectWorkThreadFinish(f.threadId)).workspaces.every((item) => item.risks.length === 0));
  await f.service.deleteWorkspace("one");
  await f.service.finishWorkThread(f.input());
  // Git still needs --force to remove initialized submodules after the risk checks pass.
  assert.deepEqual(f.calls.map((call) => call.force), [true, true]);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
});

test("only changed submodules appear in deletion warnings", async () => {
  const f = await fixture();
  f.risks.set("/work/one", { hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0, submodules: [
    { path: "vendor/llama-cpp-python", initialized: true, activity: "version", hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 1 },
    { path: "vendor/llama-cpp-python/vendor/llama.cpp", initialized: true, activity: "unchanged", hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 1890 },
    { path: "vendor/model-optimizer", initialized: true, activity: "unchanged", hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0 }
  ] });
  const inspection = await f.service.inspectWorkspaceDeletion("one");
  assert.equal(inspection.risks.length, 1);
  assert.match(inspection.risks[0]!, /Submodule “vendor\/llama-cpp-python”:.*1 commit\(s\)/);
  await assert.rejects(() => f.service.deleteWorkspace("one"), /Workspace delete blocked/);
  assert.equal(f.calls.length + f.killed.length, 0);
});

test("partial deletion failure keeps thread active and retry touches only remaining workspaces", async () => {
  const f = await fixture(); f.failedDeletes.add("/work/two");
  await assert.rejects(() => f.service.finishWorkThread({ ...f.input(), outcome: "cancelled", note: "Not saved yet" }), /1 workspace\(s\) deleted.*not finished/);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
  assert.equal(f.service.snapshot().workThreads[0]!.completion, undefined);
  assert.deepEqual(f.service.snapshot().workspaces.map((item) => item.id), ["two", "main"]);
  const records = f.service.snapshot().workThreads[0]!.workspaceChanges!;
  assert.equal(records.find((record) => record.workspaceId === "one")?.outcome, "deleted");
  assert.equal(records.find((record) => record.workspaceId === "two")?.outcome, "failed");
  assert.match(records.find((record) => record.workspaceId === "two")?.error ?? "", /deletion failed/);
  f.failedDeletes.clear(); await f.service.finishWorkThread(f.input());
  assert.deepEqual(f.calls.map((item) => item.path), ["/work/one", "/work/two"]);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
  const reloaded = await new JsonStore(f.statePath).load();
  assert.equal(reloaded.workThreads[0]!.workspaceChanges?.length, 2);
  assert.ok(reloaded.workThreads[0]!.workspaceChanges!.every((record) => record.outcome === "deleted" && !record.error));
});

test("deletion retains structured submodule evidence independently of Doc autosaves and Finish", async () => {
  const f = await fixture();
  const changes = { baseline: { source: "created" as const, capturedAt: "start", commit: "a".repeat(40) }, submodules: [
    { path: "deps/core", hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0, initialized: true, activity: "version" as const,
      startCommit: "b".repeat(40), currentCommit: "c".repeat(40), files: ["core.ts"], commits: [{ hash: "c".repeat(40), subject: "Completed work" }] }
  ] };
  f.risks.set("/work/one", { hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0, submodules: changes.submodules, changes });
  const before = f.service.snapshot();
  const preview = await f.service.inspectWorkspaceDeletion("one");
  assert.deepEqual(f.service.snapshot(), before);
  assert.deepEqual(preview.changes, changes);
  const deleted = await f.service.deleteWorkspace("one", true);
  assert.equal(deleted.outcome, "deleted");
  assert.deepEqual(deleted.changes, changes);
  await f.service.saveWorkThreadDocument({ id: f.threadId, baseRevision: 0, content: "An unrelated Doc edit" });
  await f.service.finishWorkThread(f.input());
  const loaded = await new JsonStore(f.statePath).load();
  const record = loaded.workThreads[0]!.workspaceChanges!.find((item) => item.workspaceId === "one")!;
  assert.deepEqual(record.changes, changes);
  assert.match(loaded.workThreads[0]!.document!, /^An unrelated Doc edit\n\n## Work Summary/);
  assert.match(loaded.workThreads[0]!.document!, /deps\/core/);
  assert.equal(loaded.workThreads[0]!.status, "finished");
});

for (const outcome of ["completed", "cancelled"] as const) {
  test(`${outcome} Finish saves repository commits before cleanup and retains local and remote worktree histories through failure, retry and restart`, async () => {
    const f = await fixture();
    const changes: WorkspaceChangeInspection = { baseline: { source: "created", capturedAt: "start", commit: "a".repeat(40) },
      repository: { currentCommit: "b".repeat(40), commits: [{ hash: "b".repeat(40), subject: "期间工作" }] }, submodules: [] };
    for (const path of ["/work/one", "/work/two"]) f.risks.set(path, { hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount: 0, changes });
    f.changes.set("/repo", changes);
    f.failedDeletes.add("/work/two");
    const before = f.service.snapshot();
    const preview = await f.service.inspectWorkThreadFinish(f.threadId);
    assert.ok(preview.workspaces.every(workspace => workspace.keepsDirectory ? workspace.gitSkipped : workspace.changes?.repository?.commits.length === 1));
    assert.deepEqual(f.service.snapshot(), before);
    await assert.rejects(() => f.service.finishWorkThread({ ...f.input(), outcome }), /1 workspace\(s\) deleted/);
    const partial = await new JsonStore(f.statePath).load();
    assert.equal(partial.workThreads[0]!.workspaceChanges![0]!.outcome, "deleted");
    assert.equal(partial.workThreads[0]!.workspaceChanges![1]!.outcome, "failed");
    assert.ok(partial.workThreads[0]!.workspaceChanges!.every((record) => record.changes?.repository?.commits[0]?.subject === "期间工作"));
    f.failedDeletes.clear();
    await Promise.all([f.service.finishWorkThread({ ...f.input(), outcome }), f.service.saveWorkThreadDocument({ id: f.threadId, baseRevision: 0, content: "Keep this draft" })]);
    await f.service.reopenWorkThread(f.threadId);
    const loaded = await new JsonStore(f.statePath).load();
    const thread = loaded.workThreads[0]!;
    assert.match(thread.document!, /^Keep this draft\n\n## Work Summary/);
    assert.equal(thread.document!.match(/## Work Summary/g)?.length, 1);
    assert.match(thread.document!, /期间工作/);
    assert.equal(thread.completion?.outcome, outcome);
    assert.equal(thread.workspaceChanges!.length, 2);
    assert.ok(thread.workspaceChanges!.every((record) => record.outcome === "deleted"));
    assert.ok(thread.workspaceChanges!.every((record) => JSON.stringify(record.changes) === JSON.stringify(changes)));
  });
}

test("confirmation cannot delete an added, omitted or foreign workspace", async () => {
  const f = await fixture();
  for (const workspaceIds of [["one", "two"], ["one", "two", "main", "foreign"]]) await assert.rejects(() => f.service.finishWorkThread({ ...f.input(), workspaceIds }), /Workspaces changed/);
  const approved = f.input();
  await f.store.update((draft) => { draft.workspaces.push({ ...draft.workspaces[0]!, id: "added", name: "added" }); });
  await assert.rejects(() => f.service.finishWorkThread(approved), /Workspaces changed/);
  assert.equal(f.calls.length + f.killed.length, 0);
});

test("finish rechecks Git risks immediately before deletion", async () => {
  const f = await fixture();
  f.afterInspection(() => { if (f.inspected() === 2) f.risks.set("/work/one", { hasUncommittedChanges: true, hasUntrackedFiles: false, unmergedCommitCount: 0 }); });
  await assert.rejects(() => f.service.finishWorkThread(f.input()), /Workspace delete blocked/);
  assert.equal(f.calls.length + f.killed.length, 0);
});

test("running finish excludes competing finish, Pending, delete, and workspace/session creation", async () => {
  const f = await fixture(); let release!: () => void;
  await f.store.update((draft) => { draft.sessions[0]!.status = "exited"; });
  f.hold(new Promise<void>((resolve) => { release = resolve; }));
  const finishing = f.service.finishWorkThread(f.input());
  try {
    await assert.rejects(() => f.service.finishWorkThread(f.input()), /finish is in progress/);
    await assert.rejects(() => f.service.pendingWorkThread({ id: f.threadId }), /finish is in progress/);
    await assert.rejects(() => f.service.deleteWorkThread(f.threadId), /finish is in progress/);
    await assert.rejects(() => f.service.deleteWorkspace("one"), /finish is in progress/);
    await assert.rejects(() => f.service.createWorkspace({ workThreadId: f.threadId, projectId: "project", deviceId: "dev_local", name: "new", kind: "main" }), /finish is in progress/);
    await assert.rejects(() => f.service.createSession({ workspaceId: "one" }), /finish is in progress/);
    await assert.rejects(() => f.service.resumeSession("session-one"), /finish is in progress/);
  } finally { release(); await finishing; }
});

test("empty threads finish; finished threads and creating workspaces cannot finish", async () => {
  const f = await fixture();
  await f.store.update((draft) => { draft.workspaces[1]!.status = "creating"; });
  assert.match((await f.service.inspectWorkThreadFinish(f.threadId)).workspaces[1]!.error!, /creation/);
  await assert.rejects(() => f.service.finishWorkThread(f.input()), /creation/);
  assert.equal(f.calls.length, 0);
  const id = await f.service.createWorkThread({ name: "Empty" });
  await f.service.finishWorkThread({ id, workspaceIds: [], forceWorkspaceIds: [] });
  assert.equal(f.service.snapshot().workThreads.find((item) => item.id === id)!.status, "finished");
  await assert.rejects(() => f.service.finishWorkThread({ id, workspaceIds: [], forceWorkspaceIds: [] }), /already finished/);
});

test("legacy failed workspaces and base-directory aliases retain their directories and never run Git delete", async () => {
  const f = await fixture();
  await f.store.update((draft) => {
    draft.workspaces[0]!.path = ""; draft.workspaces[0]!.status = "error";
    draft.workspaces[1]!.path = "/repo";
  });
  await f.service.finishWorkThread(f.input());
  assert.equal(f.calls.length, 0);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
});

test("failed final persistence after successful deletion can retry an empty thread without deleting again", async () => {
  const f = await fixture();
  const update = f.store.update.bind(f.store);
  let failArchive = true;
  f.store.update = (mutator) => update((draft) => {
    mutator(draft);
    if (failArchive && draft.workThreads[0]!.status === "finished") throw new Error("archive save failed");
  });
  await assert.rejects(() => f.service.finishWorkThread(f.input()), /3 workspace\(s\) deleted/);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
  assert.equal(f.service.snapshot().workspaces.length, 0);
  assert.equal(f.service.snapshot().workThreads[0]!.completion, undefined);
  failArchive = false;
  await f.service.finishWorkThread(f.input());
  assert.equal(f.calls.length, 2);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
});

test("finish leaves standalone workspaces and other work threads untouched", async () => {
  const f = await fixture();
  const other = await f.service.createWorkThread({ name: "Other", content: "Other Doc" });
  await f.store.update((draft) => {
    draft.workspaces.push({ ...draft.workspaces[0]!, id: "standalone", name: "standalone", workThreadId: undefined });
    draft.workspaces.push({ ...draft.workspaces[1]!, id: "other", name: "other", workThreadId: other });
  });
  await f.service.finishWorkThread(f.input());
  assert.deepEqual(f.service.snapshot().workspaces.map((item) => item.id), ["standalone", "other"]);
  assert.equal(f.service.snapshot().workThreads.find((item) => item.id === other)!.status, "active");
});

test("finish cannot race an already running standalone workspace deletion", async () => {
  const f = await fixture(); let release!: () => void;
  f.hold(new Promise<void>((resolve) => { release = resolve; }));
  const deleting = f.service.deleteWorkspace("one");
  try {
    await assert.rejects(() => f.service.finishWorkThread(f.input()), /Deletion of one is already in progress/);
    assert.equal(f.calls.length, 0);
  } finally { release(); await deleting; }
  await f.service.finishWorkThread(f.input());
  assert.deepEqual(f.calls.map((item) => item.path), ["/work/one", "/work/two"]);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
});


test("deletion stops a live PTY even if its session metadata has not reconciled yet", async () => {
  const f = await fixture();
  await f.store.update((draft) => { draft.sessions[0]!.status = "exited"; });
  f.terminals.has = (id) => id === "session-one";
  await f.service.finishWorkThread(f.input());
  assert.ok(f.killed.includes("session-one"));
});

test("Finish and Delete skip Git and history for local and remote project directories", async () => {
  const probes: string[] = [];
  const f = await fixture({
    hasGitMetadata: async (path: string) => { probes.push(path); return false; },
    inspectWorkspaceChanges: async () => { throw new Error("unexpected Git check"); },
    deleteWorktree: async () => { throw new Error("unexpected worktree deletion"); }
  });
  const { service } = f;
  await f.store.update((draft) => {
    draft.checkouts[0]!.isGit = true;
    draft.workspaces = draft.workspaces.filter((w) => w.id !== "one");
    const remote = draft.workspaces.find((w) => w.id === "two")!;
    Object.assign(remote, { kind: "main", path: "/remote/project" });
  });
  const preview = await service.inspectWorkThreadFinish(f.threadId);
  for (const item of preview.workspaces) {
    assert.equal(item.keepsDirectory, true);
    assert.equal(item.gitSkipped, true);
    assert.equal(item.error, undefined);
    assert.deepEqual(item.risks, []);
  }
  assert.deepEqual(probes, []);
  assert.equal((await service.inspectWorkspaceDeletion("main")).gitSkipped, true);
  await service.finishWorkThread(f.input());
  assert.equal(service.snapshot().workThreads[0]!.status, "finished");
  assert.equal(service.snapshot().workThreads[0]!.workspaceChanges, undefined);
});

test("live Changes persists an inferred baseline once and reuses it after restart", async () => {
  const baseline = { commit: "a".repeat(40), source: "inferred" as const, capturedAt: "then", warning: "Starting point inferred; earlier work may be missing." };
  const seen: unknown[] = [];
  const runtime: Partial<WorkspaceGitRuntime> = { inspectBranchCommits: async (_path, _base, _refresh, _previous, start) => {
    seen.push(start);
    return { startingPoint: start ?? baseline, currentCommit: "b".repeat(40), commits: [{ hash: "b".repeat(40), subject: "Work" }] };
  } };
  const f = await fixture(runtime);
  await f.service.inspectBranchCommits("one", true);
  assert.deepEqual((await new JsonStore(f.statePath).load()).workspaces.find(w => w.id === "one")!.gitBaseline, baseline);
  await f.service.inspectBranchCommits("one", true);
  const restarted = new WorkspaceService(new JsonStore(f.statePath), f.terminals, () => ({ ...runtime } as WorkspaceGitRuntime));
  await restarted.initialize();
  await restarted.inspectBranchCommits("one", true);
  assert.deepEqual(seen, [undefined, baseline, baseline]);
});

test("weekly rollover archives notes and attributed activity exactly once, and Finish includes earlier weeks", async () => {
  const current = localCalendarWeek(new Date());
  const prior = localCalendarWeek(current.start, -1);
  const hash = "a".repeat(40);
  const f = await fixture({
    inspectBranchCommits: async () => ({ commits: [
      { hash, subject: "Worktree | weekly", committedAt: prior.start.toISOString() }
    ] })
  });
  const otherId = await f.service.createWorkThread({ name: "Other thread" });
  await f.store.update(draft => {
    const thread = draft.workThreads.find(item => item.id === f.threadId)!;
    thread.ongoing = true;
    thread.documentWeek = prior.firstDay;
    thread.codexSessions = [{
      codexSessionId: "codex", projectId: "project", projectName: "Repo", projectCode: "repo",
      deviceId: "dev_local", deviceName: "Local", workspaceId: "main", workspaceName: "main",
      terminalId: "session-main", cwd: "/repo", sessionTitle: "Codex | session",
      firstSeenAt: prior.start.toISOString(), lastSeenAt: current.start.toISOString(),
      activityDays: [prior.firstDay, current.firstDay]
    }];
  });
  const emit = (subject: string, hash: string) => f.terminals.emit("git-tracking", {
    terminalId: "session-main", workspaceId: "main", branch: "main", commit: {
      hash, subject, committedAt: prior.start.toISOString()
    }
  });
  emit("Main | weekly", "b".repeat(40));
  await f.store.update(() => {});
  assert.equal(f.service.snapshot().workThreads.find(item => item.id === otherId)!.mainCommits, undefined);
  assert.throws(() => f.service.readWeeklyArchive(otherId, prior.firstDay), /ongoing work/);
  await assert.rejects(f.service.rotateWeeklyDocument(f.threadId, 5), /document or workspaces changed/);
  assert.equal(f.service.snapshot().workThreads[0]!.document, "Keep my Doc");
  await Promise.all([f.service.rotateWeeklyDocument(f.threadId, 0), f.service.rotateWeeklyDocument(f.threadId, 0)]);
  const thread = f.service.snapshot().workThreads[0]!;
  assert.equal(thread.document, "");
  assert.equal(thread.documentWeek, current.firstDay);
  assert.deepEqual(thread.archivedWeeks, [prior.firstDay]);
  assert.equal(thread.weeklyArchives, undefined);
  const archive = f.service.readWeeklyArchive(f.threadId, prior.firstDay)!;
  assert.match(archive, /^Keep my Doc\n\n## Weekly Review/);
  for (const value of ["Worktree", "Main", "Codex"]) assert.ok(archive.includes(value + " \\|"));
  await f.service.finishWorkThread(f.input());
  const doc = f.service.snapshot().workThreads[0]!.document!;
  assert.match(doc, /Changes \(2\)/);
  assert.match(doc, /Codex sessions \(1\)/);
  await f.service.reopenWorkThread(f.threadId);
  await f.service.finishWorkThread(f.input());
  assert.match(f.service.snapshot().workThreads[0]!.document!.slice(doc.length), /Changes \(0\)/);
  assert.equal(f.service.readWeeklyArchive(f.threadId, prior.firstDay), archive);
});
