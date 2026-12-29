import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import { DeviceService } from "../src/main/application/device-service";
import { TerminalSessionService } from "../src/main/application/terminal-session-service";
import { WorkThreadLifecycleService } from "../src/main/application/work-thread-lifecycle-service";
import type { RecordStore } from "../src/main/application/records";
import { ProjectService } from "../src/main/application/project-service";
import { ThreadContentService } from "../src/main/application/thread-content-service";
import { FilePreviewTabs } from "../plugins/official/file-preview/main/file-preview-tabs";
import { WorkspaceTabService, nextTabOrder, removeWorkspaceTabs } from "../src/main/application/workspace-tab-service";
import { WorkspacePublishingService } from "../src/main/application/workspace-publishing-service";
import { JsonStore } from "../src/main/persistence/json-store";
import type { Session, SshTunnelConfig, SshTunnelRuntime, Workspace } from "../src/shared/domain";
import type { CreateWorkspaceMergeRequestInput } from "../src/shared/merge-request";

const dates = { createdAt: "2026-12-01", updatedAt: "2026-12-01" };
const workspace: Workspace = {
  ...dates, id: "ws", name: "Demo", workThreadId: "thread", projectId: "project", checkoutId: "checkout",
  deviceId: "mac", path: "/code", branch: "feature", baseBranch: "main", status: "ready", kind: "main"
};

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "st-services-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new JsonStore(join(root, "state.json"));
  await store.load();
  await store.update(draft => {
    draft.devices.push({ ...dates, id: "mac", type: "local", name: "Mac", status: "online" });
    draft.connections.push({ deviceId: "mac", transport: "local", config: {} });
    draft.projects.push({ ...dates, id: "project", code: "demo", name: "Demo" });
    draft.checkouts.push({ ...dates, id: "checkout", projectId: "project", deviceId: "mac", path: "/code", isGit: true });
    draft.workThreads.push({ ...dates, id: "thread", name: "Thread", status: "active", pinned: false });
    draft.workspaces.push({ ...workspace });
  });
  return store;
}

test("project import rechecks uniqueness after I/O and emits only for committed changes", async t => {
  const store = await fixture(t);
  let changes = 0;
  const projects = new ProjectService(store, (device, connection) => ({
    async inspect(root) {
      assert.equal(device.id, connection.deviceId);
      await store.update(draft => { draft.projects[0]!.code = "reserved"; });
      return { root, name: "New" };
    },
    async clone() { throw new Error("Unexpected clone"); }
  }), () => changes++);
  const input = { mode: "import" as const, deviceId: "mac", path: "/new", projectCode: "reserved" };
  await assert.rejects(projects.addProject(input), /code/i);
  assert.equal(store.snapshot().checkouts.length, 1);
  const { projectId, checkoutId } = await projects.addProject({ ...input, projectCode: "unique" });
  assert.equal(store.snapshot().checkouts.find(c => c.id === checkoutId)?.projectId, projectId);
  assert.equal(changes, 1);
});

test("editor and MCP edits share revisions and recheck authorization inside the transaction", async t => {
  const store = await fixture(t);
  let changes = 0;
  const content = new ThreadContentService(store, () => changes++);
  const save = content.saveWorkThreadDocument({ id: "thread", baseRevision: 0, content: "Local" });
  const append = content.editDocument("thread", 0, { kind: "append", markdown: "External" }, () => true);
  await Promise.all([save, content.createTodo({ workThreadId: "thread", title: "Keep" })]);
  assert.deepEqual(await append, { status: "conflict", content: "Local", revision: 1 });
  let valid = true;
  const expired = content.editDocument("thread", 1, { kind: "append", markdown: "Expired" }, () => valid);
  valid = false;
  await assert.rejects(expired, /expired/);
  await content.editDocument("thread", 1, { kind: "append", markdown: "External" }, () => true);
  assert.deepEqual(content.readDocument("thread"), { name: "Thread", content: "Local\n\nExternal", revision: 2 });
  assert.equal(store.snapshot().workThreads[0]?.todos?.[0]?.title, "Keep");
  assert.equal(changes, 3);
});

