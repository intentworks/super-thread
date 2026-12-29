import assert from "node:assert/strict";
import test from "node:test";
import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { isTodoSaving, pendingTodoOptions, todoCompletionOptions, todoCompletionView } from "../src/renderer/src/features/workspace/todo-completion";
import type { Todo } from "../src/shared/domain";

const todo: Todo = { id: "a", title: "First", createdAt: "2026-01-01", updatedAt: "2026-01-01" };

function view(client: QueryClient) {
  return todoCompletionView(client.getMutationCache().findAll(pendingTodoOptions.filters).map(pendingTodoOptions.select));
}

test("ST-09 pending TODOs survive stale snapshots and a failed write rolls back only its owner", async () => {
  const client = new QueryClient();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  const mutation = new MutationObserver(client, todoCompletionOptions(client, input =>
    input.workThreadId ? first.promise : second.promise));
  const target = { workThreadId: "thread", id: todo.id, completed: true };
  const saving = mutation.mutate(target);
  assert.equal(isTodoSaving(client, target), true);
  assert.equal(isTodoSaving(client, todo), false);
  assert.equal(view(client).countOpen([todo], "thread"), 0);
  assert.equal(view(client).countOpen([todo]), 1);
  const standalone = mutation.mutate({ id: todo.id, completed: true });
  const refreshed = { ...todo, title: "Edited during save" };
  client.setQueryData(["snapshot"], { standaloneTodos: [refreshed] });
  assert.ok(view(client).display(refreshed).completedAt);
  assert.equal(view(client).display(refreshed).title, refreshed.title);
  assert.equal(view(client).countOpen([refreshed]), 0);
  second.reject(new Error("offline"));
  await assert.rejects(standalone, /offline/);
  assert.equal(view(client).display(refreshed), refreshed);
  assert.equal(isTodoSaving(client, todo), false);
  assert.ok(view(client).display(todo, "thread").completedAt);
  assert.equal(view(client).countOpen([todo], "thread"), 0);
  first.resolve();
  await saving;
  assert.equal(isTodoSaving(client, target), false);
  client.clear();
});

test("ST-20 reopening stays visible through the post-save refresh and can be retried after failure", async () => {
  const client = new QueryClient();
  const saved = { ...todo, completedAt: "2026-01-02" };
  const refresh = Promise.withResolvers<Todo>();
  const query = new QueryObserver(client, {
    queryKey: ["snapshot"], initialData: saved, staleTime: Infinity, queryFn: () => refresh.promise
  });
  const unsubscribe = query.subscribe(() => {});
  const input = { id: todo.id, completed: false };
  const write = new MutationObserver(client, todoCompletionOptions(client, async () => { throw new Error("offline"); }));
  await assert.rejects(write.mutate(input), /offline/);
  assert.equal(view(client).display(saved), saved);
  const retry = new MutationObserver(client, todoCompletionOptions(client, async () => {}));
  const saving = retry.mutate(input);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(view(client).display(saved).completedAt, undefined);
  assert.equal(view(client).countOpen([saved]), 1);
  assert.equal(view(client).isPending(saved), true);
  refresh.resolve(todo);
  await saving;
  assert.equal(view(client).isPending(todo), false);
  assert.equal(query.getCurrentResult().data?.completedAt, undefined);
  unsubscribe();
  client.clear();
});
