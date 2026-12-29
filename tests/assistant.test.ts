import { test } from "node:test";
import assert from "node:assert/strict";
import { renameSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Assistant } from "../src/main/application/assistant";
import type { FeedbackCommand, TipResponse } from "../src/shared/assistant";
import type { AppSnapshot, WorkThread } from "../src/shared/domain";
import type { AgentProvider } from "../src/main/runtime/personal-codex";

const settings = {
  action: "settings",
  enabled: true,
  text: "",
  language: "en",
};
const request = (operation: string) => ({
  action: "thread",
  id: "t",
  operation,
});
function setup() {
  const home = mkdtempSync(join(tmpdir(), "assistant-"));
  const now = new Date(2026, 11, 12);
  const date = new Date(2026, 11, 11).toISOString();
  const thread: WorkThread = {
    name: "Latency",
    id: "t",
    status: "active",
    pinned: false,
    createdAt: date,
    updatedAt: date,
    document: "Measure queue",
    documentUpdatedAt: date,
    projectIds: ["p"],
  };
  const snapshot = {
    workThreads: [thread],
    workspaces: [],
    projects: [{ id: "p" }],
  } as unknown as AppSnapshot;
  const records: string[] = [];
  const evidence = [0];
  const output: {
    goal?: unknown;
    suggestions: unknown[];
    retire: string[];
    empty?: boolean;
  } = { suggestions: [], retire: [] };
  const calls = { tips: 0, memory: 0 };
  let hold = Promise.resolve();
  const provider: AgentProvider = {
    check: async () => "test",
    reply: async (_, prompt, _signal, _on, _phase, session) => {
      assert.equal(session.persistent, undefined);
      assert.ok(session.selectionOnly && session.analysisOnly);
      records.push(session.context.records!.value);
      if (prompt.startsWith("Extract")) {
        calls.memory++;
        await hold;
        return JSON.stringify({
          facts: output.empty
            ? []
            : [
                {
                  key: "queue",
                  scope: "project",
                  evidence,
                  goal: output.goal,
                  project: "p",
                  text: "Check queue",
                },
              ],
          retire: output.retire,
        });
      }
      calls.tips++;
      await hold;
      return JSON.stringify({
        progress: "Working",
        suggestions: output.suggestions,
        related: [],
      });
    },
  };
  const open = () =>
    new Assistant(
      home,
      () => snapshot,
      () => provider,
      () => new Date(now),
    );
  return {
    open,
    output,
    home,
    snapshot,
    records,
    evidence,
    now,
    thread,
    calls,
    block: () => {
      let release!: () => void;
      hold = new Promise((r) => (release = r));
      return release;
    },
  };
}
test("ST-17 seven quiet days, one reminder, join clicks, reuse after restart and invalidate on change", async () => {
  const { open, thread, calls, now, block, records } = setup();
  const opening = { ...request("sync"), opening: true };
  let app = open();
  await app.request(settings);
  await app.collect();
  for (let i = 0; i < 7; i++) {
    now.setDate(now.getDate() + 1);
    app.tick();
    await app.collect();
  }
  assert.equal((await app.request(request("inspect"))).show, true);
  await app.request(request("shown"));
  for (let i = 0; i < 5; i++)
    assert.equal((await app.request(request("inspect"))).show, false);
  assert.deepEqual(calls, { tips: 0, memory: 1 });
  for (let n = 0; n < 3; n++)
    assert.equal((await app.request(opening)).brief, undefined);
  assert.equal(calls.tips, 0);
  const release = block();
  const pending = app.request(request("view"));
  const returning = app.request(opening);
  const repeated = app.request(request("view"));
  release();
  const [generated, joined] = await Promise.all([pending, returning, repeated]);
  assert.deepEqual(joined.brief, generated.brief);
  assert.deepEqual(joined.generation, generated.generation);
  assert.equal(generated.generation?.records, records.at(-1));
  assert.match(generated.generation!.prompt, /^Summarize dated progress/);
  assert.equal(JSON.parse(generated.generation!.reply!).progress, "Working");
  assert.equal(generated.generation!.published, 0);
  app.close();
  app = open();
  now.setDate(now.getDate() + 1);
  assert.equal((await app.request(request("inspect"))).unread, false);
  assert.equal((await app.request(opening)).brief?.progress, "Working");
  assert.deepEqual((await app.request(opening)).generation, generated.generation);
  assert.equal(calls.tips, 1);
  thread.document += " changed";
  assert.equal((await app.request(opening)).brief, undefined);
  assert.equal((await app.request(opening)).generation, undefined);
  assert.equal(calls.tips, 1);
  await app.request(request("view"));
  assert.equal(calls.tips, 2);
  app.close();
});
test("ST-15/16 user edits, forgotten records, scope and disable survive late replies", async () => {
  const { open, thread, block } = setup();
  const app = open();
  await app.request(settings);
  await app.collect();
  const id = app.lookup("t", "p", { query: "queue", limit: 1 })[0]!.id;
  assert.deepEqual(app.lookup("t", "q", { id }), []);
  thread.document += " new";
  const release = block(),
    pending = app.collect();
  await app.request({
    action: "change",
    operation: "edit",
    id,
    text: "Corrected",
  });
  release();
  await pending;
  assert.equal(app.lookup("t", "p", { id })[0]?.text, "Corrected");
  await app.request({ action: "change", operation: "forget", id });
  thread.document += " again";
  await app.collect();
  assert.deepEqual(app.lookup("t", "p", { query: "queue", limit: 1 }), []);
  const finish = block(),
    view = app.request(request("view"));
  await app.request({ ...settings, enabled: false });
  finish();
  await assert.rejects(view);
  app.close();
});
test("ST-17 context race rejects stale tips, legacy history requires no provider", async () => {
  const { open, thread, home, block, calls } = setup();
  mkdirSync(join(home, "conversations"));
  writeFileSync(
    join(home, "conversations/current.json"),
    JSON.stringify([{ question: "Old", answer: "Saved" }]),
  );
  const app = open();
  assert.equal(
    (await app.request({ action: "history" })).history?.[0]?.title,
    "Old",
  );
  await assert.rejects(app.request({ action: "send", text: "no" }));
  assert.deepEqual(calls, { tips: 0, memory: 0 });
  await app.request(settings);
  await app.collect();
  const release = block(),
    view = app.request(request("view"));
  thread.document += " new";
  release();
  await assert.rejects(view, /Context changed/);
  await app.request(request("view"));
  assert.equal(calls.tips, 2);
  app.close();
});

