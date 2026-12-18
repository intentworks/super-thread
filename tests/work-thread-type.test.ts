import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";
import { createWorkThreadSchema } from "../src/shared/contract";
import { CURRENT_SCHEMA_VERSION, emptySnapshot, type Todo, type WorkThread } from "../src/shared/domain";
import { todoEntries, todoThreadOptions } from "../src/shared/todos";

test("legacy Work and Life records share one thread and TODO list after migration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-types-legacy-"));
  const path = join(directory, "state.json");
  const now = "2026-12-14T09:00:00Z";
  const todo: Todo = { id: "linked", title: "Follow up", date: "2026-12-14", createdAt: now, updatedAt: now };
  const work: WorkThread = { id: "work", name: "Project", status: "active", activeSince: now, pinned: false, document: "Project doc", todos: [], createdAt: now, updatedAt: now };
  const life: WorkThread = { ...work, id: "life", name: "Family", document: "Family doc", todos: [todo] };
  const personal = { ...todo, id: "personal", completedAt: now };
  const misc = { ...todo, id: "misc" };
  await writeFile(path, JSON.stringify({
    ...emptySnapshot(),
    schemaVersion: 20,
    workThreads: [{ ...work, type: "work" }, { ...life, type: "life" }],
    standaloneTodos: [{ ...misc, type: "work" }, { ...personal, type: "life" }]
  }));

  const store = new JsonStore(path);
  const snapshot = await store.load();
  assert.deepEqual(snapshot.workThreads, [work, life].map((thread) => ({ ...thread, sidebarOrder: undefined })));
  assert.deepEqual(snapshot.standaloneTodos, [misc, personal]);
  assert.deepEqual(todoThreadOptions(snapshot.workThreads).map(({ id }) => id), ["work", "life"]);
  assert.deepEqual(todoEntries(snapshot.workThreads, snapshot.standaloneTodos).map(({ todo }) => todo.id), ["linked", "misc", "personal"]);

  const onDisk = JSON.parse(await readFile(path, "utf8"));
  assert.equal(onDisk.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.deepEqual(onDisk.workThreads, [work, life]);
  assert.deepEqual(onDisk.standaloneTodos, [misc, personal]);

  await new WorkspaceService(store).reorderWorkThreads({ id: life.id, targetId: work.id, placement: "before" });
  const reordered = (await new JsonStore(path).load()).workThreads;
  assert.equal(reordered.find(({ id }) => id === life.id)?.sidebarOrder, 0);
  assert.equal(reordered.find(({ id }) => id === work.id)?.sidebarOrder, 1);
});

test("new threads use a definition without the legacy type field", () => {
  assert.equal(createWorkThreadSchema.safeParse({ name: "Family" }).success, true);
  assert.equal(createWorkThreadSchema.safeParse({ name: "Family", type: "life" }).success, false);
});
