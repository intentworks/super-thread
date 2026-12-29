import { ContextTransfer } from "../src/main/application/context-transfer";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { CODEX_FRAME_PREFIX, CodexRecordingDecoder, type CodexRecordingEvent } from "../src/main/runtime/codex-recording";
import { codexRecordingScript } from "../src/main/runtime/codex-recording-script";
import { JsonStore } from "../src/main/persistence/json-store";
import { WorkspaceService } from "../src/main/application/workspace-service";
import type { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { TerminalScripts } from "../src/main/runtime/terminal-scripts";
import { CURRENT_SCHEMA_VERSION, type DeviceConnection } from "../src/shared/domain";
import { quoteShellArgument } from "../src/main/runtime/login-shell";
import { ProcessCommandRunner } from "../src/main/runtime/command-runner";

const exec = promisify(execFile);
const token = "ab".repeat(24);
const event = { id: "conversation-1", cwd: "/repo", event: "SessionStart" as const };
const frame = (data: unknown): string => `${CODEX_FRAME_PREFIX}${Buffer.from(JSON.stringify(data)).toString("base64")}\x07`;

test("the bundled OKR skill installs into the device's Codex skill directory and preserves custom content", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-okr-skill-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const skill = await readFile("skills/plan-superthread-okr/SKILL.md", "utf8");
  const codexHome = join(directory, "custom-codex");
  const deploy = async (_connection: DeviceConnection, input: string) =>
    (await new ProcessCommandRunner().run("python3", ["-I", "-"], {
      input, env: { HOME: directory, CODEX_HOME: codexHome }
    })).stdout;
  const connection = { deviceId: "mac", transport: "local", config: {} } as const;
  const installed = join(codexHome, "skills", "plan-superthread-okr", "SKILL.md");
  const scripts = new TerminalScripts(skill, deploy);
  await scripts.installPlanningSkill(connection);
  assert.equal(await readFile(installed, "utf8"), skill);
  await assert.rejects(readFile(join(codexHome, "hooks.json")), { code: "ENOENT" });
  const updatedSkill = skill + "\nUpdated instructions.\n";
  const updated = new TerminalScripts(updatedSkill, deploy);
  await updated.installPlanningSkill(connection);
  assert.equal(await readFile(installed, "utf8"), updatedSkill);
  await writeFile(installed, "My own custom skill");
  await updated.installPlanningSkill(connection);
  assert.equal(await readFile(installed, "utf8"), "My own custom skill");
});

test("OSC decoder survives every split boundary and preserves ordinary terminal controls", () => {
  const message = `before\x1b]0;title\x07${frame({ ...event, token })}after中文`;
  for (let split = 0; split <= message.length; split++) {
    const events: unknown[] = [];
    const decoder = new CodexRecordingDecoder(token, (data) => events.push(data));
    assert.equal(decoder.feed(message.slice(0, split)) + decoder.feed(message.slice(split)), "before\x1b]0;title\x07after中文");
    assert.deepEqual(events, [event]);
  }
});

test("OSC decoder rejects foreign tokens and malformed/oversized metadata", () => {
  const events: unknown[] = [];
  const decoder = new CodexRecordingDecoder(token, (data) => events.push(data));
  assert.equal(decoder.feed(frame({ ...event, token: "cd".repeat(24) }) + `${CODEX_FRAME_PREFIX}not base64\x07normal`), "normal");
  assert.equal(decoder.feed(`${CODEX_FRAME_PREFIX}${"x".repeat(80_000)}`), "");
  assert.equal(decoder.feed("rest\x07after"), "rest\x07after");
  assert.equal(decoder.feed(frame({ ...event, token, injected: true })), "");
  assert.equal(decoder.feed(frame({ ...event, token, runId: "invalid" })), "");
  assert.equal(decoder.feed(frame({ ...event, token, title: "x".repeat(321) })), "");
  assert.equal(decoder.feed(frame({ ...event, token, event: "SessionTitle", title: "x".repeat(8193) })), "");
  assert.deepEqual(events, []);
});