test("ST-15/16 invalid extraction retries, completed and deleted Todos stop supporting a memory before refresh", async () => {
  const { open, thread, records, evidence, calls } = setup();
  thread.document = "";
  const q = {
    id: "q",
    title: "check queue",
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  };
  thread.todos = [q];
  evidence[0] = 20;
  const app = open();
  await app.request(settings);
  await app.collect();
  assert.ok((await app.request({ action: "status" })).error);
  evidence[0] = 0;
  await app.collect();
  assert.equal(calls.memory, 2);
  const m = (await app.request({ action: "status" })).items![0]!;
  assert.equal(m.evidence?.[0]?.key, "todo:q");
  assert.equal(app.lookup("t", "p", { id: m.id }).length, 1);
  thread.todos = [{ ...q, completedAt: thread.updatedAt }];
  await app.request(request("view"));
  const input = JSON.parse(records.at(-1)!);
  assert.equal(input.todos[0].completedAt, thread.updatedAt);
  assert.deepEqual(input.memories, []);
  assert.deepEqual(app.lookup("t", "p", { id: m.id }), []);
  thread.todos = [];
  await app.collect();
  assert.equal(calls.memory, 2);
  app.close();
  const next = open();
  assert.equal(
    (await next.request({ action: "status" })).items![0]?.inactive,
    true,
  );
  await next.collect();
  assert.equal(calls.memory, 2);
  next.close();
});

