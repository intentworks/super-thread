import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ServerMode } from "../src/main/application/server-mode";
import { businessData, fingerprint } from "../src/main/application/server-data";
import { taskOutcome } from "../src/server/autonomous-execution";
import { AutonomousService } from "../src/server/autonomous-service";
import { ServerService } from "../src/server/service";
import { emptySnapshot } from "../src/shared/domain";
import { fixture, gate, ws, dates } from "../tools/formal/fixture";

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const text = (title: string) => ({ title, description: "scope", acceptance: "verify" });
const output = (status = "completed") => ({
  stdout: status === "completed" ? "Implemented the changes. Tests passed." : "Blocked. Please provide access.",
});

test("natural final answers require clear completion before continuing the queue", () => {
  for (const answer of ["已完成，测试通过。", "**Done**", "I've implemented the feature.", "Task completed."]) {
    assert.equal(taskOutcome(answer).status, "completed");
  }
  for (const answer of ["已实现部分功能，但需要你确认。", "Not completed", "Done with step one. Blocked on approval.",
    "I will implement this.", "Can you confirm?", "Here is a plan."]) {
    assert.equal(taskOutcome(answer).status, "blocked");
  }
  assert.equal(taskOutcome("Tests failed.").status, "failed");
  assert.throws(() => taskOutcome("  "), /no task result/);
});

function setup(t: TestContext, execute: (prompt: string, signal: AbortSignal, observe: import("../src/server/codex-task-session").ObserveExecution) => Promise<{ stdout: string }>) {
  const db = new DatabaseSync(":memory:");
  const snapshot = emptySnapshot();
  const config = { enabled: true, workspaceId: ws.id, dailyTime: "10:00", timeZone: "UTC" };
  snapshot.workThreads.push({
    ...dates,
    id: "t",
    name: "Thread",
    status: "active",
    pinned: false,
    document: "Do unrelated work",
    todos: [
      { ...dates, id: "todo", title: "Also unrelated" },
      { ...dates, id: "done", title: "Old", completedAt: "done" },
    ],
    autonomousExecution: config,
  });
  snapshot.workspaces.push(ws);
  const data = businessData(snapshot);
  const open = () =>
    new AutonomousService(
      db,
      () => ({ data, serverDeviceId: ws.deviceId }),
      () => new Date("2026-12-29T12:00:00Z"),
      (_, _route, prompt, signal, observe) => execute(prompt, signal, observe),
    );
  const service = open();
  t.after(() => {
    service.close();
    db.close();
  });
  const board = () => service.tasks({ action: "list", workThreadId: "t" });
  const change = (action: string, values: object = {}) =>
    service.tasks({ action, workThreadId: "t", revision: board().revision, ...values });
  const add = (title: string) => {
    const id = change("create", { text: text(title) }).tasks.at(-1)!.id;
    change("enqueue", { id });
    return id;
  };
  return { board, change, add, service, data, open };
}

test("only explicit enqueues authorize work and empty schedule checks consume the day", async (t) => {
  const prompts: string[] = [];
  const { board, change, service } = setup(t, async (prompt) => {
    prompts.push(prompt);
    return output();
  });
  service.tick();
  assert.equal(service.run("t"), undefined);
  const id = change("create", { text: text("Only this") }).tasks[0]!.id;
  assert.equal(service.run("t"), undefined);
  assert.throws(() => change("enqueue", { id, revision: 0 }), /changed/);
  assert.throws(() => change("edit", { id, text: { ...text("X"), status: "running" } }));
  change("enqueue", { id });
  service.tick();
  assert.equal(prompts.length, 0);
  assert.equal(board().runs.length, 0);
  service.run("t");
  await settle();
  assert.deepEqual(prompts, ["# Only this\n\nscope"]);
  assert.equal(board().tasks[0]?.status, "completed");
  change("reopen", { id });
  assert.equal(board().runs[0]?.task?.title, "Only this");
  assert.equal(board().tasks[0]?.status, "draft");
});

