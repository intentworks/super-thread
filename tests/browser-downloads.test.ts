import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import type { DownloadItem } from "electron";
import { BrowserDownloads } from "../src/main/runtime/browser-downloads";

async function fixture(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "browser-downloads-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const events = new EventEmitter();
  const downloads = new BrowserDownloads(directory, entries => {
    for (const entry of entries) if (entry.status !== "downloading") events.emit(entry.id);
  });
  function start(name: string) {
    let path = "";
    let received = 0;
    const item = Object.assign(new EventEmitter(), {
      getFilename: () => name,
      getTotalBytes: () => 0,
      getReceivedBytes: () => received,
      setSavePath: (value: string) => { path = value; }
    });
    downloads.start({ preventDefault: () => assert.fail() }, item as unknown as DownloadItem);
    assert.equal(dirname(path), directory);
    const id = downloads.snapshot()[0]!.id;
    return {
      id,
      progress(bytes: number) { received = bytes; item.emit("updated"); },
      async finish(state: string, data: string) {
        await writeFile(path, data);
        const changed = once(events, id);
        item.emit("done", {}, state);
        await changed;
      }
    };
  }
  return { directory, downloads, start };
}

test("Browser publishes concurrent downloads without overwriting existing files or following symlinks", async t => {
  const { directory, downloads, start } = await fixture(t);
  const original = join(directory, "report.csv");
  await writeFile(original, "original");
  await symlink(original, join(directory, "report (1).csv"));
  const first = start("../../report.csv");
  first.progress(42);
  assert.equal(downloads.snapshot()[0]?.received, 42);
  await assert.rejects(downloads.completedPath(first.id));
  const second = start("..\\report.csv");
  await Promise.all([first.finish("completed", "first"), second.finish("completed", "second")]);
  assert.equal(await readFile(original, "utf8"), "original");
  assert.equal(await readFile(await downloads.completedPath(first.id), "utf8"), "first");
  assert.equal(await readFile(await downloads.completedPath(second.id), "utf8"), "second");
  assert.deepEqual((await readdir(directory)).sort(), ["report (1).csv", "report (2).csv", "report (3).csv", "report.csv"]);
});

test("Browser removes partial files and refuses to reveal unknown, failed or missing downloads", async t => {
  const { directory, downloads, start } = await fixture(t);
  await assert.rejects(downloads.completedPath("/etc/hosts"));
  for (const state of ["cancelled", "interrupted"]) {
    const item = start("..");
    await item.finish(state, "partial");
    assert.equal(downloads.snapshot()[0]?.status, state === "cancelled" ? "cancelled" : "failed");
    await assert.rejects(downloads.completedPath(item.id));
  }
  assert.deepEqual(await readdir(directory), []);
  const item = start(".hidden");
  await item.finish("completed", "ok");
  await rm(join(directory, "hidden"));
  await assert.rejects(downloads.completedPath(item.id));
});