test("ST-17 concurrent views bind to predecessor outcome without reading predecessor notes", async () => {
  const { open, snapshot, thread, block, calls, records } = setup();
  const a: WorkThread = {
    ...thread,
    id: "before",
    name: "Setup",
    document: "private note",
    projectIds: [],
  };
  snapshot.workThreads.push(a);
  thread.status = "pending";
  thread.plan = { predecessorId: a.id, mode: "manual" };
  const app = open();
  await app.request(settings);
  await app.collect();
  const release = block();
  const old = app.request(request("view"));
  assert.equal(JSON.parse(records.at(-1)!).thread.dependency, "waiting");
  a.status = "finished";
  a.completion = {
    outcome: "completed",
    note: "private result",
    finishedAt: a.updatedAt,
  };
  const refresh = app.request(request("view"));
  assert.equal(calls.tips, 2);
  assert.equal(JSON.parse(records.at(-1)!).thread.dependency, "ready");
  assert.doesNotMatch(records.at(-1)!, /private/);
  release();
  await assert.rejects(old, /Context changed/);
  await refresh;
  await app.request(request("view"));
  assert.equal(calls.tips, 2);
  a.completion.outcome = "cancelled";
  await app.request(request("view"));
  assert.equal(JSON.parse(records.at(-1)!).thread.dependency, "cancelled");
  app.close();
});

test("ST-15 legacy automatic entries stay out of reads until re-extracted, manual notes survive", async () => {
  const { open, home, thread } = setup();
  const auto = {
    source: thread.id,
    key: "old",
    text: "outdated",
    id: "old",
    scope: "thread",
    updated: thread.updatedAt,
    inactive: false,
  };
  writeFileSync(
    join(home, "memory-v1.json"),
    JSON.stringify({
      version: 1,
      enabled: true,
      forgotten: [],
      threads: {},
      items: [auto, { ...auto, id: "edited", manual: true }],
    }),
  );
  const app = open();
  assert.deepEqual(app.lookup("t", "p", { id: "old" }), []);
  await app.collect();
  assert.equal(app.lookup("t", "p", { id: "edited" }).length, 1);
  const m = (await app.request({ action: "status" })).items!.find(
    (m) => m.key === "queue",
  )!;
  thread.document = "Unrelated\n\n" + thread.document;
  assert.equal(app.lookup("t", "p", { id: m.id }).length, 1);
  app.close();
});

const step = {
  target: 0,
  kind: "step",
  action: "Replay low traffic",
  why: "Queue data is ready",
};
test("ST-18 bind goal to stable Todos, wait for evidence, disallow duplicates and retire on withdrawal", async () => {
  const { open, output, thread, records } = setup();
  thread.document = "After timings, replay low traffic";
  const at = thread.updatedAt;
  const prerequisite = {
    id: "p",
    title: "Collect timings",
    createdAt: at,
    updatedAt: at,
  };
  const target = { ...prerequisite, id: "q", title: "Replay" };
  thread.todos = [prerequisite, target];
  output.goal = {
    kind: "intention",
    trigger: "afterTodo",
    afterTodo: 0,
    target: 1,
  };
  output.suggestions = [step, step, { ...step, target: 99 }];
  let app = open();
  await app.request(settings);
  await app.collect();
  const m = (await app.request({ action: "status" })).items![0]!;
  assert.equal(m.scope, "thread");
  assert.equal(m.goal?.target?.id, "q");
  const view = async () => (await app.request(request("view"))).brief!;
  await view();
  assert.deepEqual(
    JSON.parse(records.at(-1)!).candidates.map(
      (x: { source: string }) => x.source,
    ),
    ["Collect timings"],
  );
  thread.todos = [target, { ...prerequisite, completedAt: at }];
  const ready = await view();
  assert.deepEqual(ready.suggestions, [
    {
      tipId: ready.suggestions[0]!.tipId,
      revision: 0,
      todoId: "q",
      kind: "step",
      action: step.action,
      why: step.why,
      source: m.text,
    },
  ]);
  assert.equal(ready.related[0]?.id, m.id);
  thread.todos[0] = { ...target, completedAt: at };
  assert.deepEqual((await view()).suggestions, []);
  app.close();
  app = open();
  thread.todos[0] = target;
  assert.equal((await view()).suggestions.length, 1);
  output.empty = true;
  output.retire = [m.id];
  thread.document += "\n\nCancel this experiment";
  await app.collect();
  assert.deepEqual(app.lookup("t", "p", { id: m.id }), []);
  assert.deepEqual((await view()).related, []);
  app.close();
});

