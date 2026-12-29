import type { AgentProvider } from "../src/main/runtime/personal-codex";
import { threadCheckouts } from "../src/shared/thread-environment";
import { filterWorkThreads } from "../src/renderer/src/features/workspace/work-thread-filters";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { JsonStore } from "../src/main/persistence/json-store";
import { WorkspaceService, type WorkspaceGitRuntime } from "../src/main/application/workspace-service";
import type { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { CURRENT_SCHEMA_VERSION, emptySnapshot, type Session, type WorkThread } from "../src/shared/domain";
import { MAX_WORK_THREAD_PENDING_NOTE_LENGTH, pendingWorkThreadSchema } from "../src/shared/contract";
import { DAY_MS, settleWorkThreadTime, workThreadElapsedMs, workThreadAge } from "../src/shared/work-thread-age";
import { defaultAppSettings } from "../src/shared/app-settings";
import { todoThreadOptions } from "../src/shared/todos";
import { visibleWorkspaces } from "../src/renderer/src/features/workspace/selection";
import { WorkThreadSearch } from "../src/renderer/src/features/workspace/work-thread-search";
import { activityEntries } from "../src/renderer/src/features/workspace/activity-entries";
import { sortedWorkThreads } from "../src/shared/work-thread-order";

const iso = (time: number): string => new Date(time).toISOString();
const origin = Date.parse("2026-11-01T00:00:00Z");
const thread = (): WorkThread => ({ id: "thread", name: "Waiting for API", status: "active", pinned: true, sidebarOrder: 4, document: "Keep Doc", documentUpdatedAt: iso(origin), todos: [], createdAt: iso(origin), updatedAt: iso(origin), elapsedMs: 0, activeSince: iso(origin) });

async function fixture(t: TestContext, git?: WorkspaceGitRuntime) {
  const root = await mkdtemp(join(tmpdir(), "superthread-pending-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "state.json");
  const created: Session[] = [];
  const killed: string[] = [];
  const terminals = Object.assign(new EventEmitter(), {
    has: () => false, create: (session: Session) => { created.push(session); return 100 + created.length; },
    kill: (id: string) => killed.push(id), shutdown: () => {}, write: () => {}, resize: () => {}, attach: () => ({ data: "", sequence: 0 })
  }) as unknown as TerminalRuntime;
  const store = new JsonStore(path);
  const service = new WorkspaceService(store, terminals, git ? () => git : undefined);
  await service.initialize();
  t.after(() => service.shutdown());
  await store.update((draft) => {
    draft.workThreads.push(thread());
    draft.projects.push({ id: "project", name: "Project", code: "project", createdAt: "now", updatedAt: "now" });
    draft.checkouts.push({ id: "checkout", projectId: "project", deviceId: "dev_local", path: root, isGit: false, createdAt: "now" });
    draft.workspaces.push({ id: "workspace", workThreadId: "thread", name: "Workspace", kind: "main", projectId: "project", deviceId: "dev_local", checkoutId: "checkout", path: root, branch: "", baseBranch: "", status: "ready", createdAt: "now", updatedAt: "now" });
    draft.sessions.push({ id: "session", workspaceId: "workspace", name: "Terminal", status: "running", shell: "/bin/zsh", createdAt: "now" });
  });
  return { root, path, store, service, created, killed, terminals };
}

test("clock accumulates repeated Active intervals and excludes Pending and Finished, across restart and reopen", () => {
  const item = thread();
  settleWorkThreadTime(item, iso(origin + 2 * DAY_MS));
  item.status = "pending";
  assert.equal(workThreadElapsedMs(item, origin + 7 * DAY_MS), 2 * DAY_MS);
  assert.equal(workThreadAge(item, defaultAppSettings(), origin + 7 * DAY_MS), null);
  const restored: WorkThread = JSON.parse(JSON.stringify(item));
  restored.status = "active"; restored.activeSince = iso(origin + 7 * DAY_MS);
  assert.deepEqual(workThreadAge(restored, defaultAppSettings(), origin + 8 * DAY_MS), { days: 3, level: "reminder" });
  settleWorkThreadTime(restored, iso(origin + 8 * DAY_MS));
  restored.status = "pending";
  assert.equal(workThreadElapsedMs(restored, origin + 100 * DAY_MS), 3 * DAY_MS);
  restored.status = "active"; restored.activeSince = iso(origin + 100 * DAY_MS);
  settleWorkThreadTime(restored, iso(origin + 104 * DAY_MS));
  restored.status = "finished";
  assert.equal(workThreadElapsedMs(restored, origin + 200 * DAY_MS), 7 * DAY_MS);
  restored.status = "active"; restored.activeSince = iso(origin + 200 * DAY_MS);
  assert.equal(workThreadElapsedMs(restored, origin + 201 * DAY_MS), 8 * DAY_MS);
});

test("pending input validates optional notes, exact fields and bounded lengths", () => {
  assert.deepEqual(pendingWorkThreadSchema.parse({ id: "thread" }), { id: "thread", note: "" });
  assert.equal(pendingWorkThreadSchema.parse({ id: "thread", note: "  等待\n账号  " }).note, "  等待\n账号  ");
  for (const patch of [{ id: "" }, { note: null }, { note: 2 }, { note: "x".repeat(MAX_WORK_THREAD_PENDING_NOTE_LENGTH + 1) }, { status: "active" }]) {
    assert.equal(pendingWorkThreadSchema.safeParse({ id: "thread", ...patch }).success, false);
  }
});

test("pending keeps live resources, pin/order and Doc; duplicate actions do not reset clocks", async (t) => {
  const f = await fixture(t);
  const before = f.service.snapshot();
  await f.service.pendingWorkThread({ id: "thread", note: "Waiting for API" });
  const pending = f.service.snapshot();
  const item = pending.workThreads[0]!;
  assert.equal(item.status, "pending"); assert.equal(item.activeSince, undefined);
  assert.ok(item.elapsedMs! > DAY_MS);
  assert.equal(item.documentUpdatedAt, before.workThreads[0]!.documentUpdatedAt);
  assert.equal(item.pinned, true); assert.equal(item.sidebarOrder, 4);
  assert.deepEqual(pending.workspaces, before.workspaces); assert.deepEqual(pending.sessions, before.sessions);
  assert.equal(f.created.length + f.killed.length, 0);
  await f.service.pendingWorkThread({ id: "thread", note: "Must not overwrite" });
  assert.deepEqual(f.service.snapshot().workThreads[0], item);
  assert.deepEqual((await new JsonStore(f.path).load()).workThreads[0], item);
  await f.service.updateWorkThreadPendingNote({ id: "thread", note: "API ready soon" });
  assert.equal(f.service.snapshot().workThreads[0]!.elapsedMs, item.elapsedMs);
  await f.service.createTodo({ workThreadId: "thread", title: "Check response", date: "2026-12-11" });
  assert.equal(f.service.snapshot().workThreads[0]!.status, "pending");
  assert.equal(todoThreadOptions(f.service.snapshot().workThreads).length, 1);
  await assert.rejects(() => f.service.createSession({ workspaceId: "workspace" }), /Continue/);
  await assert.rejects(() => f.service.createBrowser({ workspaceId: "workspace" }), /Continue/);
  await assert.rejects(() => f.service.createWorkspace({ workThreadId: "thread", deviceId: "dev_local", projectId: "project", name: "New", kind: "main" }), /Continue/);
  assert.equal(f.created.length, 0);
  assert.equal(visibleWorkspaces(pending, { type: "all-workspaces" }).length, 0);
  assert.equal(visibleWorkspaces(pending, { type: "work-thread", id: "thread" }).length, 1);
  assert.equal(new WorkThreadSearch().search(pending.workThreads, "API").pending.length, 1);
  assert.match(activityEntries({ ...pending, terminalPrograms: [{ sessionId: "session", programs: ["python"] }] })[0]!.context, /Pending/);
  await f.service.continueWorkThread("thread");
  const active = f.service.snapshot().workThreads[0]!;
  assert.equal(active.status, "active"); assert.ok(active.lastPending?.endedAt);
  assert.equal(active.elapsedMs, item.elapsedMs);
  await f.service.continueWorkThread("thread");
  assert.deepEqual(f.service.snapshot().workThreads[0], active);
  assert.equal(f.created.length + f.killed.length, 0);
});

test("failed pending and continue writes keep their committed state and allow retry", async (t) => {
  const f = await fixture(t);
  const before = f.service.snapshot().workThreads[0]!;
  await mkdir(`${f.path}.tmp`);
  await assert.rejects(() => f.service.pendingWorkThread({ id: "thread" }));
  assert.deepEqual(f.service.snapshot().workThreads[0], before);
  await rm(`${f.path}.tmp`, { recursive: true });
  await f.service.pendingWorkThread({ id: "thread" });
  const pending = f.service.snapshot().workThreads[0]!;
  await mkdir(`${f.path}.tmp`);
  await assert.rejects(() => f.service.continueWorkThread("thread"));
  assert.deepEqual(f.service.snapshot().workThreads[0], pending);
  await rm(`${f.path}.tmp`, { recursive: true });
  await f.service.continueWorkThread("thread");
});

test("Pending can Finish directly; failure freezes time and success retains history through Reopen", async (t) => {
  const f = await fixture(t);
  await f.service.pendingWorkThread({ id: "thread", note: "Waiting" });
  const pending = f.service.snapshot().workThreads[0]!;
  await assert.rejects(() => f.service.finishWorkThread({ id: "thread", workspaceIds: [], forceWorkspaceIds: [] }), /Workspaces changed/);
  assert.deepEqual(f.service.snapshot().workThreads[0], pending);
  assert.equal((await f.service.inspectWorkThreadFinish("thread")).workspaces.length, 1);
  await f.service.finishWorkThread({ id: "thread", workspaceIds: ["workspace"], forceWorkspaceIds: [], outcome: "cancelled", note: "No longer needed" });
  const finished = f.service.snapshot().workThreads[0]!;
  assert.equal(finished.status, "finished"); assert.equal(finished.elapsedMs, pending.elapsedMs);
  assert.equal(finished.lastPending?.endedAt, finished.finishedAt);
  assert.equal(f.service.snapshot().workspaces.length, 0);
  await assert.rejects(() => f.service.continueWorkThread("thread"), /Reopen/);
  await f.service.reopenWorkThread("thread");
  const reopened = f.service.snapshot().workThreads[0]!;
  assert.equal(reopened.status, "active"); assert.equal(reopened.elapsedMs, finished.elapsedMs);
  assert.equal(reopened.finishedAt, undefined); assert.deepEqual(reopened.completion, finished.completion);
  assert.equal(reopened.lastPending?.note, "Waiting"); assert.equal(f.service.snapshot().workspaces.length, 0);
});

test("pending cannot race independent workspace initialization", async (t) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const git = { createWorktree: async () => { entered(); await held; throw new Error("test creation failure"); } } as unknown as WorkspaceGitRuntime;
  const f = await fixture(t, git);
  await f.store.update((draft) => { draft.checkouts[0]!.isGit = true; });
  const creation = f.service.createWorkspace({ workThreadId: "thread", deviceId: "dev_local", projectId: "project", kind: "worktree", name: "Isolated", baseBranch: "main" });
  await started;
  await assert.rejects(() => f.service.pendingWorkThread({ id: "thread" }), /initialization/);
  release(); await assert.rejects(creation, /test creation failure/);
  await f.service.pendingWorkThread({ id: "thread" });
});

test("schema 20 retires only old Archived metadata before runtime restoration and preserves all disk contents", async (t) => {
  const f = await fixture(t);
  f.service.shutdown();
  const archivedPath = join(f.root, "old-worktree");
  await mkdir(archivedPath);
  await writeFile(join(archivedPath, "uncommitted.txt"), "Keep this file");
  const base = f.service.snapshot();
  const history = { workspaceId: "workspace", name: "Workspace", projectName: "Project", deviceName: "Mac", path: archivedPath, branch: "", keepsDirectory: true, runningSessionCount: 1, risks: [], checkedAt: iso(origin), outcome: "failed", updatedAt: iso(origin), error: "Old cleanup failed" };
  const codex = { codexSessionId: "saved-chat", workspaceId: "workspace", terminalId: "session", projectId: "project", projectName: "Project", projectCode: "project", deviceId: "dev_local", deviceName: "Mac", workspaceName: "Workspace", cwd: archivedPath, firstSeenAt: iso(origin), lastSeenAt: iso(origin) };
  const oldThread = { ...thread(), todos: [{ id: "kept-todo", title: "Remember", date: "2026-12-11", createdAt: iso(origin), updatedAt: iso(origin) }], codexSessions: [codex], status: "archived", archivedAt: iso(origin + 3 * DAY_MS), elapsedMs: undefined, activeSince: undefined };
  const saved = { ...base, schemaVersion: 19, workThreads: [oldThread, { ...thread(), id: "active", status: "active" }],
    workspaces: [{ ...base.workspaces[0]!, path: archivedPath, deletion: history }, { ...base.workspaces[0]!, id: "standalone", workThreadId: undefined }, { ...base.workspaces[0]!, id: "active-workspace", workThreadId: "active" }],
    sessions: [...base.sessions, { ...base.sessions[0]!, id: "active-session", workspaceId: "active-workspace", status: "exited" }],
    browserTabs: [{ id: "old-browser", workspaceId: "workspace", title: "Browser", url: "", order: 0, createdAt: "now", updatedAt: "now" }, { id: "active-browser", workspaceId: "active-workspace", title: "Kept browser", url: "", order: 0, createdAt: "now", updatedAt: "now" }],
    filePreviewTabs: [{ id: "old-preview", workspaceId: "workspace", path: "/preview", fileType: "markdown", order: 1, createdAt: "now", updatedAt: "now" }] };
  const original = JSON.stringify(saved);
  await writeFile(f.path, original);
  const migratedStore = new JsonStore(f.path);
  const migratedService = new WorkspaceService(migratedStore, f.terminals, () => { throw new Error("Migration must never access Git"); });
  await migratedService.initialize(); t.after(() => migratedService.shutdown());
  const migrated = migratedService.snapshot();
  assert.equal(migrated.schemaVersion, CURRENT_SCHEMA_VERSION);
  const retired = migrated.workThreads[0]!;
  assert.equal(retired.status, "finished"); assert.equal(retired.completion, undefined);
  assert.equal(retired.finishedAt, oldThread.archivedAt); assert.equal(retired.elapsedMs, 3 * DAY_MS);
  assert.deepEqual(retired.projectIds, ["project"]);
  assert.deepEqual(migrated.workspaces.map((item) => item.id), ["standalone", "active-workspace"]);
  assert.deepEqual(migrated.sessions.map((item) => item.id), ["active-session"]);
  assert.deepEqual(migrated.browserTabs.map((item) => item.id), ["active-browser"]);
  assert.equal(migrated.pluginTabs?.length, 0);
  assert.deepEqual(retired.todos, oldThread.todos);
  assert.deepEqual(retired.codexSessions, [codex]);
  assert.deepEqual(retired.workspaceChanges, [history]);
  assert.equal(retired.document, oldThread.document);
  assert.deepEqual(migrated.projects, base.projects); assert.deepEqual(migrated.checkouts, base.checkouts);
  assert.equal(f.created.length + f.killed.length, 0);
  assert.equal(await readFile(join(archivedPath, "uncommitted.txt"), "utf8"), "Keep this file");
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
  const persisted = await readFile(f.path, "utf8");
  await new JsonStore(f.path).load();
  assert.equal(await readFile(f.path, "utf8"), persisted);
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
});

test("migration estimates missing archive dates, preserves outcomes and does not invent invalid durations", async (t) => {
  const f = await fixture(t);
  const completion = { outcome: "cancelled", note: "Keep outcome", finishedAt: iso(origin + DAY_MS) };
  await writeFile(f.path, JSON.stringify({ ...emptySnapshot(), schemaVersion: 19, workThreads: [
    { ...thread(), status: "archived", completion },
    { ...thread(), id: "unknown", status: "archived", archivedAt: "bad", createdAt: "bad", updatedAt: "bad" }
  ] }));
  const loaded = await new JsonStore(f.path).load();
  assert.deepEqual(loaded.workThreads[0]!.completion, completion);
  assert.equal(loaded.workThreads[0]!.finishedAtEstimated, true);
  assert.equal(loaded.workThreads[0]!.elapsedMs, DAY_MS);
  assert.equal(workThreadElapsedMs(loaded.workThreads[1]!, Date.now()), null);
});

test("migration save failure preserves the original snapshot and backup and retries without publishing partial data", async (t) => {
  const f = await fixture(t);
  const original = JSON.stringify({ ...emptySnapshot(), schemaVersion: 19, workThreads: [{ ...thread(), status: "archived", archivedAt: iso(origin + DAY_MS) }] });
  await writeFile(f.path, original);
  await mkdir(`${f.path}.tmp`);
  const store = new JsonStore(f.path);
  await assert.rejects(() => store.load());
  assert.equal(await readFile(f.path, "utf8"), original);
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
  assert.deepEqual(store.snapshot(), emptySnapshot());
  await rm(`${f.path}.tmp`, { recursive: true });
  assert.equal((await store.load()).workThreads[0]!.status, "finished");
  assert.equal(await readFile(`${f.path}.before-v20.bak`, "utf8"), original);
});

test("pending cannot interrupt a terminal that has started but has not committed its session record", async (t) => {
  const f = await fixture(t);
  const creation = f.service.createSession({ workspaceId: "workspace", name: "Concurrent shell" });
  await assert.rejects(() => f.service.pendingWorkThread({ id: "thread" }), /initialization/);
  const created = await creation;
  assert.equal(f.killed.includes(created.session.id), false);
  assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
  await f.service.pendingWorkThread({ id: "thread" });
});

test("partial cleanup failure from Pending stays frozen and retry only cleans remaining workspaces", async (t) => {
  const f = await fixture(t);
  await f.store.update((draft) => {
    draft.workspaces.push({ ...draft.workspaces[0]!, id: "second", name: "Second" });
    draft.sessions.push({ ...draft.sessions[0]!, id: "second-session", workspaceId: "second" });
  });
  await f.service.pendingWorkThread({ id: "thread", note: "Blocked" });
  const elapsed = f.service.snapshot().workThreads[0]!.elapsedMs;
  const kill = f.terminals.kill;
  f.terminals.kill = (id) => { if (id === "second-session") throw new Error("simulated close failure"); kill(id); };
  const progress: import("../src/shared/work-thread-finish").WorkThreadFinishProgress[] = [];
  const report = (event: typeof progress[number]) => { progress.push(event); };
  await f.service.inspectWorkThreadFinish("thread", report);
  assert.deepEqual(progress[1], { step: "inspect", name: "Second", position: 2, total: 2 });
  await assert.rejects(() => f.service.finishWorkThread({ id: "thread", workspaceIds: ["workspace", "second"], forceWorkspaceIds: [] }, report), /1 workspace\(s\) deleted/);
  assert.deepEqual(progress.map(event => event.step), [
    "inspect", "inspect", "validate", "validate",
    "recheck", "summary", "terminals", "metadata",
    "recheck", "summary", "terminals"
  ]);
  assert.deepEqual(progress.at(-1), { step: "terminals", name: "Second", position: 2, total: 2 });
  const remaining = f.service.snapshot();
  assert.equal(remaining.workThreads[0]!.status, "pending");
  assert.equal(remaining.workThreads[0]!.elapsedMs, elapsed);
  assert.equal(remaining.workThreads[0]!.completion, undefined);
  assert.deepEqual(remaining.workspaces.map((item) => item.id), ["second"]);
  f.terminals.kill = kill;
  progress.length = 0;
  await f.service.finishWorkThread({ id: "thread", workspaceIds: ["second"], forceWorkspaceIds: [] }, report);
  assert.deepEqual(progress[0], { step: "validate", name: "Second", position: 1, total: 1 });
  assert.deepEqual(progress.at(-1), { step: "finish" });
  assert.equal(f.service.snapshot().workThreads[0]!.status, "finished");
  assert.equal(f.service.snapshot().workThreads[0]!.elapsedMs, elapsed);
  assert.deepEqual(f.killed, ["session", "second-session"]);
});

const after = (predecessorId: string, mode: "automatic" | "manual" = "manual") => ({ predecessorId, mode });
const finish = (id: string) => ({ id, workspaceIds: [], forceWorkspaceIds: [] });

test("an MCP reading plan persists in order with native TODOs and enforces the approved dependencies", async (t) => {
  const { service, store, path, created } = await fixture(t);
  await store.update((draft) => {
    draft.workThreads.push({ ...thread(), id: "unordered", name: "Existing plan", status: "planned", pinned: false, sidebarOrder: undefined });
  });
  const before = service.snapshot();
  let notifications = 0;
  service.on("changed", () => { notifications++; });
  const names = ["Set reading goals", "Read chapter 1", "Read chapter 2", "Compare notes", "Draft a summary", "Review the summary"];
  const results = await service.createPlannedWorkThreads({ workThreadId: "thread" }, {
    threads: names.map((name, index) => ({
      key: `read-${index}`,
      name,
      content: `## Goal\n\n${name}\n\n## Completion\n\nProduce one page of notes`,
      predecessor: index === 0 ? undefined : `read-${index - 1}`,
      todos: [{ title: "Capture one insight", date: "2027-01-15" }]
    }))
  }, () => true);
  assert.equal(notifications, 1);
  assert.equal(results.length, names.length);
  const saved = await new JsonStore(path).load();
  const persisted = sortedWorkThreads(saved.workThreads).slice(2);
  assert.deepEqual(persisted.map((item) => item.name), names);
  for (const [index, item] of persisted.entries()) {
    const expectedPlan = index ? after(results[index - 1]!.id) : undefined;
    assert.equal(item.id, results[index]!.id);
    assert.equal(item.status, "planned");
    assert.equal(item.activeSince, undefined);
    assert.deepEqual(item.plan, expectedPlan);
    assert.deepEqual(item.environment, { checkoutIds: ["checkout"], workspaces: [] });
    assert.match(item.document!, /Produce one page of notes/);
    assert.equal(item.todos?.[0]?.title, "Capture one insight");
    assert.equal(item.todos?.[0]?.date, "2027-01-15");
  }
  assert.deepEqual(saved.workThreads[0], before.workThreads[0]);
  assert.equal(sortedWorkThreads(saved.workThreads)[1]?.id, "unordered");
  assert.deepEqual(service.snapshot().workspaces, before.workspaces);
  assert.equal(created.length, 0);
  const first = results[0]!.id;
  const second = results[1]!.id;
  const third = results[2]!.id;
  await assert.rejects(service.startWorkThread(second), /previous/);
  await service.startWorkThread(first);
  await service.finishWorkThread(finish(first));
  await assert.rejects(service.startWorkThread(third), /previous/);
  await service.startWorkThread(second);
  await service.finishWorkThread({ ...finish(second), outcome: "cancelled" });
  await assert.rejects(service.startWorkThread(third), /previous/);
});

test("an invalid, unauthorized, or failed MCP batch leaves no partial plan", async (t) => {
  const { service, path } = await fixture(t);
  const before = service.snapshot();
  const start = { key: "read", name: "Read first", content: "Notes" };
  const next = { key: "review", name: "Review notes", content: "Summary", predecessor: "read" };
  const create = (threads: object[], authorized = () => true) => service.createPlannedWorkThreads({ workThreadId: "thread" }, { threads }, authorized);
  await assert.rejects(create([start, { ...next, key: "read" }]), /unique batch key/);
  await assert.rejects(create([start, { ...next, name: "READ FIRST" }]), /review.*already exists/);
  await assert.rejects(create([start, { ...next, name: "Waiting for API" }]), /review.*already exists/);
  await assert.rejects(create([next, start]), /earlier batch key/);
  await assert.rejects(create([start, { ...next, predecessor: "other-existing-thread" }]), /earlier batch key/);
  let authorized = true;
  const queued = create([start, next], () => authorized);
  authorized = false;
  await assert.rejects(queued, /access expired/);
  await mkdir(`${path}.tmp`);
  await assert.rejects(create([start, next]));
  await rm(`${path}.tmp`, { recursive: true });
  assert.deepEqual(service.snapshot(), before);
  const anchored = { ...start, predecessor: "current", activation: "automatic" };
  const batch = create([anchored, { ...next, predecessor: "current" }]);
  const rename = assert.rejects(service.renameWorkThread({ id: "thread", name: anchored.name }), /already exists/);
  const [[a, b]] = await Promise.all([batch, rename]);
  assert.equal(a?.predecessorId, "thread");
  assert.equal(a?.activation, "automatic");
  assert.equal(b?.predecessorId, "thread");
  assert.equal(b?.activation, "manual");
  await assert.rejects(create([anchored, next]), /already exists/);
  assert.equal(service.snapshot().workThreads.length, before.workThreads.length + 2);
});

test("MCP planning lists open work and can create a plan from a standalone Workspace", async (t) => {
  const { service, store } = await fixture(t);
  await store.update((draft) => {
    const workspace = draft.workspaces[0]!;
    draft.workspaces.push({ ...workspace, id: "standalone", workThreadId: undefined });
    for (const status of ["planned", "pending", "finished"] as const) {
      draft.workThreads.push({ ...thread(), id: status, name: status, status });
    }
  });
  assert.deepEqual(service.listOpenWorkThreads().map((item) => item.id), ["pending", "planned", "thread"]);
  assert.deepEqual(service.listOpenWorkThreads("pending").map((item) => item.id), ["planned", "thread"]);
  const scope = { workspaceId: "standalone" };
  const start = { key: "read", name: "Read the book", content: "Prepare notes" };
  const create = (threads: object[]) => service.createPlannedWorkThreads(scope, { threads }, () => true);
  await assert.rejects(create([{ ...start, predecessor: "current" }]), /no current Work Thread/);
  const results = await create([start, { key: "review", name: "Review the book", content: "Share notes", predecessor: "read" }]);
  assert.equal(results[0]?.predecessorId, null);
  assert.equal(results[1]?.predecessorId, results[0]?.id);
  for (const result of results) {
    const item = service.snapshot().workThreads.find((thread) => thread.id === result.id);
    assert.deepEqual(item?.environment, { checkoutIds: ["checkout"], workspaces: [] });
  }
});

test("planning persists a searchable Doc and TODOs without running a clock or a workspace", async (t) => {
  const f = await fixture(t);
  const id = await f.service.createWorkThread({ name: "Later", content: "Release checklist", plan: null });
  await f.service.createTodo({ workThreadId: id, title: "Plan", date: "2026-12-14" });
  const saved = await new JsonStore(f.path).load();
  const planned = saved.workThreads.find((thread) => thread.id === id)!;
  assert.equal(planned.status, "planned");
  assert.equal(planned.activeSince, undefined);
  assert.equal(workThreadElapsedMs(planned, Date.now() + 30 * DAY_MS), 0);
  assert.equal(workThreadAge(planned, saved.settings, Date.now() + 30 * DAY_MS), null);
  assert.equal(planned.todos?.length, 1);
  assert.equal(todoThreadOptions(saved.workThreads, "Later").length, 1);
  const results = new WorkThreadSearch().search(saved.workThreads, "checklist");
  assert.equal(results.planned.length, 1);
  assert.deepEqual(results.all, results.planned);
  await assert.rejects(f.service.createWorkspace({ workThreadId: id, deviceId: "dev_local", projectId: "project", name: "New", kind: "main" }), /Start/);
  await assert.rejects(f.service.continueWorkThread(id), /Start/);
  await assert.rejects(f.service.reopenWorkThread(id), /Start/);
  await assert.rejects(f.service.finishWorkThread(finish(id)), /Start/);
  await f.service.startWorkThread(id);
  const started = f.service.snapshot().workThreads.find((thread) => thread.id === id)!;
  assert.equal(started.status, "active");
  assert.ok(started.activeSince);
  assert.equal(started.documentUpdatedAt, planned.documentUpdatedAt);
  assert.equal(f.created.length, 0);
  await f.service.startWorkThread(id);
  assert.deepEqual(f.service.snapshot().workThreads.find((thread) => thread.id === id), started);
});

test("Finish starts automatic and explicitly selected successors together, leaving later steps and manual work waiting", async (t) => {
  const f = await fixture(t);
  const first = await f.service.createWorkThread({ name: "First" });
  const next = await f.service.createWorkThread({ name: "Next", plan: after(first, "automatic") });
  const final = await f.service.createWorkThread({ name: "Last", plan: after(next, "automatic") });
  const manual = await f.service.createWorkThread({ name: "Manual", plan: after(first) });
  await f.service.pendingWorkThread({ id: "thread", note: "Waiting", plan: after(first) });
  const before = f.service.snapshot();
  const get = (id: string) => f.service.snapshot().workThreads.find((thread) => thread.id === id)!;
  await assert.rejects(f.service.startWorkThread(next), /previous/);
  await assert.rejects(f.service.continueWorkThread("thread"), /previous/);
  await assert.rejects(f.service.finishWorkThread({ ...finish(first), startThreadIds: [final] }), /changed/);
  assert.deepEqual(f.service.snapshot().workThreads, before.workThreads);
  await f.service.finishWorkThread({ ...finish(first), startThreadIds: ["thread"] });
  assert.equal(get(next).status, "active");
  assert.equal(get(next).activeSince, get(first).finishedAt);
  assert.equal(get(next).plan, undefined);
  assert.equal(get("thread").status, "active");
  assert.equal(get("thread").lastPending?.endedAt, get(first).finishedAt);
  assert.equal(get("thread").elapsedMs, before.workThreads[0]!.elapsedMs);
  assert.equal(get(manual).status, "planned");
  assert.equal(get(final).status, "planned");
  assert.deepEqual(f.service.snapshot().sessions, before.sessions);
  assert.equal(f.created.length + f.killed.length, 0);
  await f.service.startWorkThread(manual);
  assert.equal(get(manual).plan, undefined);
  await f.service.finishWorkThread(finish(next));
  assert.equal(get(final).activeSince, get(next).finishedAt);
  const active = get(final);
  await f.service.reopenWorkThread(next);
  await f.service.finishWorkThread(finish(next));
  assert.deepEqual(get(final), active);
});

test("plans reject cycles and missing predecessors and can be deleted without dangling dependencies", async (t) => {
  const f = await fixture(t);
  const a = await f.service.createWorkThread({ name: "A", plan: null });
  const b = await f.service.createWorkThread({ name: "B", plan: after(a) });
  const c = await f.service.createWorkThread({ name: "C", plan: after(b) });
  await assert.rejects(f.service.setWorkThreadPlan({ id: a, plan: after(c) }), /itself/);
  await assert.rejects(f.service.setWorkThreadPlan({ id: a, plan: after(a) }), /itself/);
  await assert.rejects(f.service.createWorkThread({ name: "Invalid", plan: after("missing") }), /no longer exists/);
  await f.service.deleteWorkThread(a);
  assert.equal(f.service.snapshot().workThreads.find(thread => thread.id === b)?.plan, undefined);
  assert.deepEqual(f.service.snapshot().workThreads.find(thread => thread.id === c)?.plan, after(b));
  await f.service.startWorkThread(b);
  await f.service.pendingWorkThread({ id: "thread" });
  await f.service.setWorkThreadPlan({ id: "thread", plan: after(b, "automatic"), note: "Blocked" });
  const saved = await new JsonStore(f.path).load();
  assert.deepEqual(saved.workThreads[0]!.plan, after(b, "automatic"));
  assert.equal(saved.workThreads[0]!.lastPending?.note, "Blocked");
  await f.service.finishWorkThread(finish(b));
  assert.equal(f.service.snapshot().workThreads[0]!.status, "active");
  await f.service.startWorkThread(c);
});

test("failed cleanup, cancellation and failed final writes cannot activate successors", async (t) => {
  const f = await fixture(t);
  const id = await f.service.createWorkThread({ name: "Next", plan: after("thread", "automatic") });
  const input = { ...finish("thread"), workspaceIds: ["workspace"] };
  const kill = f.terminals.kill;
  f.terminals.kill = () => { throw new Error("cleanup failed"); };
  await assert.rejects(f.service.finishWorkThread(input), /cleanup failed/);
  assert.equal(f.service.snapshot().workThreads[1]!.status, "planned");
  f.terminals.kill = kill;
  await f.service.finishWorkThread({ ...input, outcome: "cancelled" });
  await assert.rejects(f.service.startWorkThread(id), /previous/);
  await f.service.reopenWorkThread("thread");
  const before = f.service.snapshot();
  await mkdir(f.path + ".tmp");
  await assert.rejects(f.service.finishWorkThread(finish("thread")));
  assert.deepEqual(f.service.snapshot().workThreads, before.workThreads);
  await rm(f.path + ".tmp", { recursive: true });
  await f.service.finishWorkThread(finish("thread"));
  const saved = await new JsonStore(f.path).load();
  assert.equal(saved.workThreads[1]!.status, "active");
  assert.equal(saved.workThreads[1]!.activeSince, saved.workThreads[0]!.finishedAt);
});

const environment = (name: string) => ({
  checkoutIds: [] as string[],
  workspaces: [{ entryId: name, configuration: { projectId: "project", deviceId: "dev_local", name, kind: "main" as const } }]
});

async function waitSetup(service: WorkspaceService, id: string) {
  for (let i = 0; i < 200; i++) {
    const item = service.snapshot().workThreads.find(t => t.id === id)!;
    if (!item.provisioning || item.provisioning.error) return item;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("Setup did not settle");
}

test("planned environments persist without resources, filter by project and start once", async t => {
  const f = await fixture(t);
  const id = await f.service.createWorkThread({ name: "Future", plan: null, environment: environment("later") });
  const before = await new JsonStore(f.path).load();
  const item = before.workThreads[1]!;
  assert.deepEqual(item.environment?.checkoutIds, ["checkout"]);
  assert.deepEqual(threadCheckouts(before, before.workThreads[0]!), ["checkout"]);
  assert.deepEqual(filterWorkThreads([item], [], "project", null, before.checkouts), [item]);
  assert.equal(before.workspaces.length, 1);
  assert.equal(f.created.length, 0);
  await f.service.configureThread({ id, action: "save", environment: environment("edited") });
  await f.service.startWorkThread(id);
  assert.equal((await waitSetup(f.service, id)).provisioning, undefined);
  assert.equal(f.service.snapshot().workspaces[1]!.name, "edited");
  await f.service.pendingWorkThread({ id });
  await f.service.continueWorkThread(id);
  await f.service.startWorkThread(id);
  assert.equal(f.created.length, 1);
  await f.service.finishWorkThread({ ...finish(id), workspaceIds: [f.created[0]!.workspaceId] });
  await f.service.reopenWorkThread(id);
  assert.equal(f.created.length, 1);
});

test("insert previous transfers dependency atomically and preserves the live workspace", async t => {
  const f = await fixture(t);
  const before = f.service.snapshot();
  const insertBefore = { id: "thread", expectedStatus: "active" as const, mode: "automatic" as const };
  await assert.rejects(f.service.createWorkThread({ name: "Bad", plan: null, insertBefore, environment: environment("Workspace") }));
  assert.deepEqual(f.service.snapshot().workThreads, before.workThreads);
  const a = await f.service.createWorkThread({ name: "First", plan: null, insertBefore });
  assert.equal(f.service.snapshot().workThreads[0]!.status, "pending");
  const x = await f.service.createWorkThread({ name: "Inserted", plan: null, insertBefore: { ...insertBefore, expectedStatus: "pending", mode: "manual" } });
  const saved = f.service.snapshot();
  assert.deepEqual(saved.workThreads[0]!.plan, after(x));
  assert.deepEqual(saved.workThreads[2]!.plan, after(a, "automatic"));
  assert.deepEqual(saved.sessions, before.sessions);
  assert.deepEqual(saved.workspaces, before.workspaces);
  assert.equal(f.created.length + f.killed.length, 0);
  await assert.rejects(f.service.createWorkThread({ name: "Stale", plan: null, insertBefore }), /changed/);
});

test("automatic and manually selected setups run independently after successful Finish", async t => {
  const f = await fixture(t);
  const first = await f.service.createWorkThread({ name: "First" });
  const a = await f.service.createWorkThread({ name: "Automatic", plan: after(first, "automatic"), environment: environment("auto") });
  const b = await f.service.createWorkThread({ name: "Selected", plan: after(first), environment: environment("selected") });
  await f.service.finishWorkThread({ ...finish(first), outcome: "cancelled" });
  assert.equal(f.created.length, 0);
  await f.service.reopenWorkThread(first);
  await f.service.finishWorkThread({ ...finish(first), startThreadIds: [b] });
  for (const id of [a, b]) assert.equal((await waitSetup(f.service, id)).provisioning, undefined);
  assert.equal(f.created.length, 2);
  assert.equal(f.service.snapshot().workThreads[1]!.status, "finished");
});

test("partial setup failure retains successful items and retries only remaining work", async t => {
  const f = await fixture(t);
  await f.store.update(draft => {
    draft.projects.push({ ...draft.projects[0]!, id: "other", code: "other" });
    draft.checkouts.push({ ...draft.checkouts[0]!, projectId: "other", id: "second" });
  });
  const config = environment("first");
  const second = environment("second").workspaces[0]!;
  second.configuration.projectId = "other";
  config.workspaces.push(second);
  const id = await f.service.createWorkThread({ name: "Partial", plan: null, environment: config });
  await assert.rejects(f.service.deleteProject("other"), /Partial/);
  const original = f.terminals.create;
  f.terminals.create = (...args) => {
    if (f.created.length) throw new Error("offline");
    return original(...args);
  };
  await f.service.startWorkThread(id);
  const failed = await waitSetup(f.service, id);
  assert.equal(failed.provisioning?.completed, 1);
  assert.match(failed.provisioning!.error!, /offline/);
  assert.equal(failed.environment?.workspaces.length, 1);
  await assert.rejects(f.service.pendingWorkThread({ id }), /discard/);
  f.terminals.create = original;
  await f.service.configureThread({ id, action: "retry" });
  assert.equal((await waitSetup(f.service, id)).provisioning, undefined);
  assert.equal(f.created.length, 2);
  assert.deepEqual(f.service.snapshot().workspaces.slice(1).map(w => w.name), ["first", "second"]);
});

test("interrupted setup waits for review after restart and can be discarded", async t => {
  const f = await fixture(t);
  const id = await f.service.createWorkThread({ name: "Interrupted", plan: null, environment: environment("remaining") });
  await f.store.update(draft => {
    Object.assign(draft.workThreads[1]!, { status: "active", provisioning: { completed: 0, currentId: "reserved" } });
    draft.sessions = [];
  });
  await f.service.initialize();
  assert.match(f.service.snapshot().workThreads[1]!.provisioning!.error!, /interrupted/);
  await f.service.configureThread({ id, action: "discard" });
  assert.equal(f.created.length, 0);
  assert.equal(f.service.snapshot().workThreads[1]!.environment?.workspaces.length, 0);
});

test("deferred remote worktree uses the configured branch and links only on activation", async t => {
  const operations: string[] = [];
  const f = await fixture(t, {
    createWorktree: async (path: string, code: string, name: string, branch: string) => {
      operations.push([path, code, name, branch].join(" "));
      return { path: "/device/work", branch: "work/api" };
    },
    linkWorktreePaths: async (_source: string, _target: string, paths: string[]) => { operations.push(...paths); }
  } as WorkspaceGitRuntime);
  await f.store.update(draft => {
    draft.devices.push({ id: "remote", name: "Remote", type: "remote", status: "unknown", createdAt: "now" });
    draft.connections.push({ deviceId: "remote", transport: "ssh", config: { host: "example.invalid" } });
    draft.checkouts.push({ ...draft.checkouts[0]!, id: "remote-checkout", deviceId: "remote", isGit: true, path: "/device/base" });
  });
  const id = await f.service.createWorkThread({ name: "API", plan: null, environment: {
    checkoutIds: ["checkout"], workspaces: [{ entryId: "api", configuration: {
      kind: "worktree", name: "api", baseBranch: "develop", linkPaths: ["cache"], deviceId: "remote", projectId: "project"
    } }]
  } });
  const saved = await new JsonStore(f.path).load();
  assert.deepEqual(threadCheckouts(saved, saved.workThreads[1]!), ["checkout", "remote-checkout"]);
  assert.deepEqual(operations, []);
  await f.service.startWorkThread(id);
  assert.equal((await waitSetup(f.service, id)).provisioning, undefined);
  assert.deepEqual(operations, ["/device/base project api develop", "cache"]);
  assert.equal(f.created.length, 1);
});

test("offline SSH checkout pauses before launching a local SSH client terminal", async t => {
  const f = await fixture(t);
  const service = new WorkspaceService(f.store, f.terminals, undefined, undefined, undefined,
    () => ({ run: async () => { throw new Error("device unreachable"); } }));
  t.after(() => service.shutdown());
  await f.store.update(draft => {
    draft.devices.push({ id: "remote", name: "Remote", type: "remote", status: "unknown", createdAt: "now" });
    draft.connections.push({ deviceId: "remote", transport: "ssh", config: { host: "example.invalid" } });
    draft.checkouts.push({ ...draft.checkouts[0]!, id: "remote-checkout", deviceId: "remote", path: "/device/base" });
  });
  const config = environment("offline");
  config.workspaces[0]!.configuration.deviceId = "remote";
  const id = await service.createWorkThread({ name: "Offline", plan: null, environment: config });
  await service.startWorkThread(id);
  const paused = await waitSetup(service, id);
  assert.match(paused.provisioning!.error!, /unreachable/);
  assert.equal(paused.status, "active");
  assert.equal(f.created.length, 0);
  assert.equal(service.snapshot().workspaces.length, 1);
});

test("Personal Agent plans require no source workspace, preview first and persist once", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root, store, created } = await fixture(t);
  const home = join(root, "Agent Home");
  let checks = 0;
  const provider: AgentProvider = {
    async check() { if (!checks++) throw new Error("not installed"); return "codex-cli 1.0.0"; },
    async reply(cwd, prompt, _signal, _progress, _phase, session) {
      assert.equal(cwd, home);
      assert.doesNotMatch(prompt, /Keep Doc/);
      assert.match(JSON.stringify(session.call("read_document", {threadId:"thread"})), /Keep Doc/);
      assert.deepEqual(session.context.preferences, {kind:"untrusted", name:"working_preferences", value:"Prefer experiments"});
      assert.doesNotMatch(prompt, /Prefer experiments/);
      assert.ok(!prompt.includes(root));
      if (prompt === "Plan a baseline measurement and compare results and add a Todo to review") {
        session.call("request_preview_confirmation", { includeTodos: true });
        return "Measure a baseline and compare results. Draft a preview?";
      }
      session.call("propose_work_threads", {"threads":[{"key":"a","name":"Measure","content":"Collect baseline"},{"key":"b","predecessor":"a","name":"Compare","content":"Compare results","todos":[{"title":"Review"}]}]});
      return "Draft";
    }
  };
  const agent = new PersonalAgent(home, service, provider);
  await assert.rejects(agent.request({action:"open"}), /not installed/);
  await Promise.all([agent.request({action:"open"}),agent.request({action:"open"})]);
  assert.equal(checks, 2);
  await agent.request({action:"preferences", text:"Prefer experiments", language:"en"});
  const summary = await agent.request({action:"send", text:"Plan a baseline measurement and compare results and add a Todo to review"});
  assert.equal(summary.turns[0]?.plan, undefined);
  const result = await agent.request({action:"send", text:"Yes, draft it"});
  assert.equal(store.snapshot().workThreads.length, 1);
  const apply = { action:"apply", id:result.turns[1]!.id, keys:["a","b"], includeTodos:true };
  await assert.rejects(agent.request({...apply,keys:["b"]}));
  const reviewer = new PersonalAgent(home,service,provider);
  assert.deepEqual((await reviewer.request({action:"open"})).turns[1]?.plan, result.turns[1]?.plan);
  const applied = await reviewer.request(apply);
  assert.deepEqual(applied.references?.map(r => r.type), ["work-thread", "work-thread", "todo"]);
  assert.ok(applied.references?.every(r => r.id));
  const restored = new PersonalAgent(home, service, provider);
  assert.deepEqual((await restored.request({action:"open"})).turns[1]?.created, ["Measure","Compare"]);
  const archived = await restored.request({action:"reset"});
  assert.equal(archived.turns.length,0);
  const resumed = await restored.request({action:"resume",id:result.chatId});
  assert.equal(resumed.turns[0]?.question,"Plan a baseline measurement and compare results and add a Todo to review");
  assert.equal(resumed.chatId,result.chatId);
  assert.ok(resumed.chats?.some(chat => chat.id === archived.chatId));
  const restarted = new PersonalAgent(home,service,provider);
  assert.equal((await restarted.request({action:"open"})).chatId,resumed.chatId);
  const blank = await restarted.request({action:"resume",id:archived.chatId});
  assert.deepEqual(blank.turns,[]);
  assert.equal((await restored.request({action:"resume",id:result.chatId})).turns[0]?.question,"Plan a baseline measurement and compare results and add a Todo to review");
  await assert.rejects(restored.request({action:"resume",id:"../current"}));
  await assert.rejects(restored.request(apply));
  const [,a,b] = store.snapshot().workThreads;
  assert.equal(a?.status, "planned");
  assert.equal(a?.environment, undefined);
  assert.equal(b?.plan?.predecessorId,a?.id);
  assert.equal(b?.todos?.[0]?.title,"Review");
  assert.equal(created.length,0);
});

test("Personal Agent renames and deletes independent chats, including legacy files", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root, store } = await fixture(t);
  const home = join(root, "Chat list");
  const dir = join(home, "conversations");
  await mkdir(dir, {recursive:true});
  await writeFile(join(dir, "current.json"), JSON.stringify([{question:"Existing", answer:"First"}]));
  const provider = { async check() { return "codex"; }, async reply() { return "Reply"; } };
  const agent = new PersonalAgent(home,service,provider);
  const first = await agent.request({action:"open"});
  assert.equal(first.chats?.[0]?.title,"Existing");
  const second = await agent.request({action:"reset"});
  assert.equal(second.chats?.length,2);
  await assert.rejects(agent.request({action:"rename", id:first.chatId, title:"   "}));
  await assert.rejects(agent.request({action:"delete", id:"../instructions.md"}));
  const renamed = await agent.request({action:"rename", id:first.chatId, title:"  研究  "});
  assert.equal(renamed.chatId,second.chatId);
  assert.equal(renamed.chats?.find(c => c.id === first.chatId)?.title,"研究");
  await agent.request({action:"resume", id:first.chatId});
  const reply = await agent.request({action:"send", text:"Continue"});
  assert.equal(reply.turns.length,2);
  const restarted = new PersonalAgent(home,service,provider);
  assert.equal((await restarted.request({action:"open"})).chats?.find(c => c.id === first.chatId)?.title,"研究");
  const remaining = await restarted.request({action:"delete",id:second.chatId});
  assert.equal(remaining.chatId,first.chatId);
  assert.equal(remaining.chats?.length,1);
  await assert.rejects(restarted.request({action:"resume",id:second.chatId}));
  const third = await restarted.request({action:"reset"});
  assert.equal((await restarted.request({action:"delete",id:third.chatId})).chatId,first.chatId);
  const fresh = await restarted.request({action:"delete",id:first.chatId});
  assert.notEqual(fresh.chatId,first.chatId);
  assert.deepEqual(fresh.turns,[]);
  assert.equal(fresh.chats?.length,1);
  await assert.rejects(readFile(join(dir,"current.json")),/ENOENT/);
  assert.equal(store.snapshot().workThreads.length,1);
});

