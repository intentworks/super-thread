import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";
import { createTodoSchema, todoTargetSchema, updateTodoSchema } from "../src/shared/contract";
import { CURRENT_SCHEMA_VERSION, emptySnapshot, type Todo, type WorkThread } from "../src/shared/domain";
import { completedTodoGroups, incompleteTodoGroups, localTodoDate, todoEntries, todoThreadOptions } from "../src/shared/todos";
import { visibleWorkspaces } from "../src/renderer/src/features/workspace/selection";
import { useWorkbenchStore } from "../src/renderer/src/state/workbench-store";

test("TODO IPC rejects empty titles, invalid dates and unexpected fields", () => {
  const input = { workThreadId: "thread", title: " Plan ", date: "2026-10-10" };
  assert.equal(createTodoSchema.parse(input).title, "Plan");
  for (const date of ["2026-02-29", "2026-04-31", "2026-13-01", "2026-1-1"]) assert.equal(createTodoSchema.safeParse({ ...input, date }).success, false);
  assert.equal(createTodoSchema.safeParse({ ...input, date: "2028-02-29" }).success, true);
  assert.equal(createTodoSchema.safeParse({ title: "Unscheduled" }).success, true);
  assert.equal(createTodoSchema.safeParse({ ...input, date: "" }).success, false);
  for (const title of ["   ", "x".repeat(501)]) assert.equal(createTodoSchema.safeParse({ ...input, title }).success, false);
  assert.equal(createTodoSchema.safeParse({ ...input, completedAt: "spoofed" }).success, false);
  assert.equal(updateTodoSchema.safeParse({ workThreadId: "thread", id: "todo" }).success, false);
  assert.equal(updateTodoSchema.safeParse({ id: "todo", date: null }).success, true);
  assert.equal(updateTodoSchema.safeParse({ id: "todo", date: "2026-04-31" }).success, false);
  assert.equal(updateTodoSchema.safeParse({ workThreadId: "thread", id: "todo", completed: "true" }).success, false);
  assert.equal(createTodoSchema.safeParse({ title: "Standalone", date: input.date }).success, true);
  for (const invalid of [{ workThreadId: "" }, { workThreadId: null }, { type: "other" }, { ...input, type: "life" }]) {
    assert.equal(createTodoSchema.safeParse({ title: "Plan", date: input.date, ...invalid }).success, false);
  }
  assert.equal(todoTargetSchema.safeParse({ id: "todo" }).success, true);
  assert.equal(todoTargetSchema.safeParse({ id: "todo", workThreadId: "" }).success, false);
});

test("TODO thread search excludes archived threads and matches literal names regardless of case", () => {
  const base: WorkThread = { id: "active", name: "Ship [UI] 中文", status: "active", pinned: false, createdAt: "then", updatedAt: "then" };
  const threads = [base, { ...base, id: "finished", status: "finished" as const }, { ...base, id: "other", name: "Backend" }];
  assert.deepEqual(todoThreadOptions(threads).map((thread) => thread.id), ["active", "other"]);
  assert.deepEqual(todoThreadOptions(threads, "  [ui] 中文  ").map((thread) => thread.id), ["active"]);
  assert.deepEqual(todoThreadOptions(threads, "absent"), []);
  assert.deepEqual(todoThreadOptions([{ ...base, status: "finished" }]), []);
});