test("ST-18 uncertain condition only permits clarification, no actions on finished or waiting threads", async () => {
  const { open, output, thread } = setup();
  thread.document = "When the API stabilizes, replay";
  output.goal = {
    kind: "question",
    trigger: "verify",
    condition: "Is the API stable?",
  };
  output.suggestions = [
    step,
    { ...step, kind: "clarify", action: "Is the API stable?" },
    "ungrounded",
  ];
  const app = open();
  await app.request(settings);
  await app.collect();
  const suggestions = async () =>
    (await app.request(request("view"))).brief!.suggestions;
  assert.deepEqual(
    (await suggestions()).map((s) => s.kind),
    ["clarify"],
  );
  thread.status = "pending";
  thread.plan = { predecessorId: "missing", mode: "manual" };
  assert.deepEqual(await suggestions(), []);
  thread.status = "finished";
  delete thread.plan;
  assert.deepEqual(await suggestions(), []);
  app.close();
});

function feedback(
  card: { tipId: string; revision: number },
  command: FeedbackCommand,
  requestId = "test",
) {
  return {
    action: "feedback",
    id: "t",
    tipId: card.tipId,
    revision: card.revision,
    command,
    requestId,
  };
}
function choose(
  card: { tipId: string; revision: number },
  response: TipResponse,
  todoId?: string,
) {
  return feedback(card, { type: "choose", response, todoId });
}
function twoTips() {
  const fixture = setup();
  const { thread, output } = fixture;
  thread.todos = ["Queue", "Contract"].map((title, i) => ({
    title,
    id: String(i),
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  }));
  output.suggestions = [step, { ...step, target: 1, action: "Publish API" }];
  return fixture;
}
test("ST-19 one local answer per target, revision conflict, undo, outcome and explicit clearing", async () => {
  const { open, calls, thread, snapshot } = twoTips();
  let app = open();
  await app.request(settings);
  await app.collect();
  const first = (await app.request(request("view"))).brief!.suggestions;
  const tip = first[0]!;
  const before = structuredClone(thread);
  snapshot.workThreads.push({ ...thread, id: "other" });
  await assert.rejects(
    app.request({ ...choose(tip, "done"), id: "other" }),
    /unavailable/,
  );
  await assert.rejects(
    app.request(choose(tip, "afterTodo", "0")),
    /another open/,
  );
  await assert.rejects(
    app.request(choose(tip, "afterTodo", "missing")),
    /another open/,
  );
  await assert.rejects(
    app.request(feedback(tip, { type: "reason", reason: "next" })),
    /Invalid/,
  );
  await app.request({
    action: "visible",
    kind: "card",
    id: "t",
    tipId: tip.tipId,
  });
  const accepted = choose(tip, "accepted");
  const view = await app.request(accepted);
  assert.deepEqual(view.brief!.suggestions, [first[1]]);
  assert.equal(view.feedback![0]?.response, "accepted");
  assert.deepEqual(thread, before);
  app.close();
  app = open();
  const replay = await app.request(accepted);
  assert.deepEqual(replay.feedback, view.feedback);
  await assert.rejects(app.request(choose(tip, "done")), /Feedback changed/);
  const undo = await app.request(
    feedback(view.feedback![0]!, { type: "undo" }),
  );
  assert.deepEqual(undo.feedback, []);
  assert.equal(undo.brief?.suggestions.length, 2);
  const result = await app.request(
    choose(undo.brief!.suggestions[0]!, "progress"),
  );
  const reason = await app.request(
    feedback(result.feedback![0]!, { type: "reason", reason: "ruledOut" }),
  );
  assert.equal(reason.feedback![0]?.reason, "ruledOut");
  const revised = await app.request(choose(reason.feedback![0]!, "unhelpful"));
  const restored = await app.request(
    feedback(revised.feedback![0]!, { type: "undo" }),
  );
  assert.deepEqual(
    restored.feedback!.map((f) => f.reason),
    ["ruledOut"],
  );
  assert.equal(calls.tips, 1);
  assert.equal(
    (await app.request(request("view"))).brief!.suggestions.length,
    1,
  );
  assert.equal(calls.tips, 1);
  await app.request({ ...settings, enabled: false });
  await assert.rejects(app.request(choose(first[1]!, "done")), /disabled/);
  await app.request({ action: "clearFeedback" });
  await app.request(settings);
  assert.deepEqual((await app.request(request("sync"))).feedback, []);
  app.close();
});