test("snapshot, duplicate requests, concurrent edits, blocked stop and next trigger", async (t) => {
  const first = gate();
  const prompts: string[] = [];
  const { add, service, board, data, change } = setup(t, async (prompt) => {
    prompts.push(prompt);
    await first.waiting;
    return output(prompts.length === 2 ? "blocked" : "completed");
  });
  const a = add("A");
  const b = add("B");
  const c = add("C");
  const batch = service.run("t")!;
  assert.equal(service.run("t")?.id, batch.id);
  assert.throws(() => change("withdraw", { id: a }));
  assert.throws(() => change("edit", { id: a, text: text("X") }));
  data.workThreads[0]!.document = "New reference";
  data.workThreads[0]!.documentRevision = 1;
  add("D");
  assert.equal(prompts.length, 1);
  first.release();
  await settle();
  assert.deepEqual(
    board().tasks.map((t) => t.status),
    ["completed", "blocked", "queued", "queued"],
  );
  assert.deepEqual(
    board().runs.map((r) => r.documentRevision),
    [1, 0],
  );
  assert.equal(board().runs[0]?.batchId, batch.batchId);
  assert.equal(prompts[1], "# B\n\nscope");
  assert.equal(service.run("t")?.taskId, c);
  await settle();
  assert.deepEqual(
    board().runs.map((r) => r.task?.title),
    ["D", "C", "B", "A"],
  );
  change("retry", { id: b });
  assert.equal(service.run("t")?.taskId, b);
  await settle();
  assert.equal(board().runs.filter((r) => r.taskId === b).length, 2);
});

test("reordering, withdrawal and enqueue during execution cannot expand a batch", async (t) => {
  const wait = gate();
  const { add, board, change, service } = setup(t, async () => {
    await wait.waiting;
    return output();
  });
  const a = add("A"),
    b = add("B");
  change("move", { id: b, to: a });
  assert.equal(service.run("t")?.taskId, b);
  change("withdraw", { id: a });
  change("enqueue", { id: a });
  add("C");
  wait.release();
  await settle();
  assert.equal(board().runs.length, 1);
  assert.deepEqual(
    board().tasks.map((t) => t.status),
    ["completed", "queued", "queued"],
  );
});

test("an ambiguous final answer stops a batch and remains available for inspection", async t => {
  const { add, board, service } = setup(t, async () => ({stdout: "Here is a plan."}));
  add("A");
  add("B");
  service.run("t");
  await settle();
  assert.deepEqual(board().tasks.map(task => task.status), ["blocked", "queued"]);
  assert.equal(board().runs[0]?.summary, "Here is a plan.");
});

test("empty reports and cancellation override process success", async (t) => {
  const wait = gate();
  let calls = 0;
  const { add, service, board } = setup(t, async () => {
    if (!calls++) return { stdout: " " };
    await wait.waiting;
    return output();
  });
  add("A");
  add("B");
  add("C");
  service.run("t");
  await settle();
  assert.equal(board().tasks[0]?.status, "failed");
  service.run("t");
  const cancelled = service.cancel("t");
  wait.release();
  await cancelled;
  assert.deepEqual(
    board().tasks.map((t) => t.status),
    ["failed", "cancelled", "queued"],
  );
});

test("restart fails interrupted tasks and a late success cannot override retry", async (t) => {
  const wait = gate();
  let count = 0;
  const { add, service, board, open } = setup(t, async () => {
    if (++count === 1) {
      await wait.waiting;
      return output();
    }
    return output("blocked");
  });
  const id = add("A");
  service.run("t");
  const next = open();
  assert.equal(board().tasks[0]?.status, "failed");
  next.tasks({ action: "retry", workThreadId: "t", revision: board().revision, id });
  next.run("t");
  await settle();
  wait.release();
  await settle();
  assert.deepEqual(
    board().runs.map((r) => r.status),
    ["blocked", "failed"],
  );
  assert.equal(board().tasks[0]?.status, "blocked");
  next.close();
});