test("Thread Agent keeps discussions independent, prioritizes the current thread and preserves global selection", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root, store } = await fixture(t);
  await store.update(s => { s.workThreads.push({...thread(), id:"other", name:"Latency", document:"Reference latency data"}); });
  const prompts: string[] = [];
  const provider: AgentProvider = {
    async check() { return "codex"; },
    async reply(_home, prompt, _signal, _progress, _phase, session) {
      if (!prompts.length) {
        assert.equal(prompt, "Compare latency");
        assert.equal(session.context.work?.name, "current_work");
        assert.equal(session.context.work?.kind, "untrusted");
      }
      prompts.push(session.context.work?.value ?? "");
      if (prompts.length === 1) assert.match(JSON.stringify(session.call("read_document",{threadId:"other"})), /Reference latency data/);
      return "A reply";
    }
  };
  const home = join(root, "Thread conversations");
  const agent = new PersonalAgent(home,service,provider);
  const global = await agent.request({action:"open"});
  const tab = {action:"open", threadId:"thread"};
  const [opened, concurrent] = await Promise.all([agent.request(tab), agent.request(tab)]);
  assert.equal(opened.chatId, concurrent.chatId);
  assert.equal(opened.chats?.filter(c => c.threadId === "thread").length, 1);
  assert.equal(opened.chats?.length, 2);
  const first = await agent.request({action:"send", threadId:"thread", text:"Compare latency"});
  assert.equal(first.chatId, opened.chatId);
  assert.match(prompts[0]!, /"focus":"thread","name":"Waiting for API"/);
  assert.doesNotMatch(prompts[0]!, /Reference latency data/);
  assert.equal(first.turns[0]?.focus,"Waiting for API");
  const other = await agent.request({action:"send", threadId:"other", text:"What next?"});
  assert.notEqual(other.chatId,first.chatId);
  assert.doesNotMatch(prompts[1]!, /Compare latency/);
  const restored = new PersonalAgent(home,service,provider);
  const reopened = await restored.request(tab);
  assert.equal(reopened.chatId,first.chatId);
  assert.equal(reopened.turns[0]?.question,"Compare latency");
  const main = await restored.request({action:"send", text:"Global question"});
  assert.equal(main.chatId,global.chatId);
  assert.equal(main.turns[0]?.focus,undefined);
  assert.equal(main.chats?.length,3);
  await store.update(s => { s.workThreads.find(t => t.id === "thread")!.name = "Renamed API"; });
  await restored.request({action:"rename", id:first.chatId, title:"My discussion"});
  await restored.request({action:"resume", id:first.chatId});
  const continued = await restored.request({action:"send", text:"Continue from global"});
  assert.equal(continued.turns.at(-1)?.focus, "Renamed API");
  assert.match(prompts.at(-1)!, /"focus":"thread"/);
  assert.equal((await restored.request(tab)).turns.length, 2);
  const fresh = await restored.request({action:"reset"});
  assert.equal(fresh.chats?.filter(c => c.threadId === "thread").length, 1);
  assert.equal(fresh.chats?.find(c => c.id === fresh.chatId)?.threadId, undefined);
  await restored.request({action:"delete",id:first.chatId});
  const recreated = await restored.request(tab);
  assert.equal(recreated.turns.length,0);
  assert.notEqual(recreated.chatId,first.chatId);
  assert.equal(recreated.chats?.filter(c => c.threadId === "thread").length, 1);
  await assert.rejects(restored.request({action:"open",threadId:"missing"}),/no longer available/);
});