test("ST-19 only an actual question impression consumes follow-up, completed Todo is not a vote", async () => {
  const { open, thread, now, calls } = twoTips();
  const app = open();
  await app.request(settings);
  await app.collect();
  const cards = (await app.request(request("view"))).brief!.suggestions;
  for (const card of cards) await app.request(choose(card, "accepted"));
  const view = () => app.request(request("view"));
  assert.equal((await view()).followUp, undefined);
  thread.todos![1]!.completedAt = now.toISOString();
  now.setDate(now.getDate() + 1);
  assert.equal((await app.request(request("inspect"))).followUp, undefined);
  assert.equal((await app.request(request("sync"))).followUp, undefined);
  assert.equal((await view()).followUp, cards[1]!.tipId);
  const again = await view();
  assert.equal(again.followUp, cards[1]!.tipId);
  assert.ok(again.feedback!.every((f) => f.response === "accepted"));
  const shown = {
    action: "visible",
    id: "t",
    kind: "question",
    tipId: again.followUp,
  };
  await app.request(shown);
  await app.request(shown);
  const next = await view();
  assert.equal(next.followUp, cards[0]!.tipId);
  await app.request({ ...shown, tipId: next.followUp });
  assert.equal((await view()).followUp, undefined);
  assert.equal(calls.tips, 2);
  const last = await app.request(
    choose(again.feedback!.find((x) => x.tipId === again.followUp)!, "untried"),
  );
  assert.equal(
    last.feedback!.filter((x) => x.response === "untried").length,
    1,
  );
  now.setDate(now.getDate() + 91);
  assert.deepEqual((await app.request(request("sync"))).feedback, []);
  app.close();
});

test("ST-18/19 delay by local date or Todo, do not bypass waiting, done expires only on observed reopen", async () => {
  const { open, thread, now } = twoTips();
  const app = open();
  await app.request(settings);
  await app.collect();
  const view = async () =>
    (await app.request(request("view"))).brief!.suggestions;
  const original = await view();
  await app.request(choose(original[0]!, "afterTodo", "1"));
  await app.request(choose(original[1]!, "tomorrow"));
  assert.deepEqual(await view(), []);
  thread.document = "Unrelated edit";
  assert.deepEqual(await view(), []);
  thread.status = "pending";
  thread.plan = { predecessorId: "before", mode: "manual" };
  now.setDate(now.getDate() + 1);
  assert.deepEqual(await view(), []);
  delete thread.plan;
  thread.status = "active";
  assert.deepEqual(
    (await view()).map((s) => s.todoId),
    ["1"],
  );
  thread.todos![1]!.completedAt = now.toISOString();
  const resumed = await view();
  assert.deepEqual(
    resumed.map((s) => s.todoId),
    ["0"],
  );
  await app.request(choose(resumed[0]!, "done"));
  assert.equal(thread.todos![0]!.completedAt, undefined);
  thread.document += " again";
  assert.deepEqual(await view(), []);
  thread.todos![0]!.completedAt = now.toISOString();
  await app.request(request("inspect"));
  delete thread.todos![0]!.completedAt;
  assert.equal((await view()).length, 1);
  app.close();
});

