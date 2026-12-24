import type { ActionResult } from "../plugins/sdk";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import { emptySnapshot } from "../src/shared/domain";
import { manifestSchema, pluginResultSchema, runActionSchema } from "../src/shared/plugins/manifest";
import { pluginContext } from "../src/main/plugins/plugin-context";
import { PluginManager } from "../src/main/plugins/plugin-manager";
import { PluginStore, readBundle } from "../src/main/plugins/plugin-store";
import { evaluatePlugin } from "../src/main/plugins/plugin-sandbox";
import { PluginRuntime } from "../src/main/plugins/plugin-runtime";

function textContent(result: ActionResult | null) {
  assert.equal(result?.type, "text");
  return result.content;
}

const example = join(process.cwd(), "plugins/examples/workspace-summary");
const action = { pluginId: "example.workspace-summary", workspaceId: "w", actionId: "summary" };
function snapshot() {
  const data = emptySnapshot();
  const dates = { createdAt: "2026-12-10", updatedAt: "2026-12-10" };
  data.workspaces.push({ ...dates, id: "w", projectId: "p", deviceId: "d", checkoutId: "c", workThreadId: "t",
    name: "Sample", kind: "main", branch: "main", baseBranch: "main", status: "ready", path: "/private" });
  data.devices.push({ ...dates, id: "d", name: "Server", type: "remote", status: "offline", terminalPresets: [{ id: "secret", name: "private", path: "/private" }] });
  data.projects.push({ ...dates, id: "p", name: "Demo", code: "demo", repositoryUrl: "private" });
  data.workThreads.push({ ...dates, id: "t", name: "Planning", status: "pending", pinned: false, document: "private",
    todos: [{ ...dates, id: "1", title: "private" }, { ...dates, id: "2", title: "secret", completedAt: dates.createdAt }] });
  for (const id of ["1", "2", "3"]) data.sessions.push({ ...dates, id, workspaceId: id === "3" ? "other" : "w",
    name: "private", shell: "/private", status: id === "1" ? "exited" : "running", pid: 777 });
  return data;
}

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "st-plugins-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, "example");
  await cp(example, folder, { recursive: true });
  const store = new PluginStore(root);
  let changes = 0;
  const manager = () => new PluginManager(store, { execute: job => evaluatePlugin(job) }, id => pluginContext(snapshot(), id), () => changes++);
  return { root, folder, store, manager, changes: () => changes };
}

test("the example shown in the public plugin guide installs and runs", async t => {
  const guide = await readFile("docs/plugin-development.md", "utf8");
  const { folder, manager } = await setup(t);
  for (const [language, file] of [["json", "manifest.json"], ["js", "index.js"]] as const) {
    const snippet = guide.split("```" + language + "\n")[1]?.split("```")[0];
    assert.ok(snippet, `Missing ${file} in the plugin guide`);
    await writeFile(join(folder, file), snippet);
  }
  const host = manager();
  const { token, manifest } = await host.preview(folder);
  assert.equal(manifest.apiVersion, 1);
  await host.confirmInstall(token);
  const result = await host.runAction({
    pluginId: manifest.id, workspaceId: "w", actionId: manifest.contributes.workspaceActions[0]!.id
  });
  assert.equal(textContent(result), "main");
});

test("v1 rejects unsupported permissions, paths, duplicate actions, bad results and forged inputs", async () => {
  const { manifest } = await readBundle(example);
  assert.equal(manifest.apiVersion, 1);
  const a = manifest.contributes.workspaceActions[0];
  for (const invalid of [{ id: "../id" }, { apiVersion: 2 }, { main: "../index.js" }, { permissions: ["workspace.read", "ssh"] },
    { contributes: { workspaceActions: [a, a] } }, { contributes: { workspaceActions: [] } }]) {
    assert.equal(manifestSchema.safeParse({ ...manifest, ...invalid }).success, false);
  }
  assert.equal(runActionSchema.safeParse({ ...action, context: {} }).success, false);
  assert.equal(pluginResultSchema.safeParse({ type: "text", title: "ok", content: "字".repeat(22000) }).success, false);
  assert.equal(pluginResultSchema.safeParse({ type: "html", title: "ok", content: "hello" }).success, false);
});

