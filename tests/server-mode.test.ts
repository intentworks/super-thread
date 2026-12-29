import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ServerMode } from "../src/main/application/server-mode";
import { JsonStore } from "../src/main/persistence/json-store";
import { ServerService } from "../src/server/service";
import { businessData, fingerprint, type BusinessData } from "../src/main/application/server-data";
import type { Envelope } from "../src/main/application/server-data";
import type { AssistantView } from "../src/shared/assistant";

test("server survives desktop exit, missed acknowledgements, midnight, restart and return", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-mode-"));
  const file = join(root, "cache.json");
  let now = new Date(2026, 11, 26, 23, 50);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let calls = 0;
  let failNext = false;
  const open = () =>
    new ServerService(
      root,
      () => ({
        check: async () => "fake",
        reply: async () => {
          calls++;
          if (failNext) {
            failNext = false;
            throw Error("Simulated timeout");
          }
          return JSON.stringify({
            facts: [{ scope: "thread", key: "test", text: "overnight", evidence: [0] }],
            retire: [],
          });
        },
      }),
      () => now,
    );
  let server = open();
  let lose = "activate";
  let last!: Envelope;
  const send = async (_host: string, envelope: Envelope) => {
    last = structuredClone(envelope);
    const reply = await server.request(JSON.parse(JSON.stringify(envelope)));
    if (lose === envelope.operation.action) {
      lose = "";
      throw Error("Lost response");
    }
    return reply;
  };
  let store = new JsonStore(file);
  let mode = new ServerMode(root, store, send);
  t.after(() => {
    mode.close();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  await store.load();
  await mode.initialize();
  await store.update((d) => {
    d.workThreads.push({
      id: "a",
      name: "Thread",
      pinned: false,
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });
  });
  await mode.command({ action: "upload", host: "test" });
  await assert.rejects(mode.command({ action: "activate" }), /Lost response/);
  await assert.rejects(
    store.update((d) => {
      d.workThreads[0]!.document = "stale";
    }),
    /switch/,
  );
  mode.close();
  store = new JsonStore(file);
  mode = new ServerMode(root, store, send);
  await mode.initialize();
  assert.equal((await mode.command({ action: "status" })).mode, "server");
  await mode.request({ action: "settings", enabled: true, text: "", language: "en" });
  await new Promise((resolve) => setImmediate(resolve));
  lose = "commit";
  await assert.rejects(
    store.update((d) => {
      d.workThreads[0]!.document = "Night";
      d.workThreads[0]!.documentRevision = 1;
    }),
    /Lost response/,
  );
  await mode.command({ action: "check" });
  assert.equal(store.snapshot().workThreads[0]!.document, "Night");
  mode.close();
  assert.equal(calls, 0);
  now = new Date(2026, 11, 27, 0, 0);
  t.mock.timers.tick(10 * 60 * 1000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  server.close();
  server = open();
  assert.equal(calls, 1);
  const result = await server.request({ ...last, operation: { action: "status" } });
  assert.equal(result.run?.processed, 1);
  assert.ok(result.run?.completed);
  mode = new ServerMode(root, store, send);
  await mode.initialize();
  const view = (await mode.request({ action: "status" })) as AssistantView;
  assert.equal(view.items?.[0]?.text, "overnight");
  const history = (await mode.request({ action: "extractions" })) as AssistantView;
  const id = history.extractions![0]!.id;
  const details = (await mode.request({ action: "extractions", id }) as AssistantView).extraction!;
  assert.equal(details.trigger, "automatic");
  assert.equal(details.day, "2026-12-27");
  assert.match(details.batches[0]!.records, /Night/);
  assert.deepEqual(details.changes[0]!.written, view.items);
  await mode.request({ action: "change", operation: "forget", id: view.items![0]!.id });
  await store.update((draft) => {
    draft.workThreads[0]!.document = "New evidence";
    draft.workThreads[0]!.documentRevision = 2;
  });
  failNext = true;
  now = new Date(2026, 11, 28, 0, 0);
  t.mock.timers.tick(86400000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok((await server.request({ ...last, operation: { action: "status" } })).run?.error);
  now = new Date(2026, 11, 28, 0, 5);
  t.mock.timers.tick(300000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok((await server.request({ ...last, operation: { action: "status" } })).run?.completed);
  assert.equal(calls, 3);
  assert.equal(((await mode.request({ action: "status" })) as AssistantView).items?.length, 0);
  await mode.request({ action: "settings", enabled: false, text: "", language: "en" });
  lose = "return";
  await assert.rejects(mode.command({ action: "local" }), /Lost response/);
  assert.equal((await mode.command({ action: "check" })).mode, "local");
  assert.deepEqual((await mode.request({ action: "extractions", id }) as AssistantView).extraction, details);
  assert.equal(((await mode.request({ action: "status" })) as AssistantView).items?.length, 0);
});

test("Run now updates an older Server bundle and retries the request once", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-mode-upgrade-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "server-mode.json"), JSON.stringify({
    mode: "server", owner: "00000000-0000-4000-8000-000000000001",
    generation: "00000000-0000-4000-8000-000000000002", zone: "UTC", host: "server", deviceId: "device",
  }));
  const store = new JsonStore(join(root, "cache.json"));
  await store.load();
  let calls = 0;
  let updates = 0;
  const mode = new ServerMode(root, store, undefined, async (deviceId) => {
    assert.equal(deviceId, "device");
    updates++;
  }, async (_deviceId, _host, envelope) => {
    if (envelope.operation.action !== "run-queue") throw Error("Unexpected operation.");
    calls++;
    if (calls === 1) throw Error("Unsupported operation.");
    return { autonomousRuns: [] };
  });
  t.after(() => mode.close());

  await mode.command({ action: "run-thread", workThreadId: "thread" });
  assert.equal(updates, 1);
  assert.equal(calls, 2);
});

test("Run now does not retry when updating an older Server bundle fails", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-mode-upgrade-fail-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "server-mode.json"), JSON.stringify({
    mode: "server", owner: "00000000-0000-4000-8000-000000000001",
    generation: "00000000-0000-4000-8000-000000000002", zone: "UTC", host: "server", deviceId: "device",
  }));
  const store = new JsonStore(join(root, "cache.json"));
  await store.load();
  let calls = 0;
  const mode = new ServerMode(root, store, undefined, async () => { throw Error("Deployment failed."); }, async () => {
    calls++;
    throw Error("Unsupported operation.");
  });
  t.after(() => mode.close());

  await assert.rejects(mode.command({ action: "run-thread", workThreadId: "thread" }), /Deployment failed/);
  assert.equal(calls, 1);
});

