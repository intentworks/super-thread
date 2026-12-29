import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { businessData, fingerprint, serverSnapshot, type Envelope } from "../src/main/application/server-data";
import { DatabaseSync } from "node:sqlite";
import { emptySnapshot } from "../src/shared/domain";
import { dueToday, routeExecution } from "../src/server/autonomous-execution";
import { AutonomousService } from "../src/server/autonomous-service";
import { ServerService } from "../src/server/service";
import { gate } from "../tools/formal/fixture";

test("daily schedules catch up once in their configured time zone", () => {
  assert.equal(dueToday(new Date("2026-12-29T15:30:00Z"), "22:00", "Asia/Shanghai"), "2026-12-29");
  assert.equal(dueToday(new Date("2026-12-29T12:00:00Z"), "22:00", "Asia/Shanghai"), undefined);
  assert.equal(dueToday(new Date("2026-12-29T15:30:00Z"), "22:00", "Asia/Shanghai", "2026-12-29"), undefined);
});

test("execution routing uses the Server Device locally and rejects an unmapped local target", async () => {
  const seen: string[] = [];
  const execute = async (route: { deviceId?: string }, _prompt: string, _signal: AbortSignal) => {
    seen.push(route.deviceId ?? "missing");
    return { stdout: "done", stderr: "", exitCode: 0 };
  };
  const controller = new AbortController();
  const sameDevice = { id: "ws", projectId: "p", workThreadId: "t", deviceId: "server", path: "/repo", transport: "ssh" as const, host: "server" };
  await routeExecution("server", sameDevice, "task", controller.signal, execute as never);
  assert.deepEqual(seen, ["server"]);
  assert.throws(() => routeExecution("server", { ...sameDevice, deviceId: "other", transport: "local", host: undefined }, "task", controller.signal, execute as never), /SSH route/);
  assert.throws(() => routeExecution(undefined, sameDevice, "task", controller.signal, execute as never), /identity/);
});

