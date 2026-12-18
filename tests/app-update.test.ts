import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { Session } from "electron";
import { findUpdate, macArchitecture, selectUpdateAsset } from "../src/main/application/update-release";
import { downloadTo, prepareUpdateImage, trustedDownloadChain } from "../src/main/runtime/update-download";

const bytes = Buffer.from("disk image");
const sha256 = createHash("sha256").update(bytes).digest("hex");
const assetMetadata = {
  name: "SuperThread-1.10.0-arm64.dmg",
  state: "uploaded",
  size: bytes.length,
  digest: `sha256:${sha256}`
};
const release = { tag_name: "v1.10.0", draft: false, prerelease: false, assets: [assetMetadata] };
const fixture = {
  version: "1.10.0",
  notesUrl: "https://github.com/intentworks/super-thread/releases/tag/v1.10.0",
  assets: release.assets
};
const asset = selectUpdateAsset(fixture, "arm64");

test("stable release checks use numeric version ordering and a fixed GitHub endpoint", async () => {
  assert.deepEqual(await findUpdate("1.9.2", async (url, options) => {
    assert.equal(url, "https://api.github.com/repos/intentworks/super-thread/releases/latest");
    assert.equal(options?.redirect, "error");
    assert.equal(options?.credentials, "omit");
    return Response.json(release);
  }), fixture);
  for (const current of ["1.10.0", "1.10.1", "2.0.0"]) {
    assert.equal(await findUpdate(current, async () => Response.json(release)), undefined);
  }
  for (const overridden of [{ draft: true }, { prerelease: true }, { tag_name: "v2.0.0-beta.1" }, { tag_name: "v02.0.0" }]) {
    assert.equal(await findUpdate("1.0.0", async () => Response.json({ ...release, ...overridden })), undefined);
  }
  assert.equal(await findUpdate("1.0.0", async () => new Response(null, { status: 404 })), undefined);
  await assert.rejects(findUpdate("1.0.0", async () => new Response(null, { status: 403 })), /HTTP 403/);
  await assert.rejects(findUpdate("1.0.0", async () => Response.json({})), /invalid release/);
});

test("installers match the Mac architecture and require GitHub's SHA-256 digest", () => {
  assert.equal(macArchitecture("x64", true), "arm64");
  assert.equal(macArchitecture("x64", false), "x64");
  assert.equal(macArchitecture("arm64", false), "arm64");
  assert.equal(macArchitecture("ia32", false), undefined);
  assert.throws(() => selectUpdateAsset(fixture, "x64"), /no verifiable disk image/);
  assert.throws(() => selectUpdateAsset({ ...fixture, assets: [{ ...assetMetadata, digest: null }] }, "arm64"), /no verifiable disk image/);
  const x64 = { ...assetMetadata, name: "SuperThread-1.10.0-x64.dmg", browser_download_url: "https://untrusted.invalid" };
  const selected = selectUpdateAsset({ ...fixture, assets: [assetMetadata, x64] }, "x64");
  assert.equal(selected.url, "https://github.com/intentworks/super-thread/releases/download/v1.10.0/SuperThread-1.10.0-x64.dmg");
  assert.equal(selected.sha256, sha256);
  assert.ok(trustedDownloadChain([asset.url, "https://release-assets.githubusercontent.com/image"], asset.url));
  assert.ok(!trustedDownloadChain([asset.url, "https://release-assets.githubusercontent.com.example.org/image"], asset.url));
  assert.ok(!trustedDownloadChain([asset.url, "http://release-assets.githubusercontent.com/image"], asset.url));
});

test("verified downloads are cached and corrupt, interrupted and cancelled downloads are never kept", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-update-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const controller = new AbortController();
  await assert.rejects(prepareUpdateImage(directory, asset, controller.signal, path => writeFile(path, Buffer.alloc(bytes.length))), /checksum/);
  await assert.rejects(prepareUpdateImage(directory, asset, controller.signal, path => writeFile(path, "short")), /checksum/);
  await assert.rejects(prepareUpdateImage(directory, asset, controller.signal, async () => { throw new Error("Disk full"); }), /Disk full/);
  assert.deepEqual(await readdir(directory), []);
  const path = await prepareUpdateImage(directory, asset, controller.signal, file => writeFile(file, bytes));
  assert.deepEqual(await readFile(path), bytes);
  assert.equal(await prepareUpdateImage(directory, asset, controller.signal, async () => assert.fail("cache miss")), path);
  await writeFile(path, "tampered");
  const cancelled = new AbortController();
  await assert.rejects(prepareUpdateImage(directory, asset, cancelled.signal, async file => {
    await writeFile(file, bytes);
    cancelled.abort();
  }), { name: "AbortError" });
  assert.equal(await readFile(path, "utf8"), "tampered");
  assert.deepEqual(await readdir(directory), [asset.name]);
});

test("cancelling an Electron transfer stops it and detaches the transfer listener", async () => {
  class TestDownloadSession extends EventEmitter {
    downloadURL(url: string): void { this.emit("started", url); }
  }
  const session = new TestDownloadSession();
  const controller = new AbortController();
  let cancelled = false;
  let progress = 0;
  let savePath: string | undefined;
  session.once("started", (url: string) => {
    const download = Object.assign(new EventEmitter(), {
      getURLChain: () => [url],
      getReceivedBytes: () => bytes.length / 2,
      setSavePath: (path: string) => { savePath = path; },
      cancel: () => { cancelled = true; download.emit("done", {}, "cancelled"); }
    });
    session.emit("will-download", {}, download);
    download.emit("updated", {}, "progressing");
    controller.abort();
  });
  await assert.rejects(downloadTo(session as unknown as Session, asset, value => { progress = value; })("/test/image.dmg", controller.signal), { name: "AbortError" });
  assert.equal(savePath, "/test/image.dmg");
  assert.equal(progress, 0.5);
  assert.equal(cancelled, true);
  assert.equal(session.listenerCount("will-download"), 0);
});