test("tab creation uses the latest thread state and all tab kinds share ordering and cleanup", async t => {
  const store = await fixture(t);
  let changes = 0;
  const tabs = new WorkspaceTabService(store, (draft, id) => {
    if (draft.workThreads.find(thread => thread.id === id)?.status !== "active") throw new Error("inactive");
  }, () => changes++);
  const previews = new FilePreviewTabs(store, {
    assertCanOpenWorkspaceTab: (draft, id) => tabs.assertCanOpen(draft, id),
    async browseWorkspaceFiles({ path }) {
      if (path === "late.md") await store.update(draft => { draft.workThreads[0]!.status = "pending"; });
      return { kind: "file", name: path, path, fileType: "markdown" };
    },
    emit() { changes++; return true; }
  });
  await store.update(draft => {
    draft.sessions.push({ ...dates, id: "pty", name: "Shell", workspaceId: "ws", shell: "sh", order: 2, status: "exited" });
    draft.workspaces.push({ ...workspace, id: "other", workThreadId: undefined });
  });
  const other = await tabs.createBrowser({ workspaceId: "other" });
  const browser = await tabs.createBrowser({ workspaceId: "ws" });
  const preview = await previews.open({ workspaceId: "ws", path: "ok.md" });
  const plugin = await tabs.openPluginTab("ws", "example.tool");
  assert.equal((await tabs.openPluginTab("ws", "example.tool")).id, plugin.id);
  assert.deepEqual([other.order, browser.order, preview.order, plugin.order, nextTabOrder(store.snapshot(), "ws")], [0, 3, 4, 5, 6]);
  await tabs.reorderWorkspaceTabs({ workspaceId: "ws", tabIds: [plugin.id, "pty", browser.id, preview.id] });
  assert.equal(store.snapshot().pluginTabs?.find(tab => tab.id === plugin.id)?.order, 0);
  await assert.rejects(previews.open({ workspaceId: "ws", path: "late.md" }), /inactive/);
  await assert.rejects(tabs.createBrowser({ workspaceId: "ws" }), /inactive/);
  assert.equal(changes, 6);
  await store.update(draft => removeWorkspaceTabs(draft, "ws"));
  assert.deepEqual(store.snapshot().browserTabs, [other]);
  assert.deepEqual(store.snapshot().pluginTabs, []);
  assert.equal(nextTabOrder(store.snapshot(), "ws"), 0);
});

test("publishing locks the checkout on one device, then releases it even when inspection fails", async t => {
  const store = await fixture(t);
  const stages: string[] = [];
  const publishing = new WorkspacePublishingService({
    snapshot: () => store.snapshot(),
    runtime: () => ({
      async prepare() { return { state: "unavailable", reason: "Branch changed" }; },
      async push() { throw new Error("Unexpected push"); }
    }),
    assertCanPublish: () => {}, hostingChanged: () => {},
    operationChanged(operation) { stages.push(operation.stage); }
  });
  const input: CreateWorkspaceMergeRequestInput = {
    workspaceId: "ws", title: "Demo", description: "",
    context: {
      branch: "feature", targetBranch: "main", remoteUrl: "https://github.com/org/demo.git", headCommit: "a".repeat(40),
      provider: "github", connectionId: "id", connectionVersion: "1", repository: "org/demo", defaultTitle: "Demo",
      hasUncommittedChanges: false, remote: { host: "github.com", hostname: "github.com", path: "org/demo", transport: "https",
        suggestedBaseUrl: "https://github.com", suggestedProvider: "github" }
    }
  };
  const pending = publishing.createWorkspaceMergeRequest(input);
  assert.equal(publishing.createWorkspaceMergeRequest(input), pending);
  assert.throws(() => publishing.assertWorkspaceNotPublishing({ ...workspace, id: "shared" }), /Wait for push/);
  publishing.assertWorkspaceNotPublishing({ ...workspace, deviceId: "remote" });
  await assert.rejects(pending, /Branch changed/);
  publishing.assertWorkspaceNotPublishing(workspace);
  assert.deepEqual(stages, ["checking", "failed"]);
});

