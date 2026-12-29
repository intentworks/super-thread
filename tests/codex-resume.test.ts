import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";
import type { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { codexResumeUnavailable } from "../src/shared/codex-session";
import { resumeCodexSessionSchema, unlinkCodexSessionSchema } from "../src/shared/contract";
import type { CodexSessionLinkInput, CodexSessionRecord, Session } from "../src/shared/domain";

const input: CodexSessionLinkInput = { workThreadId: "thread", projectId: "project", deviceId: "dev_local", codexSessionId: "recorded-session" };

async function fixture(remote = false) {
  const root = await mkdtemp(join(tmpdir(), "superthread-resume-"));
  const store = new JsonStore(join(root, "snapshot.json"));
  const created: Array<{ session: Session; deviceId: string; resumeId?: string }> = [];
  const killed: string[] = [];
  const terminals = Object.assign(new EventEmitter(), {
    has: () => false,
    create: (session: Session, _workspace: unknown, device: { id: string }, _connection: unknown, resumeId?: string) => {
      created.push({ session, deviceId: device.id, resumeId });
      return 123;
    },
    kill: (id: string) => { killed.push(id); }
  }) as unknown as TerminalRuntime;
  const directories: Array<{ deviceId: string; path?: string }> = [];
  let probe: () => Promise<void> = async () => {};
  const service = new WorkspaceService(store, terminals, undefined, (device) => ({
    async list(path) {
      directories.push({ deviceId: device.id, path });
      await probe();
      return { deviceId: device.id, path: path!, entries: [], parentPath: null };
    }
  }));
  await service.initialize();
  const target = { ...input, deviceId: remote ? "remote" : "dev_local" };
  const record: CodexSessionRecord = { codexSessionId: target.codexSessionId, projectId: "project", projectName: "Project", projectCode: "project", deviceId: target.deviceId, deviceName: "Device", workspaceId: "workspace", workspaceName: "Workspace", terminalId: "closed-terminal", cwd: `${root}/custom directory`, firstSeenAt: "then", lastSeenAt: "then" };
  await store.update((draft) => {
    draft.devices[0]!.codexRecordingEnabled = false;
    if (remote) {
      draft.devices.push({ id: "remote", name: "SSH", type: "remote", status: "online", createdAt: "then" });
      draft.connections.push({ deviceId: "remote", transport: "ssh", config: { host: "example.invalid" } });
    }
    draft.projects.push({ id: "project", name: "Project", code: "project", createdAt: "then", updatedAt: "then" });
    draft.workThreads.push({ id: "thread", name: "Thread", status: "active", pinned: false, codexSessions: [record], createdAt: "then", updatedAt: "then" });
    draft.workspaces.push({ id: "workspace", name: "Workspace", projectId: "project", deviceId: target.deviceId, checkoutId: "checkout", workThreadId: "thread", path: root, branch: "", baseBranch: "", status: "ready", createdAt: "then", updatedAt: "then" });
  });
  return { service, store, target, record, created, killed, directories, setProbe: (value: typeof probe) => { probe = value; } };
}

test("Codex resume IPC accepts only a recorded identity, never commands or paths", () => {
  assert.deepEqual(resumeCodexSessionSchema.parse(input), input);
  for (const patch of [{ command: "echo injected" }, { cwd: "/tmp" }, { codexSessionId: "a; touch file" }, { codexSessionId: "--last" }, { codexSessionId: "" }, { projectId: "" }]) {
    assert.equal(resumeCodexSessionSchema.safeParse({ ...input, ...patch }).success, false);
  }
});

test("Codex unlink IPC accepts recorded identities without accepting paths or commands", () => {
  assert.deepEqual(unlinkCodexSessionSchema.parse(input), input);
  assert.equal(unlinkCodexSessionSchema.safeParse({ ...input, codexSessionId: "-observed" }).success, true);
  for (const patch of [{ cwd: "/tmp" }, { command: "echo command" }, { codexSessionId: "../session" }, { workThreadId: "" }]) {
    assert.equal(unlinkCodexSessionSchema.safeParse({ ...input, ...patch }).success, false);
  }
});

test("local and SSH resume create a fresh shell in the recorded directory on the owning device", async () => {
  for (const remote of [false, true]) {
    const f = await fixture(remote);
    const [first, duplicate] = await Promise.all([f.service.resumeCodexSession(f.target), f.service.resumeCodexSession(f.target)]);
    assert.equal(first.session.id, duplicate.session.id);
    assert.equal(f.created.length, 1);
    assert.equal(f.created[0]!.deviceId, f.target.deviceId);
    assert.equal(f.created[0]!.resumeId, f.target.codexSessionId);
    assert.equal(first.session.kind, "shell");
    assert.equal(first.session.cwd, f.record.cwd);
    assert.deepEqual(f.directories, [{ deviceId: f.target.deviceId, path: f.record.cwd }]);
    assert.deepEqual(f.service.snapshot().workThreads[0]!.codexSessions, [f.record]);
    await f.store.update((draft) => { draft.sessions[0]!.status = "exited"; });
    await f.service.resumeSession(first.session.id);
    assert.equal(f.created.at(-1)!.resumeId, undefined, "Restoring the shell must not replay Codex resume");
  }
});

test("resume requires the exact thread, project, device and saved session", async () => {
  const f = await fixture();
  for (const patch of [{ workThreadId: "other" }, { projectId: "other" }, { deviceId: "other" }, { codexSessionId: "other" }]) {
    await assert.rejects(f.service.resumeCodexSession({ ...f.target, ...patch }), /record not found|Work thread not found/);
  }
  assert.equal(f.created.length, 0);
});

test("archival, deletion, changed ownership and missing directories block resume without starting a PTY", async () => {
  const f = await fixture();
  await f.store.update((draft) => { draft.workThreads[0]!.status = "finished"; });
  assert.match(codexResumeUnavailable(f.service.snapshot(), "thread", f.record)!, /[Cc]ontinue|[Rr]eopen/);
  await assert.rejects(f.service.resumeCodexSession(f.target), /[Cc]ontinue|[Rr]eopen/);
  await f.store.update((draft) => { draft.workThreads[0]!.status = "active"; draft.workspaces[0]!.deviceId = "other"; });
  await assert.rejects(f.service.resumeCodexSession(f.target), /original workspace/);
  await f.store.update((draft) => { draft.workspaces[0]!.deviceId = f.target.deviceId; });
  f.setProbe(async () => { throw new Error("Directory no longer exists"); });
  await assert.rejects(f.service.resumeCodexSession(f.target), /Directory no longer exists/);
  f.setProbe(async () => { await f.store.update((draft) => { draft.workspaces = []; }); });
  await assert.rejects(f.service.resumeCodexSession(f.target), /Workspace not found/);
  assert.equal(f.created.length, 0);
  assert.equal(f.service.snapshot().sessions.length, 0);
});

test("resume rechecks archival after asynchronous device directory validation", async () => {
  const f = await fixture();
  f.setProbe(async () => { await f.store.update((draft) => { draft.workThreads[0]!.status = "finished"; }); });
  await assert.rejects(f.service.resumeCodexSession(f.target), /[Cc]ontinue|[Rr]eopen/);
  assert.equal(f.created.length, 0);
});

test("task resume resolves the current workspace on the recorded device and rechecks after probing", async () => {
  for (const remote of [false, true]) {
    const f = await fixture(remote);
    const runId = "00000000-0000-4000-8000-000000000001";
    const target = { ...f.target, codexSessionId: "task-session", task: {runId, workspaceId: "current"} };
    await f.store.update(d => {
      d.workThreads[0]!.codexSessions = [];
      d.workspaces.push({...d.workspaces[0]!,id:"current",path:"/current"});
      d.taskBoards = [{workThreadId:"thread",revision:1,tasks:[],runs:[{
        id:runId,workThreadId:"thread",taskId:"task",deviceId:f.target.deviceId,projectId:"project",
        workspaceId:"workspace",codexSessionId:"task-session",status:"running",startedAt:"now",trigger:"manual",
      }]}];
    });
    for (const patch of [{codexSessionId:"forged"}, {deviceId:"another"}, {task:{runId,workspaceId:"unknown"}}])
      await assert.rejects(f.service.resumeCodexSession({...target,...patch}),/record not found/);
    const [a,b] = await Promise.all([f.service.resumeCodexSession(target),f.service.resumeCodexSession(target)]);
    assert.equal(a.session.id,b.session.id);
    assert.equal(a.session.workspaceId,"current");
    assert.equal(a.session.cwd,"/current");
    assert.equal(f.created[0]?.resumeId,"task-session");
    assert.equal(f.store.snapshot().taskBoards![0]!.runs[0]!.status,"running");
    f.setProbe(async () => {await f.store.update(d => {d.taskBoards = [];});});
    await assert.rejects(f.service.resumeCodexSession(target),/no longer available/);
    assert.equal(f.created.length,1);
  }
});