test("local drafts, server writes, business revision isolation and mode return", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-tasks-"));
  const { store } = await fixture(root);
  const server = new ServerService(root, () => ({ check: async () => "fixture", reply: async () => "" }));
  const mode = new ServerMode(root, store, async (_, envelope) => server.request(envelope));
  t.after(() => {
    mode.close();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  await mode.initialize();
  const before = fingerprint(businessData(store.snapshot()));
  const draft = await mode.tasks({ workThreadId: "t", action: "create", revision: 0, text: text("Local") });
  assert.equal(fingerprint(businessData(store.snapshot())), before);
  await mode.command({ action: "upload", host: "test" });
  await mode.command({ action: "activate" });
  const id = draft.board.tasks[0]!.id;
  await mode.tasks({ workThreadId: "t", action: "enqueue", id, revision: 1 });
  await store.update((d) => {
    d.workThreads[0]!.document = "Update";
    d.workThreads[0]!.documentRevision = 1;
  });
  await mode.command({ action: "local" });
  assert.equal((await mode.tasks({ workThreadId: "t", action: "list" })).board.tasks[0]!.status, "queued");
  assert.equal(store.snapshot().workThreads[0]!.document, "Update");
});

test("return drains a running task, preserves the queue and drops tasks on thread deletion", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-tasks-"));
  const { store, service } = await fixture(root);
  let stopped = false;
  const server = new ServerService(
    root,
    () => ({ check: async () => "fixture", reply: async () => "" }),
    () => new Date("2026-12-29T10:00:00Z"),
    async (_device, _route, _prompt, signal) => {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      stopped = true;
      return { ...output(), exitCode: 0, stderr: "" };
    },
  );
  const mode = new ServerMode(root, store, async (_, envelope) => {
    if (envelope.operation.action === "run-queue") envelope.operation.serverDeviceId = ws.deviceId;
    return server.request(envelope);
  });
  t.after(() => {
    mode.close();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  await mode.initialize();
  await store.update((d) => {
    d.workspaces.push(ws);
    d.workThreads[0]!.autonomousExecution = { enabled: true, workspaceId: "ws", dailyTime: "23:00", timeZone: "UTC" };
  });
  for (const [index, title] of ["A", "B"].entries()) {
    const draft = await mode.tasks({ workThreadId: "t", action: "create", revision: index * 2, text: text(title) });
    await mode.tasks({
      workThreadId: "t",
      action: "enqueue",
      revision: draft.board.revision,
      id: draft.board.tasks.at(-1)!.id,
    });
  }
  await mode.command({ action: "upload", host: "test" });
  await mode.command({ action: "activate" });
  await mode.command({ action: "run-thread", workThreadId: "t" });
  await mode.command({ action: "local" });
  assert.ok(stopped);
  const board = (await mode.tasks({ action: "list", workThreadId: "t" })).board;
  assert.deepEqual(
    board.tasks.map((t) => t.status),
    ["cancelled", "queued"],
  );
  assert.equal(board.runs[0]?.status, "cancelled");
  await store.update((d) => {
    d.workspaces = [];
  });
  await service.deleteWorkThread("t");
  assert.equal(store.snapshot().taskBoards?.length, 0);
});

test("a live task publishes its own session before completion, ignores stale events and keeps history", async t => {
  const wait = gate();
  const callbacks: import("../src/server/codex-task-session").ObserveExecution[] = [];
  const {service,board,add,open} = setup(t, async (_prompt, _signal, observe) => {
    callbacks.push(observe);
    observe("session-" + callbacks.length);
    await wait.waiting;
    return output();
  });
  add("A"); add("B");
  service.run("t");
  const run = board().runs[0]!;
  assert.equal(run.status,"running");
  assert.equal(run.codexSessionId,"session-1");
  assert.equal(run.projectId,ws.projectId);
  callbacks[0]!("session-1","Editing files");
  assert.deepEqual(service.activity("t"),{runId:run.id,messages:["Editing files"]});
  callbacks[0]!("wrong-session","ignore");
  assert.equal(board().runs[0]?.codexSessionId,"session-1");
  wait.release();
  await settle();
  callbacks[0]!("session-1","late");
  assert.equal(service.activity("t"),undefined);
  const next = open();
  assert.deepEqual(next.list("t").map(r=>r.codexSessionId),["session-2","session-1"]);
  next.close();
});

test("retry keeps the original session and ignores its events during the next attempt", async t => {
  const wait = gate();
  let previous: import("../src/server/codex-task-session").ObserveExecution | undefined;
  const {service, board, add, change} = setup(t, async (_prompt, _signal, observe) => {
    if (!previous) {
      previous = observe;
      observe("original");
      return output("blocked");
    }
    previous("original", "late update");
    observe("retry");
    await wait.waiting;
    return output();
  });
  const id = add("Retry me");
  service.run("t");
  await settle();
  change("retry", {id});
  service.run("t");
  assert.deepEqual(board().runs.map(run => run.codexSessionId), ["retry", "original"]);
  assert.deepEqual(service.activity("t")?.messages, []);
  wait.release();
  await settle();
  assert.equal(board().tasks[0]?.status, "completed");
});

test("manual resolution preserves attempts and never authorizes a new execution", async t => {
  const { add, change, board, service } = setup(t, async () => output("blocked"));
  for (const outcome of ["completed", "cancelled"]) {
    const id = add("Needs input");
    assert.throws(() => change("resolve", { id, outcome }));
    service.run("t");
    assert.throws(() => change("resolve", { id, outcome }));
    await settle();
    const before = board();
    assert.throws(() => change("resolve", { id, outcome, revision: before.revision - 1 }));
    const resolved = change("resolve", { id, outcome });
    assert.deepEqual(resolved.runs, before.runs);
    assert.equal(resolved.tasks.at(-1)?.status, outcome);
    assert.ok(resolved.tasks.at(-1)?.resolvedByUserAt);
    assert.throws(() => change("resolve", { id, outcome }));
    assert.equal(service.run("t"), undefined);
    assert.equal(change("reopen", { id }).tasks.at(-1)?.resolvedByUserAt, undefined);
  }
});