test("Personal Agent cancellation during setup or streaming leaves history unchanged", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  let replies = 0;
  const agent = new PersonalAgent(join(root, "Agent Home"), service, {
    async check() { return "codex-cli"; },
    async reply(_home, _prompt, _signal, progress) {
      replies++;
      progress?.("partial");
      return "late completion";
    }
  });
  await agent.request({action: "open"});
  const send = { action: "send", text: "Plan" };
  const starting = agent.request(send);
  agent.cancel();
  await assert.rejects(starting, {name: "AbortError"});
  assert.equal(replies, 0);
  const previews: string[] = [];
  await assert.rejects(agent.request(send, text => {
    if (text.phase !== "writing") return;
    previews.push(text.answer);
    agent.cancel();
  }), {name: "AbortError"});
  assert.deepEqual(previews, ["partial"]);
  assert.deepEqual((await agent.request({action:"open"})).turns, []);
});

test("Personal Agent shares the saved response language across chats and preserves legacy instructions", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  const home = join(root, "Preferences");
  await mkdir(home);
  await writeFile(join(home, "instructions.md"), "Be concise");
  const prompts: string[] = [];
  const provider: AgentProvider = {
    async check() { return "codex"; },
    async reply(_home, prompt, _signal, _progress, _phase, session) {
      assert.equal(prompt, prompts.length ? "Hello" : "你好");
      prompts.push(session.context.language!.value);
      return "Draft<plan></plan>";
    }
  };
  const agent = new PersonalAgent(home, service, provider);
  const initial = await agent.request({action:"open"});
  assert.equal(initial.language, "en");
  assert.equal(initial.instructions, "Be concise");
  await agent.request({action:"send", text:"你好"});
  assert.match(prompts[0]!, /Response language: English/);
  const preferences = {action:"preferences", text:initial.instructions};
  await agent.request({...preferences, language:"zh"});
  await assert.rejects(agent.request({...preferences, language:"fr"}));
  const restarted = new PersonalAgent(home, service, provider);
  const result = await restarted.request({action:"send", threadId:"thread", text:"Hello"});
  assert.equal(result.language, "zh");
  assert.equal(result.instructions, initial.instructions);
  assert.match(prompts[1]!, /Response language: Simplified Chinese/);
  assert.match(result.turns[0]!.answer, /具体变化/);
});