test("devices reserve managed document ports outside saved tunnels and reconnect only with a window", async t => {
  const store = await fixture(t);
  let managed = new Map<string, SshTunnelConfig>();
  let reconnects = 0;
  let notify!: () => void;
  let statuses: SshTunnelRuntime[] = [];
  const devices = new DeviceService(store, {
    tunnels: {
      onChanged(callback) { notify = callback; },
      statuses: () => statuses,
      sync(_connections, tunnels) { managed = new Map(tunnels); },
      reconnectAll() { reconnects++; }, setReconnectEnabled() {}, stop() {}
    },
    runner: () => ({ async run() { return { stdout: "", stderr: "", exitCode: 0 }; } }),
    directory() { throw new Error("Unexpected directory lookup"); },
    documentPort: () => 38900, tunnelsChanged() {}, changed() {}
  });
  await devices.start();
  const tunnel: SshTunnelConfig = { direction: "remote-to-local", sourcePort: 47000, destinationHost: "localhost", destinationPort: 3000 };
  const id = await devices.addDevice({ name: "Lab", host: "lab.invalid", user: "me", tunnels: [tunnel], codexRecordingEnabled: false });
  const remote = store.snapshot().devices.find(device => device.id === id)!;
  assert.equal(devices.documentPort(remote), 47001);
  assert.equal(managed.get(id)?.destinationPort, 38900);
  statuses = [{ deviceId: id, managed: "codex-document", status: "active", tunnel: { ...managed.get(id)!, sourcePort: 37929 } }];
  notify();
  assert.equal(devices.documentPort(remote), 37929);
  await devices.start();
  assert.equal(managed.get(id)?.sourcePort, 37929);
  assert.deepEqual(store.snapshot().connections.find(item => item.deviceId === id)?.config.tunnels, [tunnel]);
  devices.setWindowOpen(false);
  devices.reconnectTunnels();
  assert.equal(reconnects, 0);
  devices.setWindowOpen(true);
  devices.reconnectTunnels();
  assert.equal(reconnects, 1);
  await devices.deleteDevice(id);
  assert.equal(devices.documentPort(remote), undefined);
  assert.equal(managed.size, 0);
});

test("the bundled planning skill is checked at startup and when an offline device connects with recording off", { timeout: 5_000 }, async t => {
  const store = await fixture(t);
  const installs: string[] = [];
  let sshOnline = false;
  let notifyTunnelChanged = () => {};
  let statuses: SshTunnelRuntime[] = [];
  let notifyRemoteInstall!: () => void;
  const remoteInstall = new Promise<void>(resolve => { notifyRemoteInstall = resolve; });
  const devices = new DeviceService(store, {
    tunnels: {
      onChanged(callback) { notifyTunnelChanged = callback; },
      statuses: () => statuses,
      sync() {}, reconnectAll() {}, setReconnectEnabled() {}, stop() {}
    },
    runner: () => ({
      async run() {
        if (!sshOnline) throw new Error("Offline");
        return { stdout: "", stderr: "", exitCode: 0 };
      }
    }),
    directory() { throw new Error("Unexpected directory lookup"); },
    codexInstaller: {
      async installRecording() { throw new Error("Unexpected recording setup"); },
      async installPlanningSkill(connection) {
        installs.push(connection.deviceId);
        if (connection.transport === "ssh") notifyRemoteInstall();
      }
    },
    documentPort: () => 38900, tunnelsChanged() {}, changed() {}
  });
  await devices.start();
  assert.deepEqual(installs, ["mac"]);
  const id = await devices.addDevice({ name: "Lab", host: "lab.invalid", codexRecordingEnabled: false });
  assert.equal(store.snapshot().devices.find(device => device.id === id)?.status, "offline");
  assert.deepEqual(installs, ["mac"]);

  sshOnline = true;
  statuses = [{
    deviceId: id, managed: "codex-document", status: "active",
    tunnel: { direction: "remote-to-local", sourcePort: 47000, destinationHost: "127.0.0.1", destinationPort: 38900 }
  }];
  notifyTunnelChanged();
  await remoteInstall;
  assert.equal(store.snapshot().devices.find(device => device.id === id)?.status, "online");
  await Promise.all([devices.pingDevices(), devices.pingDevices()]);
  assert.deepEqual(installs, ["mac", id]);
});