test("standalone TODOs survive reload and thread deletion, and support all mutations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-standalone-todos-"));
  const path = join(directory, "state.json");
  const store = new JsonStore(path);
  await store.load();
  const service = new WorkspaceService(store);
  await service.createWorkThread({ name: "Keep separate" });
  const threadId = service.snapshot().workThreads[0]!.id;
  await Promise.all([
    service.createTodo({ title: "First standalone TODO", date: "2026-12-07" }),
    service.createTodo({ title: "Second standalone TODO", date: "2026-12-08" }),
    service.createTodo({ workThreadId: threadId, title: "Thread TODO", date: "2026-12-06" }),
    service.saveWorkThreadDocument({ id: threadId, baseRevision: 0, content: "# Unchanged" })
  ]);
  const snapshot = service.snapshot();
  assert.deepEqual(todoEntries(snapshot.workThreads, snapshot.standaloneTodos).map(({ todo }) => todo.title), ["Thread TODO", "First standalone TODO", "Second standalone TODO"]);
  const target = { id: snapshot.standaloneTodos.find((todo) => todo.title === "First standalone TODO")!.id };
  await assert.rejects(service.updateTodo({ ...target, workThreadId: threadId, completed: true }), /not found/);
  await assert.rejects(service.updateTodo({ id: snapshot.workThreads[0]!.todos![0]!.id, completed: true }), /not found/);
  await service.updateTodo({ ...target, completed: true, title: "Edited", date: "2026-12-09" });
  const completedAt = service.snapshot().standaloneTodos.find((todo) => todo.id === target.id)!.completedAt;
  assert.ok(completedAt);
  await service.updateTodo({ ...target, completed: true });
  assert.equal(service.snapshot().standaloneTodos.find((todo) => todo.id === target.id)!.completedAt, completedAt);
  assert.equal(service.snapshot().workThreads[0]!.documentUpdatedAt, snapshot.workThreads[0]!.documentUpdatedAt);
  await service.finishWorkThread({ id: threadId, workspaceIds: [], forceWorkspaceIds: [] });
  await assert.rejects(service.createTodo({ workThreadId: threadId, title: "Rejected", date: "2026-12-07" }), /finished/);
  // Archived TODO history remains editable even though new items require an active thread.
  await service.updateTodo({ workThreadId: threadId, id: snapshot.workThreads[0]!.todos![0]!.id, completed: true });
  await service.deleteWorkThread(threadId);
  const reloadedStore = new JsonStore(path);
  const reloaded = await reloadedStore.load();
  assert.equal(reloaded.standaloneTodos.length, 2);
  assert.equal(reloaded.workThreads.length, 0);
  assert.equal(reloaded.standaloneTodos.find((todo) => todo.id === target.id)!.completedAt, completedAt);
  const reloadedService = new WorkspaceService(reloadedStore);
  await reloadedService.updateTodo({ ...target, completed: false });
  assert.equal(reloadedService.snapshot().standaloneTodos.find((todo) => todo.id === target.id)!.completedAt, undefined);
  await reloadedService.deleteTodo(target);
  await assert.rejects(reloadedService.deleteTodo(target), /not found/);
  assert.deepEqual((await new JsonStore(path).load()).standaloneTodos.map((todo) => todo.title), ["Second standalone TODO"]);
});

test("a thread's focus list hides completed items while its history keeps older completions", () => {
  const today = new Date(2026, 9, 10, 12);
  const base: Todo = { id: "pending", title: "Old pending", date: "2020-01-01", createdAt: "2020-01-01T00:00:00Z", updatedAt: "2020-01-01T00:00:00Z" };
  const todos = [base, { ...base, id: "older", completedAt: new Date(2026, 8, 30, 11).toISOString() }, { ...base, id: "recent", completedAt: new Date(2026, 9, 10, 11).toISOString() }];
  const thread: WorkThread = { id: "finished", name: "History", status: "finished", pinned: false, todos, createdAt: base.createdAt, updatedAt: base.updatedAt };
  const entries = todoEntries([thread]);
  assert.deepEqual(Object.values(incompleteTodoGroups(entries, localTodoDate(today))).flat().map(({ todo }) => todo.id), ["pending"]);
  assert.deepEqual(Array.from(completedTodoGroups(entries), ([day, group]) => [day, group.map(({ todo }) => todo.id)]), [
    ["2026-10-10", ["recent"]], ["2026-09-30", ["older"]]
  ]);
});

test("incomplete TODOs are grouped by local planned date and oldest due dates come first", () => {
  const now = new Date(2026, 9, 10, 0, 1);
  const timestamp = now.toISOString();
  const base = { title: "Todo", createdAt: timestamp, updatedAt: timestamp };
  const todos: Todo[] = [
    { ...base, id: "unscheduled" },
    { ...base, id: "newer-unscheduled", createdAt: new Date(now.getTime() + 1000).toISOString() },
    { ...base, id: "future", date: "2026-10-11" },
    { ...base, id: "today", date: "2026-10-10" },
    { ...base, id: "yesterday", date: "2026-10-09" },
    { ...base, id: "earlier", date: "2026-10-07" },
    { ...base, id: "completed", date: "2026-10-08", completedAt: timestamp }
  ];
  const entries = todoEntries([], todos);
  const groups = incompleteTodoGroups(entries, localTodoDate(now));
  assert.deepEqual(Object.values(groups).map((group) => group.map(({ todo }) => todo.id)), [
    ["earlier", "yesterday"], ["today"], ["future"], ["newer-unscheduled", "unscheduled"]
  ]);
});