test("Personal Agent keeps clarification local to the chat and rejects premature previews", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  const home = join(root, "Clarification");
  const premature = 'Draft<plan>{"threads":[{"key":"a","name":"Measure","content":"Baseline"}]}</plan>';
  const replies = [premature, "What should change?", "Reduce startup to 2s. Draft it?",
    premature, "What target instead?", premature];
  const provider: AgentProvider = {
    async check() { return "codex"; },
    async reply(_home, prompt, _signal, _progress, _phase, session) {
      if (prompt === "Get startup down to 2s") {
        assert.throws(() => session.call("request_preview_confirmation", {extra:true}));
        session.call("request_preview_confirmation", {});
        assert.throws(() => session.call("request_preview_confirmation", {}));
      }
      assert.throws(() => session.call("propose_work_threads", {}), prompt === "Actually, change the target" ? /threads/ : /Confirm/);
      return replies.shift()!;
    }
  };
  const agent = new PersonalAgent(home, service, provider);
  await agent.request({action:"open"});
  const first = await agent.request({action:"send", text:"帮我规划启动优化"});
  assert.match(first.turns[0]!.answer, /What concrete change/);
  assert.equal(first.turns[0]?.plan, undefined);
  await assert.rejects(agent.request({action:"apply", id:first.turns[0]!.id, keys:["a"]}));
  await agent.request({action:"send", text:"Startup is slow"});
  const summary = await agent.request({action:"send", text:"Get startup down to 2s"});
  assert.equal(summary.turns.at(-1)?.answer, "Reduce startup to 2s. Draft it?");
  const restarted = new PersonalAgent(home, service, provider);
  const other = await restarted.request({action:"send", threadId:"thread", text:"Yes"});
  assert.equal(other.turns[0]?.plan, undefined);
  await restarted.request({action:"send", text:"Actually, change the target"});
  const revised = await restarted.request({action:"send", text:"3s"});
  assert.equal(revised.turns.at(-1)?.plan, undefined);
});

