import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";
import type { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import type { TerminalProcessInspection } from "../src/shared/domain";
import { activeTerminalIds } from "../src/shared/terminal-activity";
import { activityEntries } from "../src/renderer/src/features/workspace/activity-entries";
import { inspectTerminalActivitySchema } from "../src/shared/contract";
import { visibleWorkspaces } from "../src/renderer/src/features/workspace/selection";

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "superthread-terminal-activity-"));
  const path = join(root, "snapshot.json");
  const store = new JsonStore(path);
  const results = new Map<string, TerminalProcessInspection>([
    ["foreground", { sessionId: "foreground", programs: ["node"] }],
    ["background", { sessionId: "background", programs: ["sleep"] }],
    ["stopped", { sessionId: "stopped", programs: ["vim"] }],
    ["idle", { sessionId: "idle", programs: [] }],
    ["remote-job", { sessionId: "remote-job", programs: ["python3"] }],
    ["unchecked", { sessionId: "unchecked", programs: [], error: "SSH timed out" }]
  ]);
  const foreground = new Map(results);
  foreground.set("background", { sessionId: "background", programs: [] });
  foreground.set("stopped", { sessionId: "stopped", programs: [] });
  const live = new Set(results.keys());
  const calls: Array<string[] | undefined> = [];
  const terminals = Object.assign(new EventEmitter(), {
    has: (id: string) => live.has(id),
    inspectPrograms: async (ids?: string[]) => {
      return [...results.values()].filter((item) => !ids || ids.includes(item.sessionId));
    },
    inspectForegroundPrograms: async (ids?: string[]) => {
      calls.push(ids);
      return [...foreground.values()].filter((item) => !ids || ids.includes(item.sessionId));
    }
  }) as unknown as TerminalRuntime;
  const service = new WorkspaceService(store, terminals);
  await service.initialize();
  await store.update((draft) => {
    draft.devices.push({ id: "ssh", name: "SSH device", type: "remote", status: "online", createdAt: "now" });
    draft.workThreads.push({ id: "thread", name: "Thread", status: "active", pinned: false, createdAt: "now", updatedAt: "now" });
    for (const [id, deviceId] of [["local-workspace", "dev_local"], ["remote-workspace", "ssh"]]) {
      draft.workspaces.push({ id: id!, name: id!, deviceId: deviceId!, projectId: "p", checkoutId: "c", workThreadId: "thread", path: root, kind: "main", branch: "", baseBranch: "", status: "ready", createdAt: "now", updatedAt: "now" });
    }
    for (const id of live) {
      draft.sessions.push({ id, name: id, workspaceId: id === "remote-job" || id === "unchecked" ? "remote-workspace" : "local-workspace", status: "running", shell: "zsh", activityStatus: id === "idle" ? "busy" : "idle", createdAt: "now" });
    }
  });
  return { service, store, path, results, foreground, live, calls, terminals };
}

test("Activity only includes foreground occupancy while quit still checks background and stopped jobs", async () => {
  const f = await fixture();
  await f.service.inspectTerminalActivity({ scope: "local" });
  assert.deepEqual(f.calls[0]?.sort(), ["background", "foreground", "idle", "stopped"]);
  const local = f.service.snapshot();
  assert.deepEqual([...activeTerminalIds(local)].sort(), ["foreground"]);
  const quit = await f.service.inspectTerminalPrograms();
  assert.deepEqual(quit.running.sort(), ["local-workspace / background — sleep", "local-workspace / foreground — node", "local-workspace / stopped — vim", "remote-workspace / remote-job — python3"]);
  assert.deepEqual(quit.unchecked, ["remote-workspace / unchecked — SSH timed out"]);
  assert.deepEqual([...activeTerminalIds(f.service.snapshot())], ["foreground"], "Quit must not overwrite Activity with background jobs");
  await f.service.inspectTerminalActivity({ scope: "remote" });
  const entries = activityEntries(f.service.snapshot());
  assert.deepEqual(entries.map((item) => item.terminal.id).sort(), ["foreground", "remote-job"]);
  assert.ok(entries.find((item) => item.terminal.id === "foreground")?.title.includes("node"));
  assert.equal(f.store.snapshot().terminalPrograms, undefined);
  assert.equal((await new JsonStore(f.path).load()).terminalPrograms, undefined);
});

test("local refreshes preserve remote results without remote probes, and fresh idle or successful checks clear old state", async () => {
  const f = await fixture();
  await f.service.inspectTerminalActivity({ scope: "remote" });
  assert.deepEqual(f.calls[0]?.sort(), ["remote-job", "unchecked"]);
  await f.service.inspectTerminalActivity({ scope: "local" });
  f.foreground.set("foreground", { sessionId: "foreground", programs: [] });
  await f.service.inspectTerminalActivity({ scope: "local" });
  assert.equal(f.calls.filter((ids) => ids?.includes("remote-job")).length, 1);
  assert.equal(activeTerminalIds(f.service.snapshot()).has("remote-job"), true);
  assert.equal(activeTerminalIds(f.service.snapshot()).has("foreground"), false);
  f.foreground.set("unchecked", { sessionId: "unchecked", programs: [] });
  await f.service.inspectTerminalActivity({ scope: "remote" });
  assert.equal(f.service.snapshot().terminalPrograms?.some((item) => item.error), false);
  assert.equal(f.service.snapshot().terminalPrograms?.some((item) => item.sessionId === "unchecked"), false);
});