test("Run now shares a persistent Codex daemon thread in the selected workspace locally and over SSH", {
  skip: process.platform === "win32", timeout: 10000,
}, async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "st-run 'now-")));
  const previous = { PATH: process.env.PATH, SHELL: process.env.SHELL };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  // Resolve only the fixtures, even if the developer has real SSH and Codex installations.
  process.env.PATH = root;
  process.env.SHELL = join(root, "shell");
  writeFileSync(process.env.SHELL, '#!/bin/sh\necho "Login banner"\nexec /bin/sh -c "$2"\n', { mode: 0o700 });
  writeFileSync(join(root, "ssh"), `#!/bin/sh
while [ "$1" != "--" ] && [ "$#" -gt 0 ]; do
  if [ "$1" = "-R" ]; then export TASK_FORWARD="$2"; fi
  shift
done
[ "$2" = "worker" ] || exit 1
export VIA_SSH=yes
exec /bin/sh -c "$3"
`, { mode: 0o700 });
  writeFileSync(join(root, "codex"), `#!/bin/sh
if [ "$*" = "app-server daemon start" ]; then
  printf '%s\\n' "$VIA_SSH" "$PWD" > invocation
  exit 0
fi
[ "$*" = "app-server proxy" ] || exit 1
exec "${process.execPath}" "${join(process.cwd(), "tests/fixtures/task-codex-proxy.cjs")}"
`, { mode: 0o700 });

  const prompt = "Work Thread: team's task\nKeep $HOME and `quotes` literal.";
  for (const deviceId of ["server", "worker"]) {
    const route = { id: "ws", projectId: "p", workThreadId: "t", deviceId, path: root,
      transport: "ssh" as const, host: deviceId };
    const seen: string[] = [];
    const result = await routeExecution("server", route, prompt, AbortSignal.timeout(4000), undefined, (id, msg) => seen.push(msg ?? id), "Task title");
    assert.deepEqual(seen, ["task-session", "Running a command", "fixture result"]);
    assert.equal(result.stdout, "fixture result");
    const [ssh, cwd, ...frames] = readFileSync(join(root,"invocation"),"utf8").trimEnd().split("\n");
    assert.equal(ssh, deviceId === "worker" ? "yes" : "");
    assert.equal(cwd, root);
    const calls = frames.map(frame => JSON.parse(frame));
    assert.deepEqual(calls.map(m => m.method), ["initialize","initialized","thread/start","thread/name/set","turn/start", undefined]);
    const { config, ...params } = calls[2].params;
    assert.deepEqual(params, {cwd:root,ephemeral:false,sandbox:"workspace-write",approvalPolicy:"never"});
    assert.equal(config.mcp_servers.superthread.required, true);
    assert.deepEqual(calls[3].params, {threadId:"task-session",name:"Task title"});
    assert.equal(calls[4].params.input[0].text, prompt);
    assert.equal(calls[5].error.code, -32601);
    const controller = new AbortController();
    await assert.rejects(routeExecution("server",route,"cancel",controller.signal,undefined,(_id, activity) => {
      if (activity) controller.abort();
    }), /Cancelled/);
    const last = readFileSync(join(root,"invocation"),"utf8").trim().split("\n").at(-1)!;
    assert.deepEqual(JSON.parse(last), {id:"interrupt",method:"turn/interrupt",params:{threadId:"task-session",turnId:"assigned"}});
    await assert.rejects(routeExecution("server",route,"commentary",AbortSignal.timeout(4000)), /no task result/);
    await assert.rejects(routeExecution("server",route,"disconnect",AbortSignal.timeout(4000)), /Lost connection/);
    // Use the real queue and HTTP endpoint while the fixture holds the assigned turn.
    const db = new DatabaseSync(":memory:");
    const snapshot = emptySnapshot();
    const dates = { createdAt: "now", updatedAt: "now" };
    snapshot.workThreads.push({
      ...dates, id: "t", name: "Current", status: "active", pinned: false, document: "First", documentRevision: 5,
      todos: [{ ...dates, id: "open", title: "Check" }, { ...dates, id: "done", title: "Draft", completedAt: "now" }],
      autonomousExecution: { enabled: true, workspaceId: route.id, dailyTime: "22:00", timeZone: "UTC" },
    });
    const data = businessData(snapshot);
    data.links.push(route);
    const service = new AutonomousService(db, () => ({ data, serverDeviceId: "server" }));
    try {
      const queue = queuedBoard();
      queue.tasks[0]!.title = "Hold";
      service.replaceBoards([queue]);
      service.run("t");
      for (let i = 0; !service.activity("t")?.messages.length && i < 150; i++)
        await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(service.boards()[0]?.runs[0]?.codexSessionId, "task-session");
      const [, , ...messages] = readFileSync(join(root, "invocation"), "utf8").trimEnd().split("\n");
      const requests = messages.map(frame => JSON.parse(frame));
      const mcp = requests[2].params.config.mcp_servers.superthread;
      assert.equal(mcp.required, true);
      assert.equal(requests[4].params.input[0].text, "# Hold");
      assert.ok(!JSON.stringify(requests).includes("First"));
      const url = new URL(mcp.url);
      if (deviceId === "worker") {
        const forward = readFileSync(join(root, "forward"), "utf8").split(":");
        assert.deepEqual(forward.slice(0, 3), ["127.0.0.1", url.port, "127.0.0.1"]);
        url.port = forward[3]!;
      }
      const rpc = (method: string, params: object, headers = mcp.http_headers) =>
        fetch(url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const call = async (name: string, args = {}) => {
        const { result } = await (await rpc("tools/call", { name, arguments: args })).json();
        return { data: JSON.parse(result.content[0].text), error: result.isError };
      };
      assert.equal((await rpc("tools/list", {}, {})).status, 401);
      assert.equal((await rpc("tools/list", {}, config.mcp_servers.superthread.http_headers)).status, 401);
      const hello = await (await rpc("initialize", { protocolVersion: "2025-06-18" })).json();
      assert.equal(hello.result.serverInfo.name, "superthread");
      const list = await (await rpc("tools/list", {})).json();
      assert.deepEqual(list.result.tools.map((tool: {name: string}) => tool.name),
        ["get_current_work_thread", "read_document", "list_todos"]);
      assert.deepEqual((await call("get_current_work_thread")).data, { workThreadId: "t", name: "Current", status: "active" });
      assert.equal((await call("read_document")).data.markdown, "First");
      data.workThreads[0]!.document = "Revised";
      data.workThreads[0]!.documentRevision = 6;
      assert.equal((await call("read_document", { revision: 5 })).error, true);
      assert.equal((await call("read_document")).data.markdown, "Revised");
      assert.equal((await call("list_todos", { limit: 1 })).data.nextOffset, 1);
      assert.equal((await call("list_todos", { offset: 1 })).data.todos[0].done, true);
      assert.equal((await call("list_todos", { state: "open" })).data.total, 1);
      for (const tool of ["read_document", "list_todos", "get_current_work_thread"])
        assert.equal((await call(tool, { workThreadId: "other" })).error, true);
      for (const tool of ["update_document", "list_work_threads", "create_work_threads"])
        assert.equal((await call(tool)).error, true);
      await service.cancel("t");
      await assert.rejects(call("read_document"));
    } finally {
      service.close();
      db.close();
    }
  }
});