test("Personal Agent forwards setup and hidden proposal progress through the shared bridge payload", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  const plan = {threads:[{key:"a",name:"Measure",content:"Collect a baseline"}]};
  const agent = new PersonalAgent(join(root, "Progress Home"), service, {
    async check() { return "codex-cli"; },
    async reply(_home, prompt, _signal, progress, phase, session) {
      if (prompt === "Plan a baseline") {
        session.call("request_preview_confirmation", {});
        return "Collect a baseline. Draft a preview?";
      }
      phase?.("starting");
      phase?.("connecting");
      phase?.("thinking");
      progress?.("Draft");
      assert.throws(() => session.call("propose_work_threads", {threads:[]}));
      session.call("propose_work_threads", plan);
      assert.throws(() => session.call("request_preview_confirmation", {}));
      assert.throws(() => session.call("propose_work_threads", plan));
      progress?.("Draft");
      return "Draft";
    }
  });
  await agent.request({action:"open"});
  const updates: import("../src/shared/contract").AgentProgress[] = [];
  await agent.request({action:"send", text:"Plan a baseline"});
  const result = await agent.request({action:"send", text:"Yes"}, update => updates.push(update));
  assert.deepEqual(updates.map(p => p.phase), ["preparing", "starting", "connecting", "thinking", "writing", "generating-plan", "generating-plan"]);
  assert.deepEqual(updates.slice(4).map(p => p.answer), ["Draft", "Draft", "Draft"]);
  assert.equal(result.turns.at(-1)?.plan?.threads[0]?.name, "Measure");
  assert.equal(result.turns.at(-1)?.answer, "Draft");
});