test("workspace device initialization shares setup, waits for MCP, and retries a failed connection", { timeout: 5_000 }, async t => {
  const store = await fixture(t);
  const deviceId = "remote";
  await store.update(draft => {
    draft.devices.push({ ...dates, id: deviceId, name: "SSH", type: "remote", status: "unknown" });
    draft.connections.push({ deviceId, transport: "ssh", config: { host: "test.invalid" } });
  });
  let sshOnline = true;
  let tunnelActive = false;
  let gitTrackingSupported = true;
  let signalMcp!: () => void;
  const mcpStarted = new Promise<void>(resolve => { signalMcp = resolve; });
  const steps: string[] = [];
  const devices = new DeviceService(store, {
    tunnels: {
      sync() {}, reconnectAll() {}, setReconnectEnabled() {}, stop() {},
      statuses: () => [{
        deviceId, managed: "codex-document", status: tunnelActive ? "active" : "connecting",
        tunnel: { direction: "remote-to-local", sourcePort: 47000, destinationHost: "127.0.0.1", destinationPort: 38900 }
      }]
    },
    runner: () => ({ async run() {
      steps.push("connection");
      if (!sshOnline) throw new Error("SSH is offline");
      return { stdout: "", stderr: "", exitCode: 0 };
    } }),
    directory() { throw new Error("Unexpected directory lookup"); },
    async prepareTerminal() { steps.push("terminal"); },
    async prepareGitTracking() {
      steps.push("git-hook");
      assert.deepEqual(devices.initializationStates(store.snapshot()), [{ deviceId, status: "initializing", step: "git-hook" }]);
      if (!gitTrackingSupported) throw new Error("Git named hooks are unavailable.");
    },
    codexInstaller: {
      async installRecording() { throw new Error("Unexpected recording setup"); },
      async installPlanningSkill() { steps.push("skill"); }
    },
    async startMcp() { steps.push("mcp"); signalMcp(); },
    documentPort: () => 38900,
    tunnelsChanged() {}, changed() {}
  });
  const first = devices.initializeDevice(deviceId);
  assert.equal(devices.initializeDevice(deviceId), first);
  await mcpStarted;
  assert.deepEqual(steps, ["connection", "terminal", "git-hook", "skill", "mcp"]);
  assert.deepEqual(devices.initializationStates(store.snapshot()), [{ deviceId, status: "initializing", step: "mcp" }]);
  assert.equal(await Promise.race([first.then(() => "ready"), delay(25, "waiting")]), "waiting");
  tunnelActive = true;
  await first;
  assert.deepEqual(devices.initializationStates(store.snapshot()), [{ deviceId, status: "ready" }]);
  assert.equal(devices.initializeDevice(deviceId), first);
  tunnelActive = false;
  sshOnline = false;
  await assert.rejects(devices.initializeDevice(deviceId), /SSH is offline/);
  assert.deepEqual(devices.initializationStates(store.snapshot()), [{
    deviceId, status: "failed", step: "connection", error: "SSH is offline"
  }]);
  tunnelActive = true;
  sshOnline = true;
  await devices.initializeDevice(deviceId);
  assert.deepEqual(devices.initializationStates(store.snapshot()), [{ deviceId, status: "ready" }]);

  gitTrackingSupported = false;
  await assert.rejects(devices.initializeDevice(deviceId, "retry"), /named hooks/);
  assert.deepEqual(devices.initializationStates(store.snapshot()), [{
    deviceId, status: "failed", step: "git-hook", error: "Git named hooks are unavailable."
  }]);
  await assert.rejects(devices.initializeDevice(deviceId), /named hooks/);
  await devices.initializeDevice(deviceId, "skip");
  assert.deepEqual(devices.initializationStates(store.snapshot()), [{
    deviceId, status: "ready", gitTrackingWarning: "Git named hooks are unavailable."
  }]);
  gitTrackingSupported = true;
  await devices.initializeDevice(deviceId, "retry");
  assert.deepEqual(devices.initializationStates(store.snapshot()), [{ deviceId, status: "ready" }]);
});

function lifecycle(store: RecordStore) {
  return new WorkThreadLifecycleService(store, {
    isCreatingThread: () => false, isDeletingWorkspace: () => false, assertWorkspaceNotPublishing() {},
    async inspectWorkspaceDelete() { throw new Error("Unexpected inspection"); },
    async deleteWorkspaceForFinish() { throw new Error("Unexpected deletion"); },
    async createWorkspace() { throw new Error("Unexpected creation"); },
    runner() { throw new Error("Unexpected command"); }, changed() {}
  });
}