test("session title metadata preserves long Unicode names across chunks", () => {
  const events: unknown[] = [];
  const decoder = new CodexRecordingDecoder(token, (data) => events.push(data));
  const named = { ...event, event: "SessionTitle", title: "会话标题🚀".repeat(500) };
  const wire = frame({ ...named, token });
  for (let offset = 0; offset < wire.length; offset += 113) assert.equal(decoder.feed(wire.slice(offset, offset + 113)), "");
  assert.deepEqual(events, [named]);
});

test("collector installation preserves user hooks and handles quoted paths idempotently", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-codex-install-"));
  const home = join(directory, "home with 'quotes");
  const codexHome = join(directory, "custom codex");
  await mkdir(codexHome, { recursive: true });
  await mkdir(home, { recursive: true });
  const existing = { hooks: { SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: "echo existing" }] }], Stop: [] }, description: "User config" };
  const hooksPath = join(codexHome, "hooks.json");
  await writeFile(hooksPath, JSON.stringify(existing));
  const env = { ...process.env, HOME: home, CODEX_HOME: codexHome };
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  await exec("python3", [helper, "install"], { env });
  const installed = JSON.parse(await readFile(hooksPath, "utf8"));
  assert.deepEqual(installed.hooks.SessionStart[0], existing.hooks.SessionStart[0]);
  assert.deepEqual(installed.hooks.Stop, []);
  assert.equal(installed.hooks.SessionStart.length, 2);
  assert.equal(installed.hooks.UserPromptSubmit.length, 1);
  assert.equal(await readFile(join(home, ".superthread/integrations/codex/collector.py"), "utf8"), codexRecordingScript);
  await exec("python3", [helper, "install"], { env });
  assert.deepEqual(JSON.parse(await readFile(hooksPath, "utf8")), installed);
  assert.deepEqual(JSON.parse(await readFile(`${hooksPath}.superthread-backup`, "utf8")), existing);
  await writeFile(hooksPath, "invalid JSON");
  await assert.rejects(exec("python3", [helper, "install"], { env }));
  assert.equal(await readFile(hooksPath, "utf8"), "invalid JSON");
});

test("unsupported CLIs keep their original arguments; explicit isolated launches still record", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-codex-launch-"));
  const bin = join(directory, "bin");
  const helper = join(directory, "collector.py");
  await mkdir(bin);
  await writeFile(helper, codexRecordingScript);
  await writeFile(join(bin, "codex"), `#!/usr/bin/env python3
import json, os, sys
print(json.dumps({"args": sys.argv[1:], "context": {key: value for key, value in os.environ.items() if key.startswith("SUPERTHREAD_CODEX_")}}))
`, { mode: 0o755 });
  const env = { ...process.env, HOME: directory, CODEX_HOME: join(directory, ".codex"), PATH: `${bin}:${process.env.PATH}`,
    SUPERTHREAD_TERMINAL_TOKEN: token, SUPERTHREAD_TERMINAL_TTY: "/dev/tty-terminal",
    SUPERTHREAD_CODEX_TOKEN: "stale-token", SUPERTHREAD_CODEX_TTY: "/dev/tty-stale", SUPERTHREAD_CODEX_RECORDING_VERSION: "1" };
  const cases: Array<{ args: string[]; recording?: boolean }> = [
    { args: [] },
    { args: ["resume", "existing-session"] },
    { args: ["--help"] },
    { args: ["--remote", "ws://localhost:8080"] },
    { args: ["--no-daemon", "--remote=ws://localhost:8080"] },
    { args: ["--no-daemon", "agents"] },
    { args: ["--no-daemon", "app-server"] },
    { args: ["remote-control", "--no-daemon"] },
    { args: ["--", "--no-daemon"] },
    { args: ["--config", "--no-daemon"] },
    { args: ["--no-daemon"], recording: true },
    { args: ["--no-daemon", "resume", "existing-session"], recording: true },
    { args: ["resume", "existing-session", "--no-daemon"], recording: true },
    { args: ["--model", "test-model", "--no-daemon", "A prompt with spaces"], recording: true }
  ];
  for (const { args, recording } of cases) {
    const { stdout, stderr } = await exec("python3", [helper, "launch", ...args], { env });
    const result = JSON.parse(stdout);
    assert.deepEqual(result.args, args);
    assert.ok(stderr === "" || stderr.startsWith("[SuperThread] Shared-server recording unavailable; running Codex unchanged."));
    assert.deepEqual(result.context, recording ? {
      SUPERTHREAD_CODEX_TOKEN: token, SUPERTHREAD_CODEX_TTY: "/dev/tty-terminal", SUPERTHREAD_CODEX_RECORDING_VERSION: "3"
    } : {}, `Unexpected recording context for ${JSON.stringify(args)}`);
  }
});

