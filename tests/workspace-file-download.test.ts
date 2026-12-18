import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, mkdir, open, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WorkspaceFileDownloader } from "../src/main/runtime/workspace-file-download";
import { BinaryProcessRunner } from "../src/main/runtime/binary-command-runner";
import { WorkspaceFileRuntime, remoteFileHelper } from "../src/main/runtime/workspace-file-runtime";
import { downloadWorkspaceFileSchema } from "../src/shared/contract";
import type { WorkspaceFileInput } from "../src/shared/domain";
import { MAX_PREVIEW_FILE_BYTES } from "../src/shared/file-preview";

async function fixture(t: TestContext) {
  const base = await mkdtemp(join(tmpdir(), "workspace-download-")), root = join(base, "workspace");
  await mkdir(root);
  t.after(() => rm(base, { recursive: true, force: true }));
  const name = "中文 ' \" $ `\nreport.html";
  const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  await writeFile(join(root, name), bytes);
  const previews = new Map<string, WorkspaceFileInput>([["preview", { workspaceId: "workspace", path: name }]]);
  const files = new WorkspaceFileRuntime(root, { deviceId: "local", transport: "local", config: {} });
  let scope: string | undefined = root;
  const service = Object.assign(new EventEmitter(), {
    workspaceDownloadScope() {
      if (!scope) throw new Error("Workspace is unavailable");
      return scope;
    },
    workspaceFiles: (_id: string) => files
  });
  const downloads = new WorkspaceFileDownloader(service, id => previews.get(id));
  const destination = join(base, "saved file");
  return {
    base, root, name, bytes, files, service, previews, downloads, destination,
    setScope(next?: string) { scope = next; },
    direct: { workspaceId: "workspace", path: name },
    preview: { previewId: "preview" },
    async assertClean() {
      assert.equal((await readdir(base)).some(name => name.startsWith(".superthread-download-")), false);
      assert.equal(service.listenerCount("changed"), 0);
    }
  };
}

const ready = () => new AbortController().signal;
const ignoreProgress = () => {};

test("direct and preview downloads preserve source bytes and use fresh content", async t => {
  const f = await fixture(t);
  for (const source of [f.direct, f.preview]) {
    const progress: number[] = [];
    assert.equal(await f.downloads.download(source, async name => {
      assert.equal(name, f.name);
      return f.destination;
    }, ready(), value => progress.push(value)), true);
    assert.deepEqual(await readFile(f.destination), f.bytes);
    assert.equal(progress[0], 0);
    assert.equal(progress.at(-1), f.bytes.length);
  }
  await writeFile(join(f.root, f.name), "updated source");
  assert.equal(await f.downloads.download(f.preview, async () => f.destination, ready(), ignoreProgress), true);
  assert.equal(await readFile(f.destination, "utf8"), "updated source");
  await f.assertClean();
});

test("arbitrary, extensionless, empty and large files stream locally and over the SSH helper", async t => {
  const f = await fixture(t);
  const empty = "empty";
  const larger = "archive.unknown";
  const length = MAX_PREVIEW_FILE_BYTES + 37;
  await writeFile(join(f.root, empty), "");
  const input = await open(join(f.root, larger), "w");
  const tail = Buffer.from([0, 10, 128, 255]);
  await input.write(tail, 0, tail.length, length - tail.length);
  await input.close();
  const runner = new BinaryProcessRunner();
  const remote = new WorkspaceFileRuntime(f.root, { deviceId: "ssh", transport: "ssh", config: { host: "alias", user: "tester", port: 2222 } }, {
    run: (_program, _args, options) => runner.run("python3", ["-c", remoteFileHelper], options),
    stream(program, args, options, consume) {
      assert.equal(program, "ssh");
      assert.deepEqual(args.slice(-4, -1), ["2222", "--", "tester@alias"]);
      const path = JSON.parse(options.input!).path;
      assert.ok([empty, larger, f.name].includes(path));
      assert.equal(args.at(-1)!.includes(path), false);
      return runner.stream("python3", ["-c", remoteFileHelper], options, consume);
    }
  });
  for (const workspaceFiles of [f.files, remote]) {
    f.service.workspaceFiles = () => workspaceFiles;
    for (const path of [empty, f.name, larger]) {
      const progress: number[] = [];
      await f.downloads.download({ workspaceId: "workspace", path }, async () => f.destination, ready(), bytes => progress.push(bytes));
      const expected = path === empty ? 0 : path === larger ? length : f.bytes.length;
      assert.equal((await stat(f.destination)).size, expected);
      assert.equal(progress.at(-1), expected);
      if (path === f.name) assert.deepEqual(await readFile(f.destination), f.bytes);
      if (path !== larger) continue;
      const output = await open(f.destination, "r");
      const result = Buffer.alloc(tail.length);
      try { await output.read(result, 0, tail.length, length - tail.length); }
      finally { await output.close(); }
      assert.deepEqual(result, tail);
    }
  }
  await f.assertClean();
});