test("concurrent Activity refreshes coalesce and an exit during inspection cannot recreate a live entry", async () => {
  const f = await fixture();
  let resolve!: (value: TerminalProcessInspection[]) => void;
  let calls = 0;
  f.terminals.inspectForegroundPrograms = async () => {
    calls++;
    return new Promise((done) => { resolve = done; });
  };
  const a = f.service.inspectTerminalActivity({ scope: "local" });
  const b = f.service.inspectTerminalActivity({ scope: "local" });
  assert.equal(calls, 1);
  f.live.delete("foreground");
  f.terminals.emit("exit", { sessionId: "foreground", exitCode: 0 });
  resolve([{ sessionId: "foreground", programs: ["node"] }]);
  assert.deepEqual(await a, []);
  assert.deepEqual(await b, []);
  assert.deepEqual(f.service.snapshot().terminalPrograms, []);
});

test("Codex rows suppress duplicate terminal rows, and Pending terminals open their original workspace", async () => {
  const f = await fixture();
  await f.service.inspectTerminalActivity({ scope: "local" });
  const snapshot = f.service.snapshot();
  snapshot.runningCodexSessions = [{ terminalId: "foreground", runId: "ab".repeat(16), codexSessionId: "conversation", title: "Prompt summary", cwd: "/tmp", lastSeenAt: "now" }];
  const entries = activityEntries(snapshot);
  assert.equal(entries.filter((item) => item.terminal.id === "foreground").length, 1);
  assert.equal(entries[0]?.title, "Prompt summary");
  snapshot.workThreads[0]!.status = "pending";
  snapshot.runningCodexSessions = [];
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "all-workspaces" }), []);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "thread" }).map((item) => item.id), ["local-workspace", "remote-workspace"]);
  snapshot.sessions.forEach((session) => { session.status = "exited"; });
  assert.deepEqual(activityEntries(snapshot), []);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "thread" }).map((item) => item.id), ["local-workspace", "remote-workspace"]);
  snapshot.workThreads[0]!.status = "finished";
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "thread" }), []);
});

test("Activity prefers native conversation names with scoped history and prompt fallbacks", async () => {
  const snapshot = (await fixture()).service.snapshot();
  const runtime = { terminalId: "foreground", runId: "ab".repeat(16), codexSessionId: "conversation", title: "Prompt summary", cwd: "/tmp", lastSeenAt: "now", sessionTitle: "完整标题".repeat(100) };
  snapshot.runningCodexSessions = [runtime];
  const record = { codexSessionId: "conversation", workspaceId: "local-workspace", projectId: "p", projectName: "Project", projectCode: "project", deviceId: "dev_local", deviceName: "Local", workspaceName: "Workspace", terminalId: "foreground", cwd: "/tmp", firstSeenAt: "now", lastSeenAt: "now", title: "Saved prompt", sessionTitle: "Saved native name" };
  snapshot.workThreads[0]!.codexSessions = [record];
  assert.equal(activityEntries(snapshot)[0]?.title, runtime.sessionTitle);
  delete (runtime as { sessionTitle?: string }).sessionTitle;
  assert.equal(activityEntries(snapshot)[0]?.title, "Saved native name");
  runtime.sessionTitle = "";
  assert.equal(activityEntries(snapshot)[0]?.title, "Prompt summary", "Clearing the live name must not restore stale history");
  delete (runtime as { sessionTitle?: string }).sessionTitle;
  record.deviceId = "ssh";
  assert.equal(activityEntries(snapshot)[0]?.title, "Prompt summary", "A same-ID record on another device is unrelated");
  record.deviceId = "dev_local";
  snapshot.workspaces[0]!.workThreadId = "another-thread";
  assert.equal(activityEntries(snapshot)[0]?.title, "Prompt summary", "A same-ID record in another thread is unrelated");
});

test("ordinary Activity rows use the full launch command as their title", async () => {
  const snapshot = (await fixture()).service.snapshot();
  snapshot.terminalPrograms = [{ sessionId: "foreground", programs: ["node server.js --port 3000"] }];
  const entry = activityEntries(snapshot).find((item) => item.terminal.id === "foreground");
  assert.equal(entry?.title, "node server.js --port 3000");
  assert.match(entry?.context ?? "", /foreground/);
});

test("a remote terminal added during a pending check is inspected afterwards without parallel SSH checks", async () => {
  const f = await fixture();
  let resolve!: (value: TerminalProcessInspection[]) => void;
  let calls = 0;
  f.terminals.inspectForegroundPrograms = async (ids) => {
    calls++;
    if (calls === 1) return new Promise((done) => { resolve = done; });
    return [...f.foreground.values()].filter((item) => ids?.includes(item.sessionId));
  };
  const first = f.service.inspectTerminalActivity({ scope: "remote" });
  f.live.add("remote-extra");
  f.foreground.set("remote-extra", { sessionId: "remote-extra", programs: ["node"] });
  await f.store.update((draft) => {
    draft.sessions.push({ id: "remote-extra", name: "new remote", workspaceId: "remote-workspace", status: "running", shell: "ssh", createdAt: "now" });
  });
  const second = f.service.inspectTerminalActivity({ scope: "remote" });
  assert.equal(calls, 1);
  resolve([f.results.get("remote-job")!]);
  await Promise.all([first, second]);
  assert.equal(calls, 2);
  assert.equal(activeTerminalIds(f.service.snapshot()).has("remote-extra"), true);
});

test("Activity inspection IPC only accepts a device scope, never a PID or command", () => {
  for (const scope of ["local", "remote"]) assert.equal(inspectTerminalActivitySchema.safeParse({ scope }).success, true);
  for (const value of [{}, { scope: "all" }, { scope: "local", pid: 1 }, { scope: "remote", command: "ps" }, { scope: "local", sessionIds: ["foreign"] }]) {
    assert.equal(inspectTerminalActivitySchema.safeParse(value).success, false);
  }
});