test("ST-17/19 suppression survives paraphrases, stale replies, and rejects obsolete cards", async () => {
  const { open, thread, block, output, records } = twoTips();
  const app = open();
  await app.request(settings);
  await app.collect();
  const original = (await app.request(request("view"))).brief!.suggestions;
  const hidden = await app.request(choose(original[0]!, "irrelevant"));
  output.suggestions = [{ ...step, action: "Different wording" }];
  thread.document += " other";
  const release = block();
  const pending = app.request(request("view"));
  assert.deepEqual(
    JSON.parse(records.at(-1)!).candidates.map(
      (c: { source: string }) => c.source,
    ),
    ["Contract"],
  );
  await assert.rejects(
    app.request(choose(original[1]!, "incorrect")),
    /Suggestion changed/,
  );
  await app.request(feedback(hidden.feedback![0]!, { type: "undo" }));
  release();
  await assert.rejects(pending, /Context changed/);
  const fresh = await app.request(request("view"));
  assert.equal(fresh.brief!.suggestions[0]?.source, "Queue");
  await app.request(choose(fresh.brief!.suggestions[0]!, "redundant"));
  thread.name = "New name";
  assert.equal(
    (await app.request(request("view"))).brief!.suggestions[0]?.source,
    "Contract",
  );
  thread.todos![0]!.title = "Recheck queue";
  assert.equal(
    (await app.request(request("view"))).brief!.suggestions[0]?.source,
    "Recheck queue",
  );
  app.close();
});

test("ST-15/19 incorrect evidence can be corrected or forgotten without retaining feedback", async () => {
  const { open, output, thread } = twoTips();
  output.goal = { kind: "question", trigger: "now", target: 0 };
  const app = open();
  await app.request(settings);
  await app.collect();
  const view = await app.request(request("view"));
  const id = view.brief!.related[0]!.id;
  const before = structuredClone(thread);
  const issue = await app.request(
    choose(view.brief!.suggestions[0]!, "incorrect"),
  );
  assert.equal(issue.feedback![0]?.memoryId, id);
  assert.deepEqual(thread, before);
  await app.request({ action: "change", operation: "forget", id });
  assert.deepEqual((await app.request(request("sync"))).feedback, []);
  assert.equal((await app.request(request("view"))).brief!.related.length, 0);
  app.close();
});

test("ST-19 failed save is retryable, old ungraded cards remain usable, durable hides survive expiry", async () => {
  const { open, home, now, calls } = twoTips();
  const app = open();
  await app.request(settings);
  await app.collect();
  const [first, second] = (await app.request(request("view"))).brief!
    .suggestions;
  const input = choose(first!, "irrelevant");
  const temp = join(home, "memory-v1.json.tmp");
  mkdirSync(temp);
  await assert.rejects(app.request(input), /EISDIR/);
  renameSync(temp, join(home, "moved"));
  assert.deepEqual((await app.request(request("sync"))).feedback, []);
  await app.request(input);
  now.setDate(now.getDate() + 91);
  const next = await app.request(request("view"));
  assert.deepEqual(
    next.feedback!.map((t) => t.response),
    ["irrelevant"],
  );
  assert.deepEqual(next.brief!.suggestions, [second]);
  assert.equal(calls.tips, 1);
  await app.request(choose(second!, "accepted"));
  now.setDate(now.getDate() + 91);
  const refreshed = await app.request(request("view"));
  assert.deepEqual(
    refreshed.feedback!.map((t) => t.response),
    ["irrelevant"],
  );
  assert.deepEqual(
    refreshed.brief!.suggestions.map((t) => t.todoId),
    ["1"],
  );
  app.close();
});

