import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { PluginStore, readBundle } from "../src/main/plugins/plugin-store";
import { PluginData } from "../src/main/plugins/plugin-data";
import { pluginRequest, requestSchema } from "../src/main/plugins/plugin-http";
import { pageManifestSchema } from "../src/shared/plugins/manifest";
import { BinaryProcessRunner } from "../src/main/runtime/binary-command-runner";
import { remoteFileHelper, WorkspaceFileRuntime } from "../src/main/runtime/workspace-file-runtime";

const fixture = {
  id: "example.test-page", name: "Test page", apiVersion: 2, version: "1.0.0",
  main: "index.html", display: "tab", permissions: ["network", "storage"],
  network: { origins: ["https://example.test/"] },
  env: [{ key: "API_KEY", label: "API key", secret: true }]
};

async function temporary(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "plugin-v2-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  return root;
}

test("v2 install copies confirmed static assets, rejects links and detects modified copies", async t => {
  const root = await temporary(t);
  const folder = join(root, "bundle");
  await mkdir(folder);
  await writeFile(join(folder, "manifest.json"), JSON.stringify(fixture));
  await writeFile(join(folder, "index.html"), "<script src='index.js'></script>");
  await writeFile(join(folder, "index.js"), "console.log('fixture')");
  const bundle = await readBundle(folder);
  assert.equal(bundle.manifest.apiVersion, 2);
  assert.equal("assets" in bundle && bundle.assets.size, 2);
  assert.equal(pageManifestSchema.safeParse({ ...fixture, main: "../index.html" }).success, false);
  assert.equal(pageManifestSchema.safeParse({ ...fixture, network: { origins: ["http://localhost"] } }).success, false);
  const store = new PluginStore(root);
  const installed = await store.stage(bundle, true);
  await store.save([installed]);
  assert.deepEqual((await store.bundle(installed)).manifest, bundle.manifest);
  await writeFile(join(root, "plugins", installed.revision, "index.js"), "modified");
  await assert.rejects(store.bundle(installed), /changed/);
  await symlink(join(folder, "index.js"), join(folder, "alias.js"));
  await assert.rejects(readBundle(folder));
});

test("configuration isolates secrets and storage, and reinstalls require a retained-data decision", async t => {
  const root = await temporary(t);
  const plugin = pageManifestSchema.parse(fixture);
  const store = new PluginData(root, {
    isEncryptionAvailable: () => true,
    encryptString: value => Buffer.from(value).reverse(),
    decryptString: value => Buffer.from(value).reverse().toString()
  });
  await store.configure(plugin, { origins: ["http://localhost:8080"], values: [
    { key: "API_KEY", secret: false, value: "sample-token" }, { key: "PROJECT", secret: false, value: "test" }
  ] });
  assert.equal((await store.environment(plugin)).values.API_KEY, "sample-token");
  assert.equal((await store.environment({ ...plugin, id: "another" })).values.API_KEY, undefined);
  assert.equal((await store.configuration(plugin.id)).values.find(item => item.key === "API_KEY")?.value, undefined);
  assert.doesNotMatch(await readFile(join(root, plugin.id + ".json"), "utf8"), /sample-token/);
  const signal = new AbortController().signal;
  await Promise.all([store.write(plugin.id, "a", 1, signal), store.write(plugin.id, "b", true, signal)]);
  assert.deepEqual(await store.keys(plugin.id), ["a", "b"]);
  await store.retain(plugin.id, false);
  await assert.rejects(store.environment(plugin), /Restore or discard/);
  await store.restore(plugin.id, true);
  assert.equal((await store.environment(plugin)).values.API_KEY, undefined);
  assert.deepEqual(await store.keys(plugin.id), ["a", "b"]);
  await store.retain(plugin.id, true);
  assert.deepEqual(await store.keys(plugin.id), []);
});

test("HTTP uses approved origins and keeps redirect responses from forwarding authentication", async t => {
  let hits = 0;
  const server = createServer((req, res) => {
    hits++;
    if (req.url === "/redirect") res.writeHead(302, { location: "/target" }).end();
    else res.writeHead(200, { "set-cookie": "private=value" }).end(req.headers.authorization ?? "missing");
  });
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  const signal = new AbortController().signal;
  const request = (path: string, allowed: string[]) => pluginRequest(requestSchema.parse({
    url: origin + path, headers: { Authorization: "Bearer test" }
  }), new Set(allowed), signal);
  await assert.rejects(request("/", []), /not authorized/);
  assert.equal(hits, 0);
  const result = await request("/", [origin]);
  assert.equal(Buffer.from(result.body).toString(), "Bearer test");
  assert.equal(result.headers["set-cookie"], undefined);
  await assert.rejects(request("/redirect", [origin]), /Redirect/);
  assert.equal(hits, 2);
});

test("plugin file operations create and replace binary files locally and via the SSH helper", async t => {
  const root = await temporary(t);
  const runner = new BinaryProcessRunner();
  const signal = new AbortController().signal;
  const runtimes = [
    new WorkspaceFileRuntime(root, { deviceId: "local", transport: "local", config: {} }),
    new WorkspaceFileRuntime(root, { deviceId: "remote", transport: "ssh", config: { host: "test" } }, {
      run: async (_program, _args, options) => runner.run("python3", ["-c", remoteFileHelper], options),
      stream: runner.stream.bind(runner)
    })
  ];
  for (const [index, runtime] of runtimes.entries()) {
    const path = `binary-${index}.bin`;
    const initial = await runtime.pluginFile("version", path, signal);
    assert.equal(initial, null);
    const data = Buffer.from([0, 128, 255]).toString("base64");
    const version = await runtime.pluginFile("write", path, signal, { version: null, data });
    assert.equal(typeof version, "string");
    assert.deepEqual(await runtime.pluginFile("read", path, signal), { data, version });
    await assert.rejects(runtime.pluginFile("write", path, signal, { version: null, data }), /changed/);
    await runtime.pluginFile("write", path, signal, { version: version as string, data: "" });
    assert.equal((await readFile(join(root, path))).length, 0);
    await symlink(join(root, path), join(root, path + ".link"));
    await assert.rejects(runtime.pluginFile("write", path + ".link", signal, { version: null, data }), /regular files/);
    await assert.rejects(runtime.pluginFile("read", "../outside", signal), /Invalid workspace path/);
  }
});