test("remote and standalone context includes only metadata and counts within scope", () => {
  const data = snapshot();
  const context = pluginContext(data, "w");
  assert.deepEqual(context.stats, { totalTerminals: 2, runningTerminals: 1, openTodos: 1, completedTodos: 1 });
  assert.equal(context.device.type, "remote");
  assert.equal(context.thread?.status, "pending");
  assert.doesNotMatch(JSON.stringify(context), /private|secret|777/);
  data.workspaces[0]!.workThreadId = undefined;
  data.devices[0]!.type = "local";
  data.standaloneTodos = data.workThreads[0]!.todos!;
  const standalone = pluginContext(data, "w");
  assert.equal(standalone.thread, null);
  assert.equal(standalone.stats.openTodos + standalone.stats.completedTodos, 0);
  data.workspaces[0]!.status = "creating";
  assert.throws(() => pluginContext(data, "w"), /unavailable/);
  assert.throws(() => pluginContext(data, "unknown"), /unavailable/);
});

test("install pins reviewed bytes, restores state, updates and removes only the managed copy", async t => {
  const { folder, root, manager, changes } = await setup(t);
  const initial = manager();
  const preview = await initial.preview(folder);
  await assert.rejects(initial.confirmInstall("unknown"));
  await writeFile(join(folder, "index.js"), 'export function run(){return {type:"text",title:"New",content:"version 2"}}');
  await initial.confirmInstall(preview.token);
  await assert.rejects(initial.confirmInstall(preview.token));
  assert.match(textContent(await initial.runAction(action)), /Server · remote/);
  await assert.rejects(initial.runAction({ ...action, actionId: "unknown" }));
  await initial.setEnabled(action.pluginId, false);
  const restored = manager();
  assert.equal((await restored.list())[0]?.enabled, false);
  const update = await restored.preview(folder);
  assert.equal(update.previousVersion, "1.0.0");
  await restored.confirmInstall(update.token);
  await assert.rejects(restored.runAction(action), /unavailable/);
  await restored.setEnabled(action.pluginId, true);
  assert.equal(textContent(await restored.runAction(action)), "version 2");
  assert.equal((await readdir(join(root, "plugins"))).length, 1);
  await restored.uninstall(action.pluginId);
  assert.deepEqual(await manager().list(), []);
  assert.deepEqual(await readdir(join(root, "plugins")), []);
  assert.match(await readFile(join(folder, "index.js"), "utf8"), /version 2/);
  assert.equal(changes(), 5);
});

test("failed update keeps the previous version and corrupted copies cannot run", async t => {
  const { folder, root, store, manager } = await setup(t);
  const host = manager();
  await host.confirmInstall((await host.preview(folder)).token);
  const preview = await host.preview(folder);
  const save = t.mock.method(store, "save", async () => { throw new Error("write failed"); });
  await assert.rejects(host.confirmInstall(preview.token), /write failed/);
  save.mock.restore();
  assert.match(textContent(await host.runAction(action)), /Sample/);
  const [record] = await store.load();
  await writeFile(join(root, "plugins", record!.revision, "index.js"), "altered");
  await assert.rejects(host.runAction(action), /changed/);
  const restored = manager();
  assert.ok((await restored.list())[0]?.error);
  await assert.rejects(restored.runAction(action));
  await restored.uninstall(action.pluginId);
});