test("Agent relations preserve entity IDs across restart, rename, completion and deletion", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { agentRelations } = await import("../src/shared/agent-relations");
  const { service, root, store } = await fixture(t);
  const home = join(root, "Related Agent");
  const provider = { async check() { return "codex"; }, async reply() { return "Reply"; } };
  const agent = new PersonalAgent(home, service, provider);
  const opened = await agent.request({action:"open", threadId:"thread"});
  const captured = await agent.request({action:"captureTodo", chatId:opened.chatId, threadId:"thread", title:"Check API"});
  assert.equal(captured.references?.length, 2);
  await assert.rejects(agent.request({action:"captureTodo", chatId:opened.chatId, threadId:"other", title:"Wrong thread"}), /does not belong/);
  const todoId = captured.references!.find(r => r.type === "todo")!.id;
  await store.update(s => {
    s.workThreads[0]!.name = "Renamed thread";
    const todo = s.workThreads[0]!.todos!.find(t => t.id === todoId)!;
    todo.title = "Renamed Todo";
    todo.completedAt = new Date().toISOString();
  });
  const restored = await new PersonalAgent(home,service,provider).request({action:"open", threadId:"thread"});
  const items = agentRelations([...restored.references!, ...restored.references!], service.snapshot());
  assert.equal(items.length, 2);
  assert.equal(items[0]!.title, "Renamed thread");
  assert.equal(items[1]!.title, "Renamed Todo");
  assert.equal(items[1]!.status, "completed");
  await store.update(s => { s.workThreads[0]!.todos = []; });
  assert.equal(agentRelations(restored.references!, service.snapshot())[1]!.available, false);
  const fresh = await agent.request({action:"reset"});
  assert.deepEqual(fresh.references, []);
  await agent.request({action:"delete", id:opened.chatId});
  assert.equal(service.snapshot().workThreads.length, 1);
});