function queuedBoard() {
  return { workThreadId: "t", revision: 2, runs: [], tasks: [{
    id: "one", version: 2, status: "queued" as const, title: "Assigned task",
    description: "", acceptance: "", createdAt: "now", updatedAt: "now",
  }] };
}

test("server claims one run, exposes status, and persists failure after cancellation", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-autonomous-"));
  const pending = gate();
  let executions = 0;
  let receivedDevice = "";
  const snapshot = emptySnapshot();
  snapshot.projects.push({ id: "p", code: "p", name: "Project", createdAt: "now", updatedAt: "now" });
  snapshot.workThreads.push({
    id: "t", name: "Thread", status: "active", pinned: false, document: "Do the task", documentRevision: 4,
    autonomousExecution: { enabled: true, workspaceId: "ws", dailyTime: "22:00", timeZone: "Asia/Shanghai" },
    createdAt: "now", updatedAt: "now",
  });
  snapshot.workspaces.push({
    id: "ws", name: "Workspace", workThreadId: "t", projectId: "p", deviceId: "server-device", checkoutId: "c",
    kind: "main", path: "/repo", branch: "main", baseBranch: "main", status: "ready", createdAt: "now", updatedAt: "now",
  });
  snapshot.connections.push({ deviceId: "server-device", transport: "local", config: {} });
  let now = new Date("2026-12-29T13:00:00Z");
  const openServer = () => new ServerService(root, () => ({ check: async () => "fixture", reply: async () => "" }), () => now, async (deviceId, route, _prompt, signal) => {
    executions++;
    receivedDevice = `${deviceId}:${route.deviceId}`;
    await new Promise<void>((resolve, reject) => {
      pending.waiting.then(resolve);
      signal.addEventListener("abort", () => reject(new Error("Cancelled")), { once: true });
    });
    return { stdout: "completed", stderr: "", exitCode: 0 };
  });
  let server = openServer();
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  const envelope: Envelope = { version: 1, owner: "00000000-0000-4000-8000-000000000001", generation: "00000000-0000-4000-8000-000000000002", operation: { action: "upload", transfer: { taskBoards: [queuedBoard()], data: businessData(snapshot), agent: { state: { version: 1, enabled: false, items: [], forgotten: [], threads: {} }, preferences: { text: "", language: "en" } }, zone: "Asia/Shanghai" } } };
  await server.request(envelope);
  await server.request({ ...envelope, operation: { action: "activate" } });
  const started = await server.request({ ...envelope, operation: { action: "run-queue", workThreadId: "t", serverDeviceId: "server-device" } });
  const runId = started.autonomousRuns?.[0]?.id;
  assert.ok(runId);
  assert.equal(receivedDevice, "server-device:server-device");
  await server.request({ ...envelope, operation: { action: "run-queue", workThreadId: "t", serverDeviceId: "server-device" } });
  assert.equal(executions, 1);
  await assert.rejects(server.request({ ...envelope, operation: { action: "run-queue", workThreadId: "t", serverDeviceId: "other-device" } }), /identity does not match/);
  const status = await server.request({ ...envelope, operation: { action: "status" } });
  assert.equal(status.autonomousRuns?.[0]?.status, "running");
  assert.equal(status.autonomousRuns?.[0]?.documentRevision, 4);
  await server.request({ ...envelope, operation: { action: "cancel-thread", workThreadId: "t" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(server ? (await server.request({ ...envelope, operation: { action: "status" } })).autonomousRuns?.[0]?.status : "", "cancelled");
  server.close();
  now = new Date("2026-12-29T13:01:00Z");
  server = openServer();
  const board = (await server.request({ ...envelope, operation: { action: "tasks", input: {action: "list", workThreadId: "t"} } })).board!;
  await server.request({ ...envelope, operation: { action: "tasks", input: { action: "retry", workThreadId: "t", id: "one", revision: board.revision } } });
  const afterRestart = await server.request({ ...envelope, operation: { action: "run-queue", workThreadId: "t" } });
  assert.equal(afterRestart.autonomousRuns?.[0]?.status, "running");
  assert.equal(executions, 2);
  await server.request({ ...envelope, operation: { action: "cancel-thread", workThreadId: "t" } });
  await new Promise((resolve) => setImmediate(resolve));
});

test("scheduled runs catch up after activation and do not repeat after restart on the same day", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-autonomous-schedule-"));
  const snapshot = emptySnapshot();
  snapshot.projects.push({ id: "p", code: "p", name: "Project", createdAt: "now", updatedAt: "now" });
  snapshot.workThreads.push({ id: "t", name: "Thread", status: "pending", pinned: false, document: "Task",
    autonomousExecution: { enabled: true, workspaceId: "ws", dailyTime: "22:00", timeZone: "Asia/Shanghai" }, createdAt: "now", updatedAt: "now" });
  snapshot.workspaces.push({ id: "ws", name: "Workspace", workThreadId: "t", projectId: "p", deviceId: "server", checkoutId: "c",
    kind: "main", path: "/repo", branch: "main", baseBranch: "main", status: "ready", createdAt: "now", updatedAt: "now" });
  snapshot.connections.push({ deviceId: "server", transport: "local", config: {} });
  let executions = 0;
  const open = () => new ServerService(root, () => ({ check: async () => "fixture", reply: async () => "" }),
    () => new Date("2026-12-29T15:30:00Z"), async () => {
      executions++;
      return { stdout: "Completed scheduled work.", stderr: "", exitCode: 0 };
    });
  let server = open();
  t.after(() => { server.close(); rmSync(root, { recursive: true, force: true }); });
  const envelope: Envelope = { version: 1, owner: "00000000-0000-4000-8000-000000000003", generation: "00000000-0000-4000-8000-000000000004",
    operation: { action: "upload", transfer: { taskBoards: [queuedBoard()], data: businessData(snapshot), agent: { state: { version: 1, enabled: false, items: [], forgotten: [], threads: {} },
      preferences: { text: "", language: "en" } }, zone: "Asia/Shanghai", serverDeviceId: "server" } } };
  await server.request(envelope);
  await server.request({ ...envelope, operation: { action: "activate" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(executions, 1);
  assert.equal((await server.request({ ...envelope, operation: { action: "status" } })).autonomousRuns?.[0]?.status, "succeeded");
  server.close();
  server = open();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(executions, 1);
  assert.equal((await server.request({ ...envelope, operation: { action: "status" } })).autonomousRuns?.[0]?.summary, "Completed scheduled work.");
});

test("Server startup marks interrupted runs retryable", (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-autonomous-restart-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const db = new DatabaseSync(join(root, "work.sqlite"));
  db.exec("CREATE TABLE autonomous_runs (id TEXT PRIMARY KEY, work_thread_id TEXT NOT NULL, status TEXT NOT NULL, trigger TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT, summary TEXT, error TEXT, scheduled_day TEXT)");
  db.prepare("INSERT INTO autonomous_runs VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL)").run("run", "thread", "running", "scheduled", "2026-12-29T14:00:00.000Z");
  const service = new AutonomousService(db, () => undefined, () => new Date("2026-12-29T15:00:00Z"));
  assert.equal(service.list("thread")[0]?.status, "failed");
  assert.match(service.list("thread")[0]?.error ?? "", /Server restarted/);
  service.close();
  db.close();
});

test("Run now succeeds when the dialog first commits its unsaved autonomy settings", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-autonomous-save-run-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const snapshot = emptySnapshot();
  snapshot.projects.push({ id: "p", code: "p", name: "Project", createdAt: "now", updatedAt: "now" });
  snapshot.workThreads.push({ id: "t", name: "Thread", status: "active", pinned: false, document: "Task", createdAt: "now", updatedAt: "now" });
  snapshot.workspaces.push({ id: "ws", name: "Workspace", workThreadId: "t", projectId: "p", deviceId: "server", checkoutId: "c",
    kind: "main", path: "/repo", branch: "main", baseBranch: "main", status: "ready", createdAt: "now", updatedAt: "now" });
  snapshot.connections.push({ deviceId: "server", transport: "local", config: {} });
  let executions = 0;
  const server = new ServerService(root, () => ({ check: async () => "fixture", reply: async () => "" }), () => new Date("2026-12-29T12:00:00Z"), async () => {
    executions++;
    return { stdout: "done", stderr: "", exitCode: 0 };
  });
  t.after(() => server.close());
  const envelope: Envelope = { version: 1, owner: "00000000-0000-4000-8000-000000000020", generation: "00000000-0000-4000-8000-000000000021",
    operation: { action: "upload", transfer: { taskBoards: [queuedBoard()], data: businessData(snapshot), agent: { state: { version: 1, enabled: false, items: [], forgotten: [], threads: {} },
      preferences: { text: "", language: "en" } }, zone: "UTC", serverDeviceId: "server" } } };
  await server.request(envelope);
  await server.request({ ...envelope, operation: { action: "activate" } });
  const base = businessData(snapshot);
  snapshot.workThreads[0]!.autonomousExecution = { enabled: true, workspaceId: "ws", dailyTime: "22:00", timeZone: "UTC" };
  const next = businessData(snapshot);
  await server.request({ ...envelope, operation: { action: "commit", base: fingerprint(base), data: next } });
  const started = await server.request({ ...envelope, operation: { action: "run-queue", workThreadId: "t", serverDeviceId: "server" } });
  assert.equal(started.autonomousRuns?.[0]?.workThreadId, "t");
  assert.equal(executions, 1);
});

test("Server upgrades persisted schema 22 data before status and Assistant startup", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "st-server-schema-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const snapshot = emptySnapshot();
  const data = businessData(snapshot);
  const legacy = { ...data, schemaVersion: data.schemaVersion - 1 };
  assert.equal(serverSnapshot(legacy).schemaVersion, snapshot.schemaVersion);
  const db = new DatabaseSync(join(root, "work.sqlite"));
  db.exec("CREATE TABLE state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  db.prepare("INSERT INTO state VALUES (?, ?)").run("dataset", JSON.stringify({
    data: legacy,
    agent: { state: { version: 1, enabled: false, items: [], forgotten: [], threads: {} }, preferences: { text: "", language: "en" } },
    zone: "UTC", owner: "00000000-0000-4000-8000-000000000010", generation: "00000000-0000-4000-8000-000000000011", mode: "active",
  }));
  db.close();
  const server = new ServerService(root, () => ({ check: async () => "fixture", reply: async () => "" }));
  t.after(() => server.close());
  const result = await server.request({
    version: 1, owner: "00000000-0000-4000-8000-000000000010", generation: "00000000-0000-4000-8000-000000000011",
    operation: { action: "status" },
  });
  assert.ok(result.digest);
  assert.match(result.serverBundleDigest ?? "", /^[a-f0-9]{64}$/);
  const check = new DatabaseSync(join(root, "work.sqlite"), { readOnly: true });
  const row = check.prepare("SELECT value FROM state WHERE key='dataset'").get() as { value: string };
  assert.equal(JSON.parse(row.value).data.schemaVersion, snapshot.schemaVersion);
  check.close();
});