test("completed TODOs are grouped by local completion day and newest completions come first", () => {
  const createdAt = new Date(2026, 9, 8, 12).toISOString();
  const base = { title: "Todo", createdAt, updatedAt: createdAt };
  const todos: Todo[] = [
    { ...base, id: "yesterday", date: "2026-10-15", completedAt: new Date(2026, 9, 9, 23, 59).toISOString() },
    { ...base, id: "early", date: "2026-10-08", completedAt: new Date(2026, 9, 10, 0, 1).toISOString() },
    { ...base, id: "latest", completedAt: new Date(2026, 9, 10, 15).toISOString() },
    { ...base, id: "open", date: "2026-10-10" },
    { ...base, id: "unknown", completedAt: "unrecognized" }
  ];
  const thread: WorkThread = { ...base, id: "thread", name: "Thread", status: "active", pinned: false, todos: todos.slice(0, 2) };
  const groups = completedTodoGroups(todoEntries([thread], todos.slice(2)));
  assert.deepEqual(Array.from(groups, ([day, group]) => [day, group.map(({ todo }) => todo.id)]), [
    ["2026-10-10", ["latest", "early"]],
    ["2026-10-09", ["yesterday"]],
    [undefined, ["unknown"]]
  ]);
});

test("TODO persistence survives concurrent document saves, archive, reload and reopen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-todos-"));
  const path = join(directory, "state.json");
  const store = new JsonStore(path);
  await store.load();
  const service = new WorkspaceService(store);
  await service.createWorkThread({ name: "Daily" });
  const threadId = service.snapshot().workThreads[0]!.id;
  await Promise.all([
    service.createTodo({ workThreadId: threadId, title: " First ", date: "2026-10-10" }),
    service.saveWorkThreadDocument({ id: threadId, baseRevision: 0, content: "# Keep my draft" }),
    service.createTodo({ workThreadId: threadId, title: "Second" })
  ]);
  const thread = service.snapshot().workThreads[0]!;
  assert.equal(thread.todos?.length, 2);
  assert.equal(thread.document, "# Keep my draft");
  const todoId = thread.todos![0]!.id;
  const createdAt = thread.todos![0]!.createdAt;
  const target = { workThreadId: threadId, id: todoId };
  await service.updateTodo({ ...target, completed: true });
  const completedAt = service.snapshot().workThreads[0]!.todos![0]!.completedAt;
  assert.ok(completedAt);
  await service.updateTodo({ ...target, title: "Updated", date: "2026-10-09", completed: true });
  assert.equal(service.snapshot().workThreads[0]!.todos![0]!.completedAt, completedAt);
  assert.equal(service.snapshot().workThreads[0]!.todos![0]!.date, "2026-10-09");
  assert.equal(service.snapshot().workThreads[0]!.documentUpdatedAt, thread.documentUpdatedAt);
  await service.finishWorkThread({ id: threadId, workspaceIds: [], forceWorkspaceIds: [] });
  const reloadedStore = new JsonStore(path);
  const persisted = await reloadedStore.load();
  assert.equal(todoEntries(persisted.workThreads).length, 2);
  assert.equal(persisted.workThreads[0]!.status, "finished");
  assert.equal(persisted.workThreads[0]!.todos![0]!.date, "2026-10-09");
  assert.equal(persisted.workThreads[0]!.todos![1]!.date, undefined);
  const reloadedService = new WorkspaceService(reloadedStore);
  await reloadedService.updateTodo({ ...target, date: null });
  await reloadedService.updateTodo({ ...target, completed: false });
  assert.equal(reloadedService.snapshot().workThreads[0]!.todos![0]!.completedAt, undefined);
  const cleared = (await new JsonStore(path).load()).workThreads[0]!.todos![0]!;
  assert.equal(cleared.date, undefined);
  assert.equal(cleared.createdAt, createdAt);
  await reloadedService.reopenWorkThread(threadId);
  await reloadedService.deleteTodo(target);
  await assert.rejects(reloadedService.updateTodo({ ...target, completed: true }), /not found/);
  await assert.rejects(reloadedService.createTodo({ workThreadId: "missing", title: "Orphan", date: "2026-10-10" }), /not found/);
  await reloadedService.deleteWorkThread(threadId);
  assert.deepEqual(todoEntries((await new JsonStore(path).load()).workThreads), []);
});

test("schema 11 migrates without losing documents; All todos clears workspace selection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-todo-migration-"));
  const path = join(directory, "state.json");
  const snapshot = emptySnapshot();
  snapshot.schemaVersion = 11;
  snapshot.workThreads.push({ id: "legacy", name: "Legacy", status: "active", pinned: true, document: "# Existing", createdAt: "then", updatedAt: "then" });
  await writeFile(path, JSON.stringify(snapshot));
  const migrated = await new JsonStore(path).load();
  assert.equal(migrated.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(migrated.workThreads[0]!.document, "# Existing");
  assert.deepEqual(migrated.workThreads[0]!.todos, []);
  assert.deepEqual(migrated.standaloneTodos, []);
  useWorkbenchStore.getState().setActiveWorkspace("workspace");
  useWorkbenchStore.getState().showAllTodos();
  assert.deepEqual(useWorkbenchStore.getState().scope, { type: "all-todos" });
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, null);
  assert.deepEqual(visibleWorkspaces(migrated, { type: "all-todos" }), []);
});