test("hooks ignore stale recording environments retained by older shared servers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-codex-stale-"));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  const driver = `
import io, json, os, runpy, sys
namespace = runpy.run_path(sys.argv[1])
def unexpected_open(*args, **kwargs):
    raise AssertionError("Stale hooks must not open a terminal")
os.open = unexpected_open
for version in (None, "1", "2"):
    if version is None:
        os.environ.pop("SUPERTHREAD_CODEX_RECORDING_VERSION", None)
    else:
        os.environ["SUPERTHREAD_CODEX_RECORDING_VERSION"] = version
    sys.stdin = io.StringIO(json.dumps({"session_id": "stale-session", "hook_event_name": "SessionStart"}))
    namespace["hook"]()
print("STALE_HOOK_IGNORED")
`;
  const { stdout } = await exec("python3", ["-c", driver, helper], { env: { ...process.env,
    SUPERTHREAD_CODEX_TOKEN: token, SUPERTHREAD_CODEX_TTY: "/dev/tty-stale" } });
  assert.match(stdout, /STALE_HOOK_IGNORED/);
});

test("bash and zsh explicit isolated launchers return Hook metadata through their real PTY and preserve input/output", async () => {
  for (const shell of ["/bin/bash", "/bin/zsh"]) {
    const directory = await mkdtemp(join(tmpdir(), "superthread-codex-pty-"));
    const bin = join(directory, "bin");
    await mkdir(bin);
    const helper = join(directory, "collector.py");
    await writeFile(helper, codexRecordingScript);
      const startup = `export PATH=${quoteShellArgument(bin)}:$PATH\n`;
    await Promise.all([".zshrc", ".bashrc"].map((file) => writeFile(join(directory, file), startup)));
    await writeFile(join(directory, ".bash_profile"), '. "$HOME/.bashrc"\n');
    await writeFile(join(bin, "codex"), `#!/usr/bin/env python3
import json, os, subprocess, sys
if "--help" in sys.argv:
    print("--no-daemon")
    sys.exit(0)
if "--no-daemon" not in sys.argv:
    assert "SUPERTHREAD_CODEX_TOKEN" not in os.environ
    assert "SUPERTHREAD_CODEX_TTY" not in os.environ
    print("SHARED_SERVER_OK", flush=True)
    sys.exit(0)
config=json.load(open(os.path.join(os.environ["CODEX_HOME"], "hooks.json")))
for event in ("SessionStart", "UserPromptSubmit"):
    payload={"hook_event_name": event, "session_id": "pty-session", "cwd": os.getcwd(), "prompt": "Repair 中文 terminal"}
    for group in config["hooks"][event]:
        for handler in group["hooks"]:
            subprocess.run(handler["command"], shell=True, input=json.dumps(payload).encode(), check=True)
print("CLI_DONE", flush=True)
`, { mode: 0o755 });
    const driver = `
import json, os, pty, select, signal, sys, time
pid, master = pty.fork()
if pid == 0:
    os.chdir(os.environ["HOME"])
    os.environ["SUPERTHREAD_CODEX_BOOTSTRAP"] = json.dumps({"token": sys.argv[2], "record": True})
    os.execv(sys.executable, [sys.executable, sys.argv[1], "bootstrap"])
output=b""
try:
    time.sleep(0.2)
    os.write(master, b"codex; codex --no-daemon; echo INPUT_OUTPUT_OK; exit\\n")
    end=time.monotonic()+10
    while time.monotonic()<end:
        if select.select([master], [], [], 0.1)[0]:
            try:
                chunk=os.read(master, 65536)
            except OSError:
                break
            if not chunk:
                break
            output+=chunk
    sys.stdout.buffer.write(output)
finally:
    try: os.kill(pid, signal.SIGKILL)
    except ProcessLookupError: pass
    os.close(master)
    os.waitpid(pid, 0)
`;
    const { stdout } = await exec("python3", ["-c", driver, helper, token], { env: { ...process.env, HOME: directory, SHELL: shell, CODEX_HOME: join(directory, ".codex"), ZDOTDIR: directory }, timeout: 15_000 });
    assert.match(stdout, /CLI_DONE/, stdout);
    assert.match(stdout, /SHARED_SERVER_OK/, stdout);
    assert.match(stdout, /INPUT_OUTPUT_OK/);
    const events: Array<Omit<CodexRecordingEvent, "terminalId">> = [];
    new CodexRecordingDecoder(token, (data) => events.push(data)).feed(stdout);
    const runId = events[0]?.runId;
    assert.match(runId!, /^[a-f0-9]{32}$/);
    assert.ok(events.every((item) => item.runId === runId));
    assert.equal(events.at(-1)?.event, "LaunchEnd");
    assert.deepEqual(events.filter((item) => item.event !== "LaunchEnd").map(({ runId: _, ...item }) => item), [
      { id: "pty-session", cwd: directory.replace(/^\/var\//, "/private/var/"), event: "SessionStart" },
      { id: "pty-session", cwd: directory.replace(/^\/var\//, "/private/var/"), event: "UserPromptSubmit", title: "Repair 中文 terminal" }
    ]);
  }
});

async function setup(): Promise<{ service: WorkspaceService; store: JsonStore; path: string; installs: string[]; terminals: TerminalRuntime; live: Set<string>; fail(): void }> {
  const directory = await mkdtemp(join(tmpdir(), "superthread-codex-service-"));
  const path = join(directory, "snapshot.json");
  await writeFile(path, JSON.stringify({ schemaVersion: 17, devices: [{ id: "local", name: "Mac", type: "local", status: "online", createdAt: "then" }], connections: [{ deviceId: "local", transport: "local", config: {} }] }));
  const store = new JsonStore(path);
  const live = new Set<string>();
  const terminals = Object.assign(new EventEmitter(), { has: (id: string) => live.has(id) }) as unknown as TerminalRuntime;
  const installs: string[] = [];
  let failInstall = false;
  const service = new WorkspaceService(store, terminals, undefined, undefined, { sync() {}, reconnectAll() {}, setReconnectEnabled() {}, stop() {} },
    () => ({ async run() { return { stdout: "", stderr: "", exitCode: 0 }; } }), {
    async installRecording(connection) { installs.push(connection.deviceId); if (failInstall) throw new Error("Python 3 missing"); return "Installed"; },
    async installPlanningSkill() {}
  });
  await service.initialize();
  await store.update((draft) => {
    draft.projects.push({ id: "project", name: "Project", code: "project-code", createdAt: "then", updatedAt: "then" });
    for (const suffix of ["a", "b"]) {
      draft.workThreads.push({ id: suffix, name: suffix, status: "active", pinned: false, createdAt: "then", updatedAt: "then" });
      draft.workspaces.push({ id: `workspace-${suffix}`, name: suffix, workThreadId: suffix, projectId: "project", deviceId: "local", checkoutId: "checkout", kind: "main", path: "/same/shared/path", branch: "main", baseBranch: "main", status: "ready", createdAt: "then", updatedAt: "then" });
      draft.sessions.push({ id: `terminal-${suffix}`, name: "Terminal", workspaceId: `workspace-${suffix}`, status: "exited", shell: "zsh", createdAt: "then", codexConversationId: "old-never-import" });
    }
  });
  return { service, store, path, installs, terminals, live, fail: () => { failInstall = true; } };
}

test("existing devices are opted out; disable keeps records and setup failures remain retryable", async () => {
  const { service, store, installs, fail } = await setup();
  assert.equal(service.snapshot().schemaVersion, CURRENT_SCHEMA_VERSION);
  assert.equal(service.snapshot().devices[0]!.codexRecordingEnabled, undefined);
  assert.deepEqual(installs, []);
  const data: CodexRecordingEvent = { ...event, terminalId: "terminal-a" };
  await service.recordCodexSession(data);
  assert.equal(service.snapshot().workThreads[0]!.codexSessions, undefined);
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  assert.deepEqual(installs, ["local"]);
  await service.recordCodexSession(data);
  assert.equal(store.snapshot().workThreads[0]!.codexSessions?.length, 1);
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: false });
  await service.recordCodexSession({ ...data, id: "ignored-after-disable" });
  assert.equal(store.snapshot().workThreads[0]!.codexSessions?.length, 1);
  fail();
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  assert.deepEqual(service.snapshot().devices[0]!.codexRecordingSetup, { status: "error", message: "Python 3 missing" });
});

test("new remote devices default to recording, while an explicit opt-out skips the recording collector", async () => {
  const { service, installs } = await setup();
  await service.addDevice({ name: "New SSH", host: "test.invalid", user: "builder" });
  const device = service.snapshot().devices.find((item) => item.name === "New SSH")!;
  assert.equal(device.codexRecordingEnabled, true);
  assert.deepEqual(installs, [device.id]);
  await service.addDevice({ name: "No recording", host: "test.invalid", user: "builder", codexRecordingEnabled: false });
  assert.equal(service.snapshot().devices.find((item) => item.name === "No recording")!.codexRecordingEnabled, false);
  assert.equal(installs.length, 1);
});

test("deduplication and first prompt labels use terminal membership rather than a shared directory", async () => {
  const { service, store, path } = await setup();
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  const data: CodexRecordingEvent = { ...event, terminalId: "terminal-a" };
  await service.recordCodexSession(data);
  await Promise.all([
    service.recordCodexSession({ ...data, event: "UserPromptSubmit", title: "First prompt 中文" }),
    service.recordCodexSession(data)
  ]);
  await service.recordCodexSession({ ...data, event: "UserPromptSubmit", title: "Later prompt" });
  await service.recordCodexSession({ ...data, terminalId: "terminal-b", id: "other-thread" });
  const records = store.snapshot().workThreads[0]!.codexSessions!;
  assert.equal(records.length, 1);
  assert.equal(records[0]!.title, "First prompt 中文");
  assert.equal(store.snapshot().workThreads[1]!.codexSessions![0]!.codexSessionId, "other-thread");
  await store.update((draft) => {
    draft.sessions = []; draft.workspaces = []; draft.projects = []; draft.devices = [];
    draft.workThreads[0]!.status = "finished";
  });
  const reloaded = await new JsonStore(path).load();
  assert.deepEqual(reloaded.workThreads[0]!.codexSessions, records);
  assert.equal(records[0]!.projectName, "Project");
});

test("unlinking a Codex session persists across later observations without changing the running terminal or other links", async () => {
  const { service, store, live, path } = await setup();
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  await store.update((draft) => { draft.sessions[0]!.status = "running"; });
  live.add("terminal-a");
  const start: CodexRecordingEvent = { ...event, terminalId: "terminal-a", runId: "ab".repeat(16) };
  await service.recordCodexSession(start);
  await service.recordCodexSession({ ...start, terminalId: "terminal-b" });
  await service.recordCodexSession({ ...start, id: "another-conversation", runId: "cd".repeat(16) });
  const identity = { projectId: "project", deviceId: "local", codexSessionId: event.id };
  const target = { workThreadId: "a", ...identity };
  await service.unlinkCodexSession({ ...target, projectId: "other-project" });
  await service.unlinkCodexSession({ ...target, deviceId: "other-device" });
  assert.equal(service.snapshot().workThreads[0]?.codexSessions?.length, 2);

  await Promise.all([
    service.unlinkCodexSession(target),
    service.recordCodexSession({ ...start, event: "UserPromptSubmit", title: "Still running" }),
    service.unlinkCodexSession(target)
  ]);
  assert.equal(service.snapshot().runningCodexSessions?.find((entry) => entry.codexSessionId === event.id)?.title, "Still running");
  assert.equal(service.snapshot().sessions[0]?.status, "running");

  await store.load();
  await service.recordCodexSession(start);
  const [thread, other] = (await new JsonStore(path).load()).workThreads;
  assert.deepEqual(thread?.codexSessions?.map((record) => record.codexSessionId), ["another-conversation"]);
  assert.deepEqual(thread?.unlinkedCodexSessions, [identity]);
  assert.deepEqual(other?.codexSessions?.map((record) => record.codexSessionId), [event.id]);
});

test("live Codex attachments follow the current invocation and terminal, independently of history", async () => {
  const { service, store, terminals, live, path } = await setup();
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  await store.update((draft) => { draft.sessions.forEach((session) => { session.status = "running"; }); });
  live.add("terminal-a"); live.add("terminal-b");
  const start: CodexRecordingEvent = { ...event, terminalId: "terminal-a", runId: "ab".repeat(16) };
  await service.recordCodexSession(start);
  await service.recordCodexSession({ ...start, event: "UserPromptSubmit", title: "First prompt" });
  await service.recordCodexSession({ ...start, terminalId: "terminal-b" });
  assert.equal(service.snapshot().runningCodexSessions?.length, 2, "The same Codex ID can be open in two terminals");
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.title, "First prompt");
  await service.recordCodexSession({ ...start, id: "forked-session" });
  await service.recordCodexSession({ ...start, event: "UserPromptSubmit", title: "Delayed old prompt" });
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.codexSessionId, "forked-session");
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.title, undefined);
  const newer = { ...start, id: "new-launch", runId: "cd".repeat(16) };
  await service.recordCodexSession(newer);
  await service.recordCodexSession({ ...start, id: start.runId!, event: "LaunchEnd", cwd: "" });
  assert.deepEqual(service.snapshot().runningCodexSessions?.map((item) => item.codexSessionId).sort(), ["conversation-1", "new-launch"]);
  assert.equal(store.snapshot().workThreads[0]?.codexSessions?.length, 3, "Exit metadata must not create history");
  await store.update((draft) => { draft.workThreads[0]!.status = "finished"; });
  assert.equal(service.snapshot().runningCodexSessions?.length, 2, "Archiving leaves the running terminal alive");
  live.delete("terminal-a");
  terminals.emit("exit", { sessionId: "terminal-a", exitCode: 0 });
  assert.equal(service.snapshot().runningCodexSessions?.length, 1);
  await service.recordCodexSession({ ...start, terminalId: "terminal-b", event: "LaunchEnd", cwd: "" });
  assert.deepEqual(service.snapshot().runningCodexSessions, []);
  assert.equal(store.snapshot().runningCodexSessions, undefined);
  assert.equal((await new JsonStore(path).load()).runningCodexSessions, undefined);
  await store.update((draft) => { delete draft.workspaces[1]!.workThreadId; });
  await service.recordCodexSession({ ...start, terminalId: "terminal-b" });
  assert.equal(service.snapshot().runningCodexSessions?.length, 1, "Standalone workspaces also expose live attachments");
  assert.equal(service.snapshot().workThreads[1]?.codexSessions?.length, 1, "Standalone sessions do not create Work Thread history");
});