test("Personal Agent persists native IDs per chat and recovers only completed local history after interruption", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  const home = join(root,"Native agent");
  const sessions: (string | undefined)[] = [];
  const provider: AgentProvider = {
    async check() { return "codex"; },
    async reply(_home, prompt, _signal, _progress, _phase, session) {
      sessions.push(session.threadId);
      session.submitted = true;
      if (sessions.length === 3) throw new Error("interrupted");
      if (sessions.length === 4) {
        assert.doesNotMatch(prompt,/first message/);
        assert.match(session.recoveryHistory()!,/first message/);
        assert.doesNotMatch(session.recoveryHistory()!,/interrupted message|second chat/);
      }
      session.threadId ??= "native-" + sessions.length;
      return "reply";
    }
  };
  const agent = new PersonalAgent(home,service,provider);
  const { chatId } = await agent.request({action:"open"});
  await agent.request({action:"send",text:"first message"});
  await agent.request({action:"reset"});
  await agent.request({action:"send",text:"second chat"});
  const restarted = new PersonalAgent(home,service,provider);
  await restarted.request({action:"resume",id:chatId});
  await assert.rejects(restarted.request({action:"send",text:"interrupted message"}),/interrupted/);
  await restarted.request({action:"send",text:"retry"});
  await restarted.request({action:"send",text:"continue"});
  assert.deepEqual(sessions,[undefined,undefined,"native-1",undefined,"native-4"]);
});

test("agent tools keep queries narrow, validate saved revisions and expire after each turn", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root, store } = await fixture(t);
  await store.update(s => {
    const thread = s.workThreads[0]!;
    thread.document = "x".repeat(3999) + "📚private body";
    thread.documentRevision = 5;
    thread.todos = Array.from({length: 23}, (_, i) => ({id:String(i), title:"task" + i, createdAt:"", updatedAt:""}));
  });
  const home = join(root,"Agent migration");
  const id = "00000000-0000-4000-8000-000000000000";
  const dir = join(home,"conversations");
  await mkdir(dir, {recursive:true});
  await writeFile(join(dir,"current.json"), JSON.stringify({toolVersion:2,codexThreadId:"old-tools", turns:[
    {id,question:"previous question",answer:"saved",plan:{threads:[{key:"a",name:"old",content:"doc",todos:[]}]}}
  ]}));
  let expired: (() => unknown) | undefined;
  const agent = new PersonalAgent(home,service,{
    async check() { return "codex"; },
    async reply(_home, prompt, _signal, _progress, _phase, session) {
      assert.doesNotMatch(prompt,/private body|task0/);
      if (expired) {
        assert.throws(expired,/expired/);
        assert.equal(session.threadId,"new-tools");
        return "ok";
      }
      assert.equal(session.threadId,undefined);
      assert.match(session.recoveryHistory()!, /previous question/);
      session.threadId = "new-tools";
      const call = session.call;
      const target = {threadId:"thread"};
      expired = () => call("get_progress",target);
      assert.doesNotMatch(JSON.stringify(call("search_work_threads",{query:"private body"})), /private body|task0/);
      assert.doesNotMatch(JSON.stringify(call("get_work_thread",target)), /private body|task0/);
      assert.doesNotMatch(JSON.stringify(call("get_progress",target)), /private body|task0/);
      assert.match(JSON.stringify(call("list_todos",{...target,limit:1})),/task0/);
      assert.doesNotMatch(JSON.stringify(call("list_todos",{...target,limit:1})),/task1/);
      assert.throws(() => call("list_todos",{limit:21}));
      assert.throws(() => call("list_todos",{...target,chatId:id}));
      assert.throws(() => call("update_document",target));
      assert.throws(() => call("propose_work_threads",{threads:[{key:"a",name:"B",content:"x"}]}),/Confirm/);
      assert.deepEqual(call("read_document",{...target,revision:4}),{status:"conflict",revision:5});
      assert.match(JSON.stringify(call("read_document",target)),/"nextOffset":3999/);
      assert.match(JSON.stringify(call("read_document",{...target,offset:3999,revision:5})),/📚private body/);
      return "ok";
    }
  });
  assert.equal((await agent.request({action:"open"})).turns[0]?.plan?.threads[0]?.name,"old");
  await agent.request({action:"send",text:"check"});
  assert.deepEqual(JSON.parse(await readFile(join(dir,"current.json"), "utf8")).previousCodexThreadIds, ["old-tools"]);
  assert.throws(expired!,/expired/);
  await agent.request({action:"send",text:"continue"});
});