test("rejects symlinks, invalid modules and oversized input without executing installation code", async t => {
  const { folder, manager } = await setup(t);
  const host = manager();
  const path = join(folder, "index.js");
  await writeFile(path, "throw Error('not during installation'); export function run(){}");
  await host.preview(folder);
  for (const invalid of ["export function run(", "export function missing(){}", "import fs from 'node:fs'; export function run(){}", "x".repeat(1024 * 1024 + 1)]) {
    await writeFile(path, invalid);
    await assert.rejects(host.preview(folder));
  }
  await rm(path);
  await symlink(join(example, "index.js"), path);
  await assert.rejects(host.preview(folder));
  assert.deepEqual(await host.list(), []);
});

test("guest code has no host APIs and cannot persist globals, hang or return arbitrary UI", async () => {
  const invocation = { actionId: "test", context: pluginContext(snapshot(), "w") };
  const run = (body: string) => evaluatePlugin({ invocation, source: "export function run(){ " + body + " }" }, 100);
  const code = 'const available = [typeof process, typeof require, typeof fetch, typeof window, typeof globalThis.saved]; globalThis.saved = true; return {type:"text",title:"test",content:available.join(",")}';
  for (let i = 0; i < 2; i++) assert.equal(textContent(await run(code)), Array(5).fill("undefined").join(","));
  await assert.rejects(run("while(true){}"), /timed out/);
  await assert.rejects(run("throw Error('oops')"), /exception/);
  await assert.rejects(run("return {type:'html',title:'oops',content:'html'}"), /text result/);
  await assert.rejects(run("return {type:'text',title:'oops',content:'x'.repeat(65537)}"), /64 KiB/);
  await assert.rejects(run("return 'x'.repeat(48 * 1024 * 1024)"), /exception/);
});

test("worker failure and shutdown reject outstanding jobs without affecting the host", async () => {
  const stopped = new PluginRuntime(() => new Worker("process.exit(1)", { eval: true }));
  await assert.rejects(stopped.execute({ source: "" }), /stopped/);
  const active = new PluginRuntime(() => new Worker("setInterval(()=>{},1000)", { eval: true }));
  const running = active.execute({ source: "" });
  active.shutdown();
  await assert.rejects(running, /stopped/);
});

test("action permissions are explicit and legacy manifest bytes still validate", async () => {
  const { manifest } = await readBundle(example);
  assert.equal(manifest.apiVersion, 1);
  const { uses, ...original } = manifest.contributes.workspaceActions[0]!;
  assert.equal(uses, undefined);
  assert.deepEqual(manifest.contributes.workspaceActions, [original]);
  const action = { id: "paste", title: "Paste", uses: ["input.paste"] };
  const configure = (permissions: string[], actions: object[]) =>
    manifestSchema.safeParse({ ...manifest, permissions, contributes: { workspaceActions: actions } });
  assert.equal(configure(["input.paste"], [action]).success, true);
  assert.equal(configure(["input.paste"], [original]).success, false);
  assert.equal(configure(["input.paste"], [{ ...action, uses: ["workspace.read"] }]).success, false);
  assert.equal(configure(["input.paste", "input.paste"], [action]).success, false);
});