test("recovery rebases a pending save when only the Server schema advanced", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-mode-schema-pending-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new JsonStore(join(root, "cache.json"));
  await store.load();
  const snapshot = store.snapshot();
  snapshot.projects.push({ id: "project", code: "project", name: "Project", createdAt: "now", updatedAt: "now" });
  snapshot.workThreads.push({ id: "thread", name: "Thread", status: "active", pinned: false, document: "Task", createdAt: "now", updatedAt: "now" });
  snapshot.workspaces.push({ id: "workspace", name: "Workspace", projectId: "project", workThreadId: "thread", deviceId: "device",
    checkoutId: "checkout", kind: "main", path: "/repo", branch: "main", baseBranch: "main", status: "ready", createdAt: "now", updatedAt: "now" });
  snapshot.connections.push({ deviceId: "device", transport: "ssh", config: { host: "server" } });
  const cacheFile = join(root, "cache.json");
  writeFileSync(cacheFile, JSON.stringify(snapshot));
  await store.load();
  const base = businessData(store.snapshot());
  const nextSnapshot = store.snapshot();
  nextSnapshot.workThreads[0]!.autonomousExecution = { enabled: true, workspaceId: "workspace", dailyTime: "22:00", timeZone: "UTC" };
  const next = nextSnapshot;
  const oldBase = { ...base, schemaVersion: base.schemaVersion - 1 };
  writeFileSync(join(root, "server-mode.json"), JSON.stringify({
    mode: "server", owner: "00000000-0000-4000-8000-000000000031",
    generation: "00000000-0000-4000-8000-000000000032", zone: "UTC", host: "server", uploaded: 1,
  }));
  writeFileSync(join(root, "server-write.json"), JSON.stringify({ base: fingerprint(oldBase), next }));
  const remoteData: BusinessData = base;
  let committed: BusinessData | undefined;
  const mode = new ServerMode(root, store, async (_host, envelope) => {
    const operation = envelope.operation;
    if (operation.action === "status") return { digest: fingerprint(remoteData) };
    if (operation.action === "read") return { digest: fingerprint(remoteData), data: remoteData };
    if (operation.action === "commit") {
      committed = operation.data;
      return { digest: fingerprint(operation.data) };
    }
    throw Error("Unexpected operation " + operation.action);
  });
  t.after(() => mode.close());

  await mode.initialize();
  assert.equal(committed?.schemaVersion, base.schemaVersion);
  assert.equal(committed?.workThreads[0]?.autonomousExecution?.enabled, true);
  assert.equal(store.snapshot().workThreads[0]?.autonomousExecution?.enabled, true);
});

test("startup deploys a different Server bundle and verifies the installed digest", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-mode-bundle-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new JsonStore(join(root, "cache.json"));
  await store.load();
  const localDigest = "local-bundle";
  let remoteDigest = "older-bundle";
  let updates = 0;
  writeFileSync(join(root, "server-mode.json"), JSON.stringify({
    mode: "server", owner: "00000000-0000-4000-8000-000000000041",
    generation: "00000000-0000-4000-8000-000000000042", zone: "UTC", host: "server", deviceId: "device",
  }));
  const mode = new ServerMode(root, store, undefined, async () => {
    updates++;
    remoteDigest = localDigest;
  }, async (_id, _host, envelope) => ({
    digest: fingerprint(businessData(store.snapshot())),
    ...(envelope.operation.action === "status" && { serverBundleDigest: remoteDigest }),
  }), localDigest);
  t.after(() => mode.close());

  await mode.initialize();
  assert.equal(updates, 1);
  assert.equal((await mode.command({ action: "status" })).online, true);
});