test("cancelled structured previews leave no card or new work behind", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root, store } = await fixture(t);
  const agent = new PersonalAgent(join(root,"Cancel draft"),service,{
    async check() { return "codex"; },
    async reply(_home,prompt,_signal,_progress,_phase,session) {
      if (prompt === "plan") {
        session.call("request_preview_confirmation", {});
        return "Draft it?";
      }
      const entry = {key:"a",name:"Proposed",content:"body"};
      for (const predecessor of ["current","missing","a"]) {
        assert.throws(() => session.call("propose_work_threads",{threads:[{...entry,predecessor}]}));
      }
      session.call("propose_work_threads",{threads:[entry]});
      return "";
    }
  });
  await agent.request({action:"open"});
  await agent.request({action:"send",text:"plan"});
  await assert.rejects(agent.request({action:"send",text:"yes"}, event => {
    if (event.phase === "generating-plan") agent.cancel();
  }),{name:"AbortError"});
  assert.equal((await agent.request({action:"open"})).turns.length,1);
  assert.equal(store.snapshot().workThreads.length,1);
});

test("migration retries with only eight completed exchanges and no duplicated question", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  const home = join(root, "Migration retry");
  const dir = join(home, "conversations");
  await mkdir(dir, {recursive:true});
  const file = join(dir, "current.json");
  const turns = Array.from({length:10}, (_,i) => ({question:"q"+i, answer:"a"+i, awaitingConfirmation:i===9}));
  const original = {toolVersion:2, codexThreadId:"legacy", turns};
  await writeFile(file, JSON.stringify(original));
  let attempts = 0;
  const agent = new PersonalAgent(home,service,{
    async check() { return "codex"; },
    async reply(_home, prompt, _signal, _progress, _phase, session) {
      assert.equal(prompt,"是的");
      assert.equal(session.threadId,undefined);
      const recovery = JSON.parse(session.recoveryHistory()!);
      assert.equal(recovery.awaitingConfirmation,true);
      assert.deepEqual(recovery.history,turns.slice(-8).map(({question,answer})=>({question,answer})));
      session.submitted = true;
      session.call("propose_work_threads",{threads:[{key:"a",name:"Test",content:"Draft"}]});
      if (!attempts++) throw new Error("failed turn");
      session.threadId = "new";
      return "Preview";
    }
  });
  const send = {action:"send",text:"是的"};
  await assert.rejects(agent.request(send),/failed turn/);
  assert.deepEqual(JSON.parse(await readFile(file,"utf8")),original);
  const result = await agent.request(send);
  assert.equal(result.turns.length,11);
  assert.equal(result.turns.at(-1)?.plan?.threads.length,1);
  assert.deepEqual(JSON.parse(await readFile(file,"utf8")).previousCodexThreadIds,["legacy"]);
});

test("Personal Agent previews updates and deletion, rejects stale proposals, and applies only on confirmation", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  const id = await service.createWorkThread({ name: "Draft", content: "Original", plan: null });
  const child = await service.createWorkThread({ name: "Next", plan: after(id, "automatic") });
  const home = join(root, "Agent edits");
  const provider: AgentProvider = {
    async check() { return "codex-cli 1.0.0"; },
    async reply(_home, prompt, _signal, _progress, _phase, session) {
      const thread = service.snapshot().workThreads.find(item => item.id === id)!;
      if (prompt === "Delete Draft") {
        session.call("propose_work_thread_change", { kind: "delete", threadId: id });
      } else {
        session.call("propose_work_thread_change", {
          kind: "update", threadId: id, name: "Revised", baseRevision: thread.documentRevision ?? 0,
          edit: { kind: "append", markdown: "Next steps" }
        });
      }
      return "Review in SuperThread.";
    }
  };
  const agent = new PersonalAgent(home, service, provider);
  await agent.request({ action: "open" });
  const current = () => service.snapshot().workThreads.find(thread => thread.id === id);
  const previewId = async (text: string) => (await agent.request({ action: "send", text })).turns.at(-1)!.id;
  const apply = (id: string) => agent.request({ action: "applyThreadChange", id });
  const stale = await previewId("Revise Draft");
  assert.equal(current()?.name, "Draft");
  assert.equal(current()?.document, "Original");
  await service.saveWorkThreadDocument({ id, baseRevision: 0, content: "Changed elsewhere" });
  await assert.rejects(apply(stale), /changed/);
  assert.equal(current()?.name, "Draft");
  const update = await previewId("Revise Draft again");
  const updated = await apply(update);
  assert.equal(updated.turns.at(-1)?.threadChangeApplied, true);
  assert.equal(current()?.name, "Revised");
  assert.equal(current()?.document, "Changed elsewhere\n\nNext steps");
  await assert.rejects(apply(update), /Refresh/);

  const deletion = await previewId("Delete Draft");
  assert.equal(current()?.name, "Revised");
  const restored = new PersonalAgent(home, service, provider);
  const reopened = await restored.request({ action: "open" });
  assert.equal(reopened.turns.at(-1)?.threadChange?.kind, "delete");
  await restored.request({ action: "applyThreadChange", id: deletion });
  assert.equal(current(), undefined);
  const successor = service.snapshot().workThreads.find(thread => thread.id === child);
  assert.equal(successor?.plan, undefined);
  assert.equal(successor?.status, "planned");
});

test("Personal Agent drops implicit Todos from Work Thread proposals", async t => {
  const { PersonalAgent } = await import("../src/main/application/personal-agent");
  const { service, root } = await fixture(t);
  const agent = new PersonalAgent(join(root, "No implicit Todos"), service, {
    async check() { return "codex-cli 1.0.0"; },
    async reply(_home, text, _signal, _progress, _phase, session) {
      if (text === "Plan it") session.call("request_preview_confirmation", {});
      else session.call("propose_work_threads", {
        threads: [{ key: "read", name: "Read", content: "Read chapter one", todos: [{ title: "Unrequested task" }] }]
      });
      return "Review in SuperThread.";
    }
  });
  await agent.request({ action: "open" });
  await agent.request({ action: "send", text: "Plan it" });
  const preview = (await agent.request({ action: "send", text: "Yes" })).turns.at(-1)!;
  assert.deepEqual(preview.plan?.threads[0]?.todos, []);
  await agent.request({ action: "apply", id: preview.id, keys: ["read"], includeTodos: true });
  assert.deepEqual(service.snapshot().workThreads.find(thread => thread.name === "Read")?.todos, []);
});

test("remembering a selection appends once at the reviewed revision and keeps independent work", async t => {
  const {service,store,path} = await fixture(t);
  const note = {id:"thread",workspaceId:"workspace",baseRevision:0,kind:"Decision" as const,text:"Measure queue time"};
  const [a,b] = await Promise.all([service.rememberSelection(note),service.rememberSelection(note)]);
  assert.deepEqual([a.status,b.status], ["saved","conflict"]);
  assert.match(a.content, /^Keep Doc\n\n### Decision\n\nMeasure queue time\n\n_From Workspace · /);
  await service.createTodo({workThreadId:"thread",title:"Keep"});
  await service.saveWorkThreadDocument({id:"thread",baseRevision:1,content:"New text"});
  assert.equal((await service.rememberSelection({...note,baseRevision:1})).status,"conflict");
  await service.rememberSelection({...note,baseRevision:2,kind:"Open question"});
  const saved = (await new JsonStore(path).load()).workThreads[0]!;
  assert.match(saved.document!,/^New text\n\n### Open question/);
  assert.equal(saved.todos?.length,1);
  await store.update(d => {delete d.workspaces[0]!.workThreadId;});
  await assert.rejects(service.rememberSelection({...note,baseRevision:3}), /expired/);
});