test("dispatch grants only the chosen input and cancels reads when the workspace scope changes", async t => {
  const { folder, store } = await setup(t);
  const { manifest } = await readBundle(example);
  assert.equal(manifest.apiVersion, 1);
  await writeFile(join(folder, "manifest.json"), JSON.stringify({
    ...manifest, permissions: ["workspace.read", "input.paste", "input.markdown"],
    contributes: { workspaceActions: [
      { id: "legacy", title: "Legacy" },
      { id: "paste", title: "Paste", uses: ["input.paste"] },
      { id: "markdown", title: "Markdown", uses: ["input.markdown", "workspace.read"] }
    ] }
  }));
  await writeFile(join(folder, "index.js"), `export function run(id, context, input) {
    return { type: "text", title: "Probe", content: JSON.stringify({ context, input, argc: arguments.length }) }
  }`);
  let scope = "a";
  let bytes = Buffer.from("你好");
  let reads = 0;
  let delay: ((signal: AbortSignal) => Promise<Buffer>) | undefined;
  const host = new PluginManager(store, { execute: job => evaluatePlugin(job) }, id => pluginContext(snapshot(), id), () => {}, {
    scope: () => scope,
    async readMarkdown(_id, path, maxBytes, signal) {
      reads++;
      assert.equal(path, "文档.md");
      assert.equal(maxBytes, 1024 * 1024);
      return delay ? delay(signal) : bytes;
    }
  });
  await host.confirmInstall((await host.preview(folder)).token);
  const [installed] = await host.list();
  assert.ok(installed);
  const { revision } = installed;
  const paste = { ...action, revision, actionId: "paste", input: { type: "paste" as const, text: "hi" } };
  assert.deepEqual(JSON.parse(textContent(await host.runAction(paste))), { input: { text: "hi" }, argc: 3 });
  assert.match(textContent(await host.runAction({ ...action, actionId: "legacy" })), /"argc":2/);
  const markdown = { ...action, revision, actionId: "markdown", input: { type: "markdown" as const, path: "文档.md" } };
  await assert.rejects(host.runAction({ ...markdown, actionId: "paste" }), /allowed/);
  await assert.rejects(host.runAction({ ...paste, input: undefined }), /allowed/);
  assert.equal(reads, 0);
  assert.match(textContent(await host.runAction(markdown)), /你好/);
  bytes = Buffer.alloc(0);
  assert.equal(JSON.parse(textContent(await host.runAction(markdown))).input.text, "");
  bytes = Buffer.from([0xff]);
  await assert.rejects(host.runAction(markdown), /UTF-8/);
  assert.equal(runActionSchema.safeParse({ ...markdown, input: { type: "markdown", path: "../secret.md" } }).success, false);
  assert.equal(runActionSchema.safeParse({ ...paste, input: { type: "paste", text: "字".repeat(350_000) } }).success, false);
  const reading = new Promise<void>(resolve => {
    delay = signal => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(new Error("read cancelled")), { once: true });
      resolve();
    });
  });
  const inFlight = host.runAction(markdown);
  await reading;
  scope = "b";
  host.reconcileWorkspaces();
  await assert.rejects(inFlight, /cancelled/);
  await host.confirmInstall((await host.preview(folder)).token);
  await assert.rejects(host.runAction(paste), /unavailable/);
});

test("structured list validation and selection preserve the original order", async () => {
  const { actionResultSchema } = await import("../src/shared/plugins/manifest");
  const { assemblePluginSelection, filterPluginItems } = await import("../src/shared/plugins/selection");
  const list = {
    type: "list" as const, title: "List", format: "json-array" as const, maxSelection: 2,
    items: [
      { id: "first", label: "Correctness", description: "Model ONE", content: '{"id":9007199254740993}' },
      { id: "second", label: "Accuracy", content: "false" },
      { id: "third", label: "Latency", content: "1" }
    ]
  };
  assert.deepEqual(filterPluginItems(list, "one").map(item => item.id), ["first"]);
  assert.equal(assemblePluginSelection(list, new Set(["third", "first"])), '[{"id":9007199254740993},1]');
  assert.throws(() => assemblePluginSelection(list, new Set(["first", "second", "third"])), /limit/);
  assert.throws(() => assemblePluginSelection(list, new Set(["unknown"])), /unknown/);
  assert.equal(actionResultSchema.safeParse(list).success, true);
  assert.equal(actionResultSchema.safeParse({ ...list, items: [list.items[0], list.items[0]] }).success, false);
  assert.equal(actionResultSchema.safeParse({ ...list, items: [{ ...list.items[0], content: "bad" }] }).success, false);
  assert.equal(actionResultSchema.safeParse({ ...list, items: [] }).success, true);
  const many = Array.from({ length: 501 }, (_, i) => ({ id: String(i), label: "Item", content: "1" }));
  assert.equal(actionResultSchema.safeParse({ ...list, items: many.slice(0, 500) }).success, true);
  assert.equal(actionResultSchema.safeParse({ ...list, items: many }).success, false);
  const large = many.slice(0, 33).map(item => ({ ...item, content: "x".repeat(64 * 1024) }));
  assert.equal(actionResultSchema.safeParse({ ...list, format: "lines", items: large }).success, false);
  assert.throws(() => assemblePluginSelection({ ...list, format: "lines", maxSelection: 100, items: large },
    new Set(large.map(item => item.id))), /exceeds 1 MiB/);
});

