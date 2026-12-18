import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { FilePreviewTabs } from "../plugins/official/file-preview/main/file-preview-tabs";
import { PluginManager } from "../src/main/plugins/plugin-manager";
import { PluginStore } from "../src/main/plugins/plugin-store";
import { JsonStore } from "../src/main/persistence/json-store";
import { htmlPreviewCsp, previewByteResponse, previewMimeType, renderPreviewMarkdown, staticPreviewCsp } from "../plugins/official/file-preview/main/file-preview-content";
import type { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { workspaceFileInputSchema } from "../src/shared/contract";
import { FILE_PREVIEW_PLUGIN_ID, isFilePreviewTab, navigateFilePreviewSchema } from "../src/shared/plugins/file-preview";
import { CURRENT_SCHEMA_VERSION, emptySnapshot } from "../src/shared/domain";

async function previewFixture(t: TestContext, legacyPreview = false) {
  const root = await mkdtemp(join(tmpdir(), "preview-service-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "report.md"), "# Report");
  await symlink(join(root, "report.md"), join(root, "alias.md"));
  await writeFile(join(root, "not-supported.ts"), "text");
  const snapshot = emptySnapshot();
  snapshot.checkouts.push({ id: "checkout", projectId: "project", deviceId: "dev_local", path: root, isGit: false, createdAt: "then" });
  snapshot.workThreads.push({ id: "thread", name: "Preview", status: "active", pinned: false, createdAt: "then", updatedAt: "then" });
  snapshot.workspaces.push({ id: "workspace", workThreadId: "thread", projectId: "project", deviceId: "dev_local", checkoutId: "checkout", kind: "main", path: root, name: "preview", branch: "main", baseBranch: "main", status: "ready", createdAt: "then", updatedAt: "then" });
  snapshot.sessions.push({ id: "terminal", workspaceId: "workspace", name: "Terminal", order: 0, status: "exited", shell: "zsh", createdAt: "then" });
  const path = join(root, "state.json");
  const filePreviewTabs = legacyPreview ? [{ id: "legacy", workspaceId: "workspace", path: "report.md",
    fileType: "markdown", order: 5, createdAt: "then", updatedAt: "then" }] : undefined;
  await writeFile(path, JSON.stringify({ ...snapshot, schemaVersion: legacyPreview ? 21 : 13, filePreviewTabs }));
  const store = new JsonStore(path);
  const service = new WorkspaceService(store, Object.assign(new EventEmitter(), { has: () => false }) as unknown as TerminalRuntime, undefined, undefined, { sync() {}, reconnectAll() {}, setReconnectEnabled() {}, stop() {} });
  await service.initialize();
  return { root, path, service, previews: new FilePreviewTabs(store, service) };
}

test("preview tabs deduplicate canonical paths, mix ordering, restore metadata, and clean up with workspace", async (t) => {
  const { path, service, previews } = await previewFixture(t);
  assert.deepEqual(previews.list(), []);
  const [first, duplicate] = await Promise.all([previews.open({ workspaceId: "workspace", path: "report.md" }), previews.open({ workspaceId: "workspace", path: "alias.md" })]);
  assert.equal(first.id, duplicate.id);
  assert.equal(first.order, 1);
  const browser = await service.createBrowser({ workspaceId: "workspace" });
  assert.equal(browser.order, 2);
  await service.reorderWorkspaceTabs({ workspaceId: "workspace", tabIds: [browser.id, first.id, "terminal"] });
  await assert.rejects(service.reorderWorkspaceTabs({ workspaceId: "workspace", tabIds: [browser.id, "terminal"] }), /every tab/);
  const restored = await new JsonStore(path).load();
  assert.equal(restored.schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(restored.pluginTabs?.filter(isFilePreviewTab)[0]?.path, "report.md");
  assert.equal(restored.pluginTabs?.filter(isFilePreviewTab)[0]?.order, 1);
  assert.equal(restored.sessions[0]?.order, 2);
  await assert.rejects(previews.open({ workspaceId: "workspace", path: "not-supported.ts" }), /Select a PDF/);
  await assert.rejects(previews.open({ workspaceId: "missing", path: "report.md" }), /not found/);
  await service.closePluginTabs({ tabId: first.id });
  assert.deepEqual(previews.list(), []);
  await previews.open({ workspaceId: "workspace", path: "report.md" });
  await service.deleteWorkspace("workspace");
  assert.deepEqual(previews.list(), []);
  assert.deepEqual(service.snapshot().browserTabs, []);
});

test("bundled File Preview migrates existing tabs and persists disable, removal and restore", async t => {
  const { root, path, service, previews } = await previewFixture(t, true);
  const host = (tabs: FilePreviewTabs) => new PluginManager(new PluginStore(root), {
    async execute() { assert.fail("A native plugin does not execute guest code"); }
  }, () => assert.fail("No action expected"), () => {}, undefined, [tabs]);
  const manager = host(previews);
  const id = FILE_PREVIEW_PLUGIN_ID;
  assert.equal((await manager.list()).find(item => item.manifest.id === id)?.enabled, true);
  assert.deepEqual(previews.list().map(tab => [tab.id, tab.path, tab.order]), [["legacy", "report.md", 5]]);
  const other = await service.openPluginTab("workspace", "example.tool");

  await manager.setEnabled(id, false);
  assert.equal((await manager.list()).find(item => item.manifest.id === id)?.enabled, false);
  assert.deepEqual(previews.list(), []);
  assert.equal(service.snapshot().pluginTabs?.some(tab => tab.id === "legacy"), true);
  await assert.rejects(previews.open({ workspaceId: "workspace", path: "report.md" }), /unavailable/);
  await manager.setEnabled(id, true);
  assert.equal(previews.get("legacy")?.path, "report.md");

  const browsed = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const browse = service.browseWorkspaceFiles.bind(service);
  service.browseWorkspaceFiles = async input => {
    const file = await browse(input);
    browsed.resolve();
    await release.promise;
    return file;
  };
  const opening = assert.rejects(previews.open({ workspaceId: "workspace", path: "report.md" }), /abort/i);
  await browsed.promise;
  await manager.uninstall(id);
  assert.deepEqual(service.snapshot().pluginTabs, [other]);
  assert.deepEqual(await manager.list(), []);
  const restoredStore = new JsonStore(path);
  await restoredStore.load();
  const restoredTabs = new FilePreviewTabs(restoredStore, service);
  const restarted = host(restoredTabs);
  assert.deepEqual(await restarted.list(), []);
  await manager.restoreBundled(id);
  release.resolve();
  await opening;
  assert.equal((await manager.list()).find(item => item.manifest.id === id)?.enabled, true);
  assert.deepEqual(previews.list(), []);
  assert.equal((await previews.open({ workspaceId: "workspace", path: "report.md" })).path, "report.md");
});

test("preview bridge keeps filenames intact and rejects untrusted root or connection input", () => {
  const path = "  filename\n.md ";
  assert.equal(workspaceFileInputSchema.parse({ workspaceId: "w", path }).path, path);
  assert.equal(workspaceFileInputSchema.safeParse({ workspaceId: "w", path: "a\0.md" }).success, false);
  assert.equal(workspaceFileInputSchema.safeParse({ workspaceId: "w", path: "x", root: "/", host: "other" }).success, false);
  assert.equal(navigateFilePreviewSchema.parse({ id: "preview", path }).path, path);
  assert.equal(navigateFilePreviewSchema.safeParse({ id: "preview", path: "a\0.html" }).success, false);
  assert.equal(navigateFilePreviewSchema.safeParse({ id: "preview", path, workspaceId: "other" }).success, false);
});

test("address navigation replaces the current preview and preserves tab identity, order and persisted path", async (t) => {
  const { root, path, previews } = await previewFixture(t);
  await writeFile(join(root, "report.html"), "<h1>Report</h1>");
  const first = await previews.open({ workspaceId: "workspace", path: "report.md" });
  const next = await previews.navigate({ id: first.id, path: "./report.html" });
  assert.equal(next.id, first.id);
  assert.equal(next.order, first.order);
  assert.equal(next.createdAt, first.createdAt);
  assert.equal(next.path, "report.html");
  assert.equal(next.fileType, "html");
  assert.equal(previews.list().length, 1);
  assert.equal((await new JsonStore(path).load()).pluginTabs?.filter(isFilePreviewTab)[0]?.path, "report.html");
  for (const bad of ["missing.html", "../outside.md", "not-supported.ts", "."]) {
    await assert.rejects(previews.navigate({ id: first.id, path: bad }));
    assert.deepEqual(previews.list(), [next]);
  }
  const existing = await previews.open({ workspaceId: "workspace", path: "report.md" });
  assert.equal((await previews.navigate({ id: first.id, path: "alias.md" })).id, existing.id);
  assert.equal(previews.list().length, 2);
  assert.equal(previews.list()[0]?.path, "report.html");
});

test("late navigation cannot overwrite a newer path or recreate a closed preview", async (t) => {
  const { root, service, previews } = await previewFixture(t);
  await writeFile(join(root, "report.html"), "<h1>Report</h1>");
  const tab = await previews.open({ workspaceId: "workspace", path: "report.md" });
  const browse = service.browseWorkspaceFiles.bind(service);
  let release!: () => void;
  let paused = false;
  service.browseWorkspaceFiles = async (input) => {
    const file = await browse(input);
    if (input.path === "slow.html") { paused = true; await new Promise<void>((resolve) => { release = resolve; }); }
    return file;
  };
  // Use a real file path for boundary checks, then delay its result like a slow SSH read.
  await symlink(join(root, "report.html"), join(root, "slow.html"));
  const old = previews.navigate({ id: tab.id, path: "slow.html" });
  while (!paused) await new Promise<void>((resolve) => setImmediate(resolve));
  const current = await previews.navigate({ id: tab.id, path: "alias.md" });
  const superseded = assert.rejects(old, /superseded|cancelled/);
  release(); await superseded;
  assert.deepEqual(previews.list(), [current]);
  paused = false;
  const pending = previews.navigate({ id: tab.id, path: "slow.html" });
  while (!paused) await new Promise<void>((resolve) => setImmediate(resolve));
  await service.closePluginTabs({ tabId: tab.id });
  const cancelled = assert.rejects(pending, /cancelled|no longer exists/);
  release(); await cancelled;
  assert.deepEqual(previews.list(), []);
});

test("Markdown renders read-only tables and code while escaping raw HTML and preserving resource URLs", () => {
  const html = renderPreviewMarkdown('# Heading\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1;\n```\n\n![image](../images/chart.png)\n\n<script>alert(1)</script>\n\n[unsafe](javascript:alert(1))');
  assert.match(html, /<h1>Heading<\/h1>/);
  assert.match(html, /<table>/);
  assert.match(html, /language-js/);
  assert.match(html, /src="\.\.\/images\/chart.png"/);
  assert.doesNotMatch(html, /<script>/);
  assert.doesNotMatch(html, /href="javascript:/);
  assert.match(staticPreviewCsp, /script-src 'none'/);
  assert.match(staticPreviewCsp, /default-src 'none'/);
});

test("PDF byte responses support full, bounded, suffix, HEAD and invalid ranges", async () => {
  const bytes = Buffer.from([0, 1, 128, 255, 10]);
  const full = previewByteResponse(bytes, "application/pdf", null);
  assert.equal(full.headers.get("content-length"), "5");
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), bytes);
  for (const [range, expected, contentRange] of [["bytes=1-2", [1, 128], "bytes 1-2/5"], ["bytes=3-", [255, 10], "bytes 3-4/5"], ["bytes=-2", [255, 10], "bytes 3-4/5"], ["bytes=4-99", [10], "bytes 4-4/5"]] as const) {
    const response = previewByteResponse(bytes, "application/pdf", range);
    assert.equal(response.status, 206);
    assert.equal(response.headers.get("content-range"), contentRange);
    assert.deepEqual([...new Uint8Array(await response.arrayBuffer())], [...expected]);
  }
  for (const range of ["bytes=99-", "bytes=-0", "bytes=4-1", "bytes=0-1,3-4", "bytes=-"]) assert.equal(previewByteResponse(bytes, "application/pdf", range).status, 416);
  assert.equal((await previewByteResponse(bytes, "application/pdf", null, "HEAD").arrayBuffer()).byteLength, 0);
  assert.equal(previewByteResponse(bytes, "text/html", null).headers.get("content-security-policy"), staticPreviewCsp);
});

test("HTML scripts can render embedded data while connections remain blocked and Markdown/SVG stay static", () => {
  const bytes = Buffer.from("<script>document.body.append('chart')</script>");
  const html = previewByteResponse(bytes, "text/html; charset=utf-8", null, "GET", "html");
  assert.equal(html.headers.get("content-security-policy"), htmlPreviewCsp);
  assert.match(htmlPreviewCsp, /script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob:/);
  assert.match(htmlPreviewCsp, /connect-src 'none'/);
  assert.match(htmlPreviewCsp, /worker-src 'self' blob:/);
  assert.match(htmlPreviewCsp, /frame-src 'none'/);
  assert.equal(previewByteResponse(bytes, "text/html", null).headers.get("content-security-policy"), staticPreviewCsp);
  assert.equal(previewByteResponse(bytes, "image/svg+xml", null, "GET", "html").headers.get("content-security-policy"), staticPreviewCsp);
  for (const path of ["chart.js", "lib/CHART.JS", "chart.mjs"]) assert.equal(previewMimeType(path), "text/javascript; charset=utf-8");
});