test("invalid requests cannot supply a destination or escape the workspace", async t => {
  const f = await fixture(t);
  const requestId = randomUUID();
  assert.ok(downloadWorkspaceFileSchema.safeParse({ requestId, source: f.direct }).success);
  for (const path of ["", ".", "../outside", "file/../outside", "/outside", "bad\0file"]) {
    assert.equal(downloadWorkspaceFileSchema.safeParse({ requestId, source: { ...f.direct, path } }).success, false);
  }
  assert.equal(downloadWorkspaceFileSchema.safeParse({ requestId, source: { ...f.direct, destination: "/" } }).success, false);
  const noDialog = async (): Promise<string> => assert.fail("must not open");
  await assert.rejects(f.downloads.download({ previewId: "unknown" }, noDialog, ready(), ignoreProgress), /no longer exists/);
  await assert.rejects(f.downloads.download({ ...f.direct, path: "." }, noDialog, ready(), ignoreProgress), /regular files/);
  await writeFile(f.destination, "keep me");
  await symlink(f.destination, join(f.root, "outside"));
  await assert.rejects(f.downloads.download({ ...f.direct, path: "outside" }, noDialog, ready(), ignoreProgress), /inside this workspace/);
  assert.equal(await readFile(f.destination, "utf8"), "keep me");
  await f.assertClean();
});

test("a cancelled or abandoned native save sheet never starts a file transfer", async t => {
  const f = await fixture(t);
  f.files.stream = async () => assert.fail("must not transfer");
  assert.equal(await f.downloads.download(f.preview, async () => null, ready(), ignoreProgress), false);
  assert.equal(await f.downloads.download(f.direct, async () => assert.fail("must not open"), AbortSignal.abort(), ignoreProgress), false);
  const owner = new AbortController();
  const shown = Promise.withResolvers<void>();
  const pending = f.downloads.download(f.direct, () => {
    shown.resolve();
    return new Promise(() => {});
  }, owner.signal, ignoreProgress);
  await shown.promise;
  owner.abort();
  assert.equal(await pending, false);
  assert.deepEqual(await readdir(f.base), ["workspace"]);
  await f.assertClean();
});

test("cancellation and invalid workspace or preview state preserve the destination", async t => {
  for (const change of ["cancel", "workspace-removed", "device-change", "tab-close", "tab-navigate"]) {
    const f = await fixture(t);
    const owner = new AbortController();
    const started = Promise.withResolvers<void>();
    f.files.stream = async (_path, consume, signal) => {
      await consume(f.bytes);
      started.resolve();
      await new Promise<void>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }));
    };
    await writeFile(f.destination, "keep me");
    const source = change.startsWith("tab-") ? f.preview : f.direct;
    const pending = f.downloads.download(source, async () => f.destination, owner.signal, ignoreProgress);
    await started.promise;
    if (change === "cancel") owner.abort();
    if (change === "workspace-removed") f.setScope();
    if (change === "device-change") f.setScope("other device");
    if (change === "tab-close") f.previews.delete("preview");
    if (change === "tab-navigate") f.previews.get("preview")!.path = "other.pdf";
    f.service.emit("changed");
    assert.equal(await pending, false);
    assert.equal(await readFile(f.destination, "utf8"), "keep me");
    await f.assertClean();
  }
});

test("source mutation, failed writes and SSH errors leave no partial download", async t => {
  const f = await fixture(t);
  const stream = f.files.stream.bind(f.files);
  f.files.stream = (path, consume, signal) => stream(path, async chunk => {
    await consume(chunk);
    await writeFile(join(f.root, f.name), "changed while copying");
  }, signal);
  await writeFile(f.destination, "keep me");
  await assert.rejects(f.downloads.download(f.direct, async () => f.destination, ready(), ignoreProgress), /changed during access/);
  assert.equal(await readFile(f.destination, "utf8"), "keep me");
  f.files.stream = async (_path, consume) => {
    await consume(f.bytes);
    throw new Error("SSH connection failed");
  };
  await assert.rejects(f.downloads.download(f.direct, async () => f.destination, ready(), ignoreProgress), /SSH connection failed/);
  assert.equal(await readFile(f.destination, "utf8"), "keep me");
  f.files.stream = stream;
  await mkdir(join(f.base, "folder"));
  await assert.rejects(f.downloads.download(f.direct, async () => join(f.base, "folder"), ready(), ignoreProgress), /EISDIR|ENOTEMPTY|EEXIST/);
  await f.assertClean();
  assert.equal(await f.downloads.download(f.direct, async () => f.destination, ready(), ignoreProgress), true);
});

test("a preview changed while the native save sheet is open cannot save a different file", async t => {
  const f = await fixture(t);
  assert.equal(await f.downloads.download(f.preview, async () => {
    f.previews.get("preview")!.path = "other.pdf";
    f.service.emit("changed");
    return f.destination;
  }, ready(), ignoreProgress), false);
  await assert.rejects(readFile(f.destination), /ENOENT/);
  await f.assertClean();
});