test("abort terminates a running plugin Worker", async () => {
  const runtime = new PluginRuntime(() => new Worker("setInterval(()=>{},1000)", { eval: true }));
  const controller = new AbortController();
  const running = runtime.execute({ source: "" }, controller.signal);
  controller.abort();
  await assert.rejects(running, /cancelled/);
});

test("Agent command overrides and availability are scoped to the owning plugin and device", async t => {
  const { manager } = await setup(t);
  const plugins = manager();
  const device = snapshot().devices[0]!;
  const prefs = { pluginId: "superthread.agents", agentId: "feynman", enabled: true,
    launch: "'/opt/My Tools/feynman' --profile 'test user'", install: "install-tool" };
  device.agentSettings = [prefs];
  const find = async () => (await plugins.listAgents(device)).find(agent => agent.id === "feynman")!;
  const agent = await find();
  assert.equal(agent.command, "/opt/My Tools/feynman");
  assert.deepEqual(agent.args, ["--profile", "test user"]);
  assert.equal(agent.check, "'/opt/My Tools/feynman' --version");
  assert.equal(agent.installCommand, prefs.install);
  assert.equal(agent.installCheck, agent.check);
  prefs.enabled = false;
  assert.equal((await find()).enabled, false);
  assert.equal((await plugins.listAgents()).find(item => item.id === "feynman")?.enabled, true);
  prefs.pluginId = "other";
  assert.equal((await find()).command, "feynman");
});

test("Feynman installs with the platform's official shell installer", async t => {
  const { store } = await setup(t);
  const manager = new PluginManager(store, { execute: job => evaluatePlugin(job) }, id => pluginContext(snapshot(), id), () => {},
    undefined, [], device => device?.type === "local" && (device as { platform?: string }).platform === "win32");
  const windows = { ...snapshot().devices[0]!, type: "local" as const, platform: "win32" };
  const remote = snapshot().devices[0]!;
  assert.equal((await manager.listAgents(windows)).find(agent => agent.id === "feynman")?.installCommand,
    "irm https://feynman.is/install.ps1 | iex");
  assert.equal((await manager.listAgents(remote)).find(agent => agent.id === "feynman")?.installCommand,
    "curl -fsSL https://feynman.is/install | bash");
});

test("custom Agent definitions follow the selected Device and retain their ID across edits", async t => {
  const { manager } = await setup(t);
  const plugins = manager();
  const device = snapshot().devices[0]!;
  const custom = { pluginId: "superthread.custom", agentId: "custom.12345678-1234-4321-abcd-123456789abc",
    name: "My assistant", launch: "'/opt/Tool Box/demo' --profile test", install: "install-demo", enabled: true };
  device.agentSettings = [custom];
  const find = async () => (await plugins.listAgents(device)).find(item => item.id === custom.agentId);
  const agent = await find();
  assert.equal(agent?.check, "'/opt/Tool Box/demo' --version");
  assert.deepEqual(agent?.args, ["--profile", "test"]);
  assert.equal(agent?.installCommand, "install-demo");
  assert.equal((await plugins.listAgents()).some(item => item.id === custom.agentId), false);
  custom.name = "Changed";
  custom.enabled = false;
  assert.equal((await find())?.name, "Changed");
  assert.equal((await find())?.enabled, false);
  device.agentSettings = [];
  assert.equal(await find(), undefined);
});
