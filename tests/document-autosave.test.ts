import assert from "node:assert/strict";
import test from "node:test";
import { DocumentAutosave } from "../src/renderer/src/features/workspace/document-autosave";

const initial = (content = "") => ({ content, revision: 0 });
const savedResult = (content: string, baseRevision: number) => ({ content, revision: baseRevision + 1, status: "saved" as const });

const recoveryStorage = () => {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } };
};

test("autosave coalesces rapid edits and preserves Markdown whitespace", async () => {
  const saved: string[] = [];
  const document = new DocumentAutosave("a", initial(), async (content, revision) => { saved.push(content); return savedResult(content, revision); }, undefined, 10);
  document.edit("first");
  document.edit("# 标题\n\n  - note  \n");
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(saved, ["# 标题\n\n  - note  \n"]);
  assert.equal(document.getSnapshot().status, "saved");
});

test("edits during an in-flight write are serialized and the latest content wins", async () => {
  const saved: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const document = new DocumentAutosave("a", initial(), async (content, revision) => {
    saved.push(content);
    if (content === "first") await gate;
    return savedResult(content, revision);
  });
  document.edit("first");
  const flush = document.flush();
  document.edit("latest");
  const secondFlush = document.flush();
  release();
  await Promise.all([flush, secondFlush]);
  assert.deepEqual(saved, ["first", "latest"]);
  assert.equal(document.getSnapshot().content, "latest");
  assert.equal(document.getSnapshot().status, "saved");
});

test("failed saves retain a recovery draft across reload and support retry", async () => {
  const storage = recoveryStorage();
  const document = new DocumentAutosave("a", initial("persisted"), async () => { throw new Error("Disk full"); }, storage);
  document.edit("unsaved");
  await document.flush();
  assert.equal(document.getSnapshot().status, "error");
  const saved: string[] = [];
  const recovered = new DocumentAutosave("a", initial("persisted"), async (content, revision) => { saved.push(content); return savedResult(content, revision); }, storage);
  assert.equal(recovered.getSnapshot().content, "unsaved");
  await recovered.flush();
  assert.deepEqual(saved, ["unsaved"]);
  assert.equal(storage.getItem("superthread-document-draft:a"), null);
});

test("switching threads flushes each document to its own destination", async () => {
  const saved = new Map<string, string>();
  const a = new DocumentAutosave("a", initial(), async (content, revision) => { saved.set("a", content); return savedResult(content, revision); });
  const b = new DocumentAutosave("b", initial(), async (content, revision) => { saved.set("b", content); return savedResult(content, revision); });
  a.edit("A notes");
  const leavingA = a.flush();
  b.edit("B notes");
  await Promise.all([leavingA, b.flush()]);
  assert.equal(saved.get("a"), "A notes");
  assert.equal(saved.get("b"), "B notes");
});


test("external saves refresh a clean editor and preserve dirty drafts across a restart", async () => {
  const storage = recoveryStorage();
  const save = async (content: string, revision: number) => savedResult(content, revision);
  const document = new DocumentAutosave("a", initial("original"), save, storage);
  document.reconcile({ content: "terminal edit", revision: 1 });
  assert.equal(document.getSnapshot().content, "terminal edit");
  document.edit("user draft");
  document.reconcile({ content: "new terminal edit", revision: 2 });
  await document.flush();
  assert.equal(document.getSnapshot().status, "conflict");
  assert.equal(document.getSnapshot().content, "user draft");

  const recovered = new DocumentAutosave("a", { content: "new terminal edit", revision: 2 }, save, storage);
  assert.equal(recovered.getSnapshot().status, "conflict");
  assert.equal(recovered.getSnapshot().content, "user draft");
  recovered.keepDraft();
  await recovered.flush();
  assert.equal(recovered.getSnapshot().status, "saved");
  assert.equal(recovered.getSnapshot().content, "user draft");
});

test("an external revision racing an in-flight save remains the saved version", async () => {
  let resolve!: (result: ReturnType<typeof savedResult>) => void;
  const document = new DocumentAutosave("a", initial(), () => new Promise((done) => { resolve = done; }));
  document.edit("user edit");
  const pending = document.flush();
  document.reconcile({ content: "user edit", revision: 1 });
  document.reconcile({ content: "codex edit", revision: 2 });
  resolve(savedResult("user edit", 0));
  await pending;
  assert.deepEqual(document.getSnapshot(), { content: "codex edit", status: "saved" });
});