test("ST-11 concurrent tasks only read their own live thread after binding and lose access on completion", async () => {
  const db = new DatabaseSync(":memory:");
  const snapshot = emptySnapshot();
  for (const id of ["a", "b"]) {
    snapshot.workThreads.push({
      id, name: id, status: "active", document: "Notes " + id, pinned: false, createdAt: "now", updatedAt: "now",
      autonomousExecution: { enabled: true, workspaceId: id, dailyTime: "12:00", timeZone: "UTC" },
    });
  }
  const data = businessData(snapshot);
  const boards = data.workThreads.map(({ id }) => {
    data.links.push({ id, workThreadId: id, deviceId: "server", projectId: "p", path: "/same" });
    return { ...queuedBoard(), workThreadId: id };
  });
  const wait = gate();
  const reads = new Map<string, () => string | undefined>();
  const service = new AutonomousService(db, () => ({ data, serverDeviceId: "server" }), undefined,
    async (_, route, _prompt, signal, observe, _title, current) => {
      assert.equal(current(), undefined);
      observe("session-" + route.id);
      reads.set(route.id, () => current()?.document);
      await Promise.race([wait.waiting, new Promise(resolve => signal.addEventListener("abort", resolve))]);
      return { stdout: "Done" };
    });
  try {
    service.replaceBoards(boards);
    service.run("a");
    service.run("b");
    assert.equal(reads.get("a")!(), "Notes a");
    assert.equal(reads.get("b")!(), "Notes b");
    const closing = service.cancel("a");
    assert.equal(reads.get("a")!(), undefined);
    await closing;
    assert.equal(reads.get("b")!(), "Notes b");
    wait.release();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads.get("b")!(), undefined);
    assert.deepEqual(service.boards().map(b => b.tasks[0]?.status).sort(), ["cancelled", "completed"]);
  } finally {
    wait.release();
    service.close();
    db.close();
  }
});
