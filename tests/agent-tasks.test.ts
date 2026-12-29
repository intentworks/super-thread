import assert from "node:assert/strict";
import test from "node:test";
import { emptySnapshot, type WorkThread } from "../src/shared/domain";
import { emptyBoard, type TaskBoard, type WorkThreadTask } from "../src/shared/tasks";
import { hasActiveTasks, taskColumns, taskSources } from "../src/renderer/src/features/workspace/agent-tasks";

function thread(id: string, status: WorkThread["status"] = "active"): WorkThread {
  return { id, name: id, status, pinned: false, createdAt: "now", updatedAt: "now" };
}

function board(id: string, ...statuses: WorkThreadTask["status"][]): TaskBoard {
  return {
    ...emptyBoard(id),
    revision: 2,
    tasks: statuses.map((status, index) => ({
      id: String(index), status, title: "Task", version: 1, description: "", acceptance: "", createdAt: "now", updatedAt: "now",
    })),
  };
}

test("Agent Tasks preserves per-thread queue order, distinct states and read-only history", () => {
  const snapshot = emptySnapshot();
  snapshot.workThreads = [thread("B", "finished"), thread("A"), thread("empty")];
  snapshot.taskBoards = [board("B", "cancelled", "completed"), board("gone", "draft"), board("empty"),
    board("A", "queued", "draft", "queued", "blocked", "running", "failed")];
  const sources = taskSources(snapshot);
  assert.deepEqual(sources.map(source => source.thread.id), ["A", "B"]);
  const columns = taskColumns(sources, [], "");
  assert.deepEqual(columns.map(column => column.status), ["running", "queued", "draft", "blocked", "failed", "completed", "cancelled"]);
  assert.deepEqual(columns.find(column => column.status === "queued")?.cards.map(card => card.task.id), ["0", "2"]);
  assert.deepEqual(taskColumns(sources, [], "B").map(column => column.cards.length), [0, 0, 0, 0, 0, 1, 1]);
  assert.equal(columns.at(-1)?.cards[0]?.thread.status, "finished");
});

test("Only a current view of the same thread can replace saved tasks or supply actions", () => {
  const sources = [{ thread: thread("A"), board: board("A", "queued") }];
  const next = board("A", "completed");
  next.revision++;
  assert.equal(hasActiveTasks(sources[0]!.board), true);
  assert.equal(hasActiveTasks(next), false);
  for (const stale of [{ ...next, revision: 1 }, { ...next, workThreadId: "B" }]) {
    const column = taskColumns(sources, [{ board: stale, server: true }], "").find(c => c.cards.length);
    assert.equal(column?.status, "queued");
    assert.equal(column?.cards[0]?.view, undefined);
  }
  const column = taskColumns(sources, [{ board: next, server: true, offline: true }], "").find(c => c.cards.length);
  assert.equal(column?.status, "completed");
  assert.equal(column?.cards[0]?.view?.offline, true);
  assert.equal(sources[0]?.board.tasks[0]?.status, "queued");
});

test("An empty board retains seven empty columns", () => {
  assert.deepEqual(taskColumns([], [], "").map(c => c.cards.length), [0, 0, 0, 0, 0, 0, 0]);
});