test("native titles rename and clear independently of prompt summaries and survive reload", async () => {
  const { service, store, live, path, terminals } = await setup();
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  await store.update((draft) => { draft.sessions[0]!.status = "running"; });
  live.add("terminal-a");
  const start: CodexRecordingEvent = { ...event, terminalId: "terminal-a", runId: "ab".repeat(16) };
  await service.recordCodexSession(start);
  await service.recordCodexSession({ ...start, event: "UserPromptSubmit", title: "Original prompt summary" });
  Object.assign(terminals, { inspectPrograms: async () => [{ sessionId: "terminal-a", programs: ["node", "codex"] }] });
  const close = async () => (await service.inspectTerminalPrograms(["terminal-a"])).running;
  assert.deepEqual(await close(), ["Codex · Original prompt summary"]);
  const title = "完整会话标题🚀".repeat(100);
  await service.recordCodexSession({ ...start, event: "SessionTitle", title });
  assert.deepEqual(await close(), [`Codex · ${title}`]);
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.title, "Original prompt summary");
  assert.equal((await new JsonStore(path).load()).workThreads[0]?.codexSessions?.[0]?.sessionTitle, title);
  await service.recordCodexSession({ ...start, event: "SessionTitle", title: "Renamed" });
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.sessionTitle, "Renamed");
  await service.recordCodexSession({ ...start, event: "SessionTitle", title: "" });
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.sessionTitle, "");
  assert.equal(store.snapshot().workThreads[0]?.codexSessions?.[0]?.title, "Original prompt summary");
  await service.recordCodexSession({ ...start, id: "forked" });
  await service.recordCodexSession({ ...start, event: "SessionTitle", title: "Delayed old title" });
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.codexSessionId, "forked");
  assert.equal(service.snapshot().runningCodexSessions?.[0]?.sessionTitle, undefined);
});