test("nested terminal starts hold the thread until workspace initialization settles, even after failure", async t => {
  const store = await fixture(t);
  const threads = lifecycle(store);
  await assert.rejects(threads.withThreadStart("thread", async () => {
    await threads.withThreadStart("thread", async () => {});
    await assert.rejects(threads.pendingWorkThread({ id: "thread" }), /initialization/);
    await assert.rejects(threads.finishWorkThread({ id: "thread", workspaceIds: ["ws"], forceWorkspaceIds: [] }), /initialization/);
    throw new Error("Setup failed");
  }), /Setup failed/);
  await threads.pendingWorkThread({ id: "thread" });
  await assert.rejects(threads.withThreadStart("thread", async () => {}), /Continue/);
  await threads.continueWorkThread("thread");
  assert.equal(store.snapshot().workThreads[0]?.status, "active");
});

function terminalFixture(store: RecordStore, spawn: (id: string) => void) {
  const live = new Set<string>();
  const runtime = Object.assign(new EventEmitter(), {
    has: (id: string) => live.has(id),
    async create(session: Session) { live.add(session.id); spawn(session.id); return 456; },
    kill(id: string) { live.delete(id); },
    attach: () => ({ data: "", sequence: 0 }), write() {}, resize() {},
    async inspectPrograms() { return []; }, async inspectForegroundPrograms() { return []; }
  });
  const service = new TerminalSessionService(store, runtime, {
    threads: lifecycle(store), isDeletingWorkspace: () => false, documentPort: () => undefined,
    async browseDirectory() { throw new Error("Unexpected lookup"); }, output() {}, changed() {}
  });
  return { live, runtime, service };
}

const interrupted: Session = {
  ...dates, id: "pty", workspaceId: "ws", name: "Terminal", shell: "sh", status: "running", pid: 123
};

test("startup replaces stale PIDs on pending threads, handles early exits and isolates failed restores", async t => {
  const store = await fixture(t);
  const { service, runtime, live } = terminalFixture(store, id => {
    if (id === "broken") { live.delete(id); throw new Error("Missing shell"); }
    if (id === "early") { live.delete(id); runtime.emit("exit", { sessionId: id, exitCode: 0 }); }
  });
  await store.update(draft => {
    draft.workThreads[0]!.status = "pending";
    draft.sessions.push({ ...interrupted, id: "broken" }, { ...interrupted, id: "early" }, { ...interrupted });
    service.reconcile(draft);
  });
  assert.ok(store.snapshot().sessions.every(item => !item.pid && item.exitReason === "runtime-stopped"));
  await service.restoreInterruptedSessions();
  const [broken, early, restored] = store.snapshot().sessions;
  assert.equal(broken?.restoreError, "Missing shell");
  assert.equal(early?.status, "exited");
  assert.equal(early?.exitCode, 0);
  assert.equal(restored?.pid, 456);
  assert.equal(restored?.cwd, "/code");
  assert.deepEqual([...live], ["pty"]);
  await assert.rejects(service.resumeSession("early"), /Continue/);
  await assert.rejects(service.createSession({ workspaceId: "ws" }), /Continue/);
});

test("a failed resume transaction releases the spawned PTY and allows a clean retry", async t => {
  const store = await fixture(t);
  await store.update(draft => { draft.sessions.push({ ...interrupted, status: "exited", pid: undefined }); });
  let fail = true;
  const { service, live } = terminalFixture({
    snapshot: () => store.snapshot(),
    async update(mutate) {
      if (fail) { fail = false; throw new Error("Write failed"); }
      return store.update(mutate);
    }
  }, () => {});
  await assert.rejects(service.resumeSession("pty"), /Write failed/);
  assert.equal(live.size, 0);
  assert.equal(store.snapshot().sessions[0]?.status, "restore-failed");
  await service.resumeSession("pty");
  assert.ok(live.has("pty"));
  assert.equal(store.snapshot().sessions[0]?.restoreError, undefined);
});