test("ST-19 same target across goal and plain Todo and filtering before the option limit", async () => {
  const { open, output, thread, records } = twoTips();
  output.goal = { kind: "intention", trigger: "now", target: 0 };
  for (let i = 2; i < 14; i++)
    thread.todos!.push({
      ...thread.todos![0]!,
      id: String(i),
      title: "Target " + i,
    });
  const app = open();
  await app.request(settings);
  await app.collect();
  const card = (await app.request(request("view"))).brief!.suggestions[0]!;
  await app.request(choose(card, "irrelevant"));
  thread.document = "";
  await app.request(request("view"));
  const data = JSON.parse(records.at(-1)!);
  assert.equal(data.candidates.length, 12);
  assert.equal(data.candidates.at(-1).source, "Target 12");
  assert.equal(data.candidates[0].source, "Contract");
  assert.doesNotMatch(records.at(-1)!, /irrelevant|tipId|requestId/);
  app.close();
});

test("failed suggestion validation exposes sent records and reply, then retry replaces the attempt", async () => {
  const { open, thread, output, records } = setup();
  thread.document = "password=example-secret";
  const app = open();
  await app.request(settings);
  await app.collect();
  output.suggestions = [1, 2, 3, 4];
  await assert.rejects(app.request(request("view")));
  const failed = await app.request(request("sync"));
  assert.ok(failed.generation?.error);
  assert.equal(failed.generation.records, records.at(-1));
  assert.doesNotMatch(failed.generation.records, /example-secret/);
  assert.deepEqual(JSON.parse(failed.generation.reply!).suggestions, output.suggestions);
  output.suggestions = [];
  const next = await app.request(request("view"));
  assert.equal(next.generation?.published, 0);
  assert.equal(next.generation?.error, undefined);
  app.close();
});

test("extraction history joins triggers, records actual inputs and keeps committed outputs across restart and retry", async () => {
  const { open, block, calls, records, evidence, thread } = setup();
  const app = open();
  const runs = async () => (await app.request({ action: "extractions" })).extractions!;
  const release = block();
  await app.request(settings);
  const pending = app.collect();
  const [first] = await runs();
  assert.equal(first!.status, "running");
  assert.equal(first!.calls, 1);
  assert.equal((await runs()).length, 1);
  const reloaded = open();
  assert.equal((await reloaded.request({ action: "extractions" })).extractions![0]!.status, "interrupted");
  reloaded.close();
  release();
  await pending;
  const detail = async (id: string) => (await app.request({ action: "extractions", id })).extraction!;
  const saved = await detail(first!.id);
  assert.equal(saved.status, "completed");
  assert.equal(saved.batches[0]!.records, records[0]);
  assert.match(saved.batches[0]!.prompt, /Extract durable facts/);
  assert.equal(saved.changes[0]!.written[0]!.text, "Check queue");
  thread.document += " tomorrow";
  evidence[0] = 900;
  await app.collect();
  const failed = await detail((await runs())[0]!.id);
  assert.equal(failed.trigger, "manual");
  assert.equal(failed.status, "failed");
  assert.match(failed.error!, /Unknown memory source/);
  assert.equal(failed.calls, 1);
  assert.equal(failed.processed, 0);
  assert.deepEqual(failed.changes, []);
  evidence[0] = 0;
  await app.collect();
  assert.equal((await runs())[0]!.status, "completed");
  app.close();
  const next = open();
  assert.deepEqual((await next.request({ action: "extractions", id: first!.id })).extraction, saved);
  assert.equal(calls.memory, 3);
  next.close();
});