test("startup skips deployment when Server and desktop bundle digests already match", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-mode-bundle-current-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new JsonStore(join(root, "cache.json"));
  await store.load();
  let updates = 0;
  writeFileSync(join(root, "server-mode.json"), JSON.stringify({
    mode: "server", owner: "00000000-0000-4000-8000-000000000061",
    generation: "00000000-0000-4000-8000-000000000062", zone: "UTC", host: "server", deviceId: "device",
  }));
  const mode = new ServerMode(root, store, undefined, async () => { updates++; }, async (_id, _host, envelope) => ({
    digest: fingerprint(businessData(store.snapshot())),
    ...(envelope.operation.action === "status" && { serverBundleDigest: "current-bundle" }),
  }), "current-bundle");
  t.after(() => mode.close());

  await mode.initialize();
  assert.equal(updates, 0);
});

test("startup remains failed when the deployed Server digest does not match", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-mode-bundle-mismatch-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new JsonStore(join(root, "cache.json"));
  await store.load();
  writeFileSync(join(root, "server-mode.json"), JSON.stringify({
    mode: "server", owner: "00000000-0000-4000-8000-000000000051",
    generation: "00000000-0000-4000-8000-000000000052", zone: "UTC", host: "server", deviceId: "device",
  }));
  const mode = new ServerMode(root, store, undefined, async () => {}, async (_id, _host, envelope) => ({
    digest: fingerprint(businessData(store.snapshot())),
    ...(envelope.operation.action === "status" && { serverBundleDigest: "older-bundle" }),
  }), "local-bundle");
  t.after(() => mode.close());

  await assert.rejects(mode.initialize(), /verification did not match/);
});

for (const diverged of [false, true]) {
  test(diverged ? "a conflicting pending edit is backed up before adopting the Server copy"
    : "a reordered Server response acknowledges a pending edit without replaying it", async (t) => {
    const root = mkdtempSync(join(tmpdir(), "st-pending-edit-"));
    const store = new JsonStore(join(root, "cache.json"));
    const server = new ServerService(root, () => ({ check: async () => "fixture", reply: async () => "" }));
    let last!: Envelope;
    let loseReply = false;
    let commits = 0;
    const mode = new ServerMode(root, store, async (_, envelope) => {
      last = envelope;
      if (envelope.operation.action === "commit") commits++;
      const reply = await server.request(envelope);
      if (loseReply && envelope.operation.action === "commit") throw Error("Lost reply");
      return reply;
    });
    t.after(() => { mode.close(); server.close(); rmSync(root, { recursive: true, force: true }); });
    await store.load();
    await mode.initialize();
    await store.update(s => s.workThreads.push({ id: "t", name: "Thread", document: "original", status: "active",
      pinned: false, createdAt: "now", updatedAt: "now" }));
    await mode.command({ action: "upload", host: "test" });
    await mode.command({ action: "activate" });
    loseReply = true;
    await assert.rejects(store.update(s => {
      s.workThreads[0]!.document = "pending edit";
      s.workThreads[0]!.documentRevision = 1;
    }), /Lost reply/);
    loseReply = false;
    const pending = join(root, "server-write.json");
    const original = JSON.parse(readFileSync(pending, "utf8"));
    const read = () => server.request({ ...last, operation: { action: "read" } });
    const remote = await read();
    const data = structuredClone(remote.data!);
    const thread = data.workThreads[0]!;
    data.workThreads[0] = Object.fromEntries(Object.entries(thread).reverse()) as typeof thread;
    if (diverged) {
      data.workThreads[0].document = "remote edit";
      data.workThreads[0].documentRevision = 2;
    }
    await server.request({ ...last, operation: { action: "commit", base: remote.digest!, data } });
    if (diverged) {
      await assert.rejects(mode.command({ action: "check" }), /pending edit and Server records differ/);
      assert.deepEqual(JSON.parse(readFileSync(pending, "utf8")), original);
      assert.equal(store.snapshot().workThreads[0]?.document, "original");
      assert.equal((await mode.command({ action: "status" })).pendingConflict, true);
      const result = await mode.command({ action: "use-server-copy" });
      assert.deepEqual(JSON.parse(readFileSync(result.pendingBackup!, "utf8")), original);
      assert.equal(store.snapshot().workThreads[0]?.document, "remote edit");
    } else {
      await mode.command({ action: "check" });
      assert.equal(store.snapshot().workThreads[0]?.document, "pending edit");
    }
    assert.equal(existsSync(pending), false);
    assert.equal(commits, 1);
    assert.equal((await read()).digest, fingerprint(data));
    await store.update(s => { s.workThreads[0]!.name = "next save"; });
    assert.equal((await read()).data?.workThreads[0]?.name, "next save");
    await mode.command({ action: "check" });
  });
}