test("legacy metadata and exited shells never invent a running Codex session", async () => {
  const { service } = await setup();
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  await service.recordCodexSession({ ...event, terminalId: "terminal-a" });
  await service.recordCodexSession({ ...event, terminalId: "terminal-a", runId: "ab".repeat(16) });
  assert.deepEqual(service.snapshot().runningCodexSessions, []);
  assert.equal(service.snapshot().workThreads[0]?.codexSessions?.length, 1);
});

test("a preview authorizes one bracketed paste only to the same idle Codex invocation", async () => {
  const { service, store, live } = await setup();
  await service.setDeviceCodexRecording({ deviceId: "local", enabled: true });
  await store.update(d => { d.sessions[0]!.status = "running"; });
  live.add("terminal-a");
  const base = { ...event, terminalId:"terminal-a", runId:"ab".repeat(16) };
  await service.recordCodexSession(base);
  const send = (state: NonNullable<CodexRecordingEvent["activity"]>["state"], turnId?: string) =>
    service.recordCodexSession({ ...base, event:"Activity", activity:{state,turnId} });
  const current = () => service.snapshot().runningCodexSessions?.[0];
  const writes: string[] = [];
  const transfer = new ContextTransfer(() => service.snapshot(), { preparePaste: () => text => writes.push(text) });
  const prepare = () => {
    const {terminalId,runId,codexSessionId,idleVersion} = current()!;
    return transfer.request({action:"prepare",target:{terminalId,runId,codexSessionId,version:idleVersion}});
  };
  const paste = (token: unknown, text = "Notes\n中文", bracketedPaste = true) =>
    transfer.request({action:"paste",token,text,bracketedPaste});
  await send("working","1");
  assert.throws(prepare);
  await send("approval","1");
  assert.throws(prepare);
  await send("completed","1");
  assert.throws(prepare, "A completed turn alone does not authorize paste");
  await send("idle");
  const token = prepare();
  const idleVersion = current()!.idleVersion;
  await send("completed","1");
  assert.equal(current()!.idleVersion, idleVersion, "A delayed outcome leaves confirmed idle intact");
  await send("idle");
  assert.equal(current()!.idleVersion, idleVersion, "Duplicate idle events preserve the preview");
  for (const invalid of [" ", "a\rb", "\x1b[201~", "x".repeat(16385)]) assert.throws(() => paste(token, invalid));
  assert.throws(() => paste(token,"test",false));
  await send("working","2"); await send("idle");
  assert.throws(() => paste(token));
  const cancelled = prepare();
  transfer.request({action:"cancel",token:cancelled});
  assert.throws(() => paste(cancelled));
  const valid = prepare();
  paste(valid);
  assert.throws(() => paste(valid));
  const stale = prepare();
  await service.recordCodexSession({...base,event:"SessionStart",id:"fork"});
  await send("idle");
  assert.throws(() => paste(stale));
  assert.deepEqual(writes,["\x1b[200~Notes\r中文\x1b[201~"]);
});
