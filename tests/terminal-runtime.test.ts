import assert from "node:assert/strict";
import test from "node:test";
import type { IPty } from "node-pty";
import { foregroundProcessIsBusy, sshTerminalArgs, TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import type { Device, DeviceConnection, Session, Workspace } from "../src/shared/domain";
import { CODEX_FRAME_PREFIX } from "../src/main/runtime/codex-recording";
import { terminalProcessArgs, terminalPrograms, TerminalPidDecoder, terminalForegroundProcessArgs, terminalForegroundPrograms } from "../src/main/runtime/terminal-processes";
import { REMOTE_HEARTBEAT_MS, remoteTerminalControl, remoteTerminalInput, remoteTerminalStart } from "../src/main/runtime/remote-terminal";

const session: Session = { id: "terminal", workspaceId: "workspace", name: "Terminal", status: "running", kind: "shell", shell: "ssh", createdAt: "now" };
const device: Device = { id: "remote", name: "Remote", type: "remote", status: "online", createdAt: "now" };
const connection: DeviceConnection = { deviceId: device.id, transport: "ssh", config: { host: "never-connected.invalid", user: "builder", port: 2222 } };
const workspace = { id: "workspace", path: "/tmp/demo worktree" } as Workspace;

function testRuntime(...args: [ConstructorParameters<typeof TerminalRuntime>[0]?, ConstructorParameters<typeof TerminalRuntime>[1]?, ConstructorParameters<typeof TerminalRuntime>[2]?]) {
  return new TerminalRuntime(args[0], args[1], args[2], undefined, async () => "[SuperThread] Terminal scripts ready.");
}

const announcement = (nonce: string, value: "ready" | number) => `\x1b]777;superthread-terminal;${nonce};${value}\x07`;
const nonceFrom = (command: string) => /superthread-terminal;([a-f0-9]{48});/.exec(command)![1]!;

function fakePty() {
  let onData: (data: string) => void = () => {};
  let onExit: (event: { exitCode: number }) => void = () => {};
  const input: string[] = [];
  const sizes: number[][] = [];
  const instance = {
    pid: 123, onData: (callback: typeof onData) => { onData = callback; },
    onExit: (callback: typeof onExit) => { onExit = callback; },
    write: (data: string) => { input.push(data); },
    resize: (cols: number, rows: number) => { sizes.push([cols, rows]); },
    kill: () => onExit({ exitCode: 0 })
  } as unknown as IPty;
  return { instance, input, sizes, output: (data: string) => onData(data) };
}

test("remote terminals use one SSH PTY and never schedule background probes", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminal = fakePty();
  const spawns: Array<{ program: string; args: string[] | string }> = [];
  let probes = 0;
  const runtime = testRuntime(async () => { probes++; return ""; }, (program, args) => {
    spawns.push({ program, args: args! });
    return terminal.instance;
  });
  await runtime.create(session, workspace, device, connection);
  terminal.output("prompt ready\r\n");
  assert.deepEqual(runtime.attach(session.id), { data: "prompt ready\r\n", sequence: 1 });
  // Reattaching after a renderer/window disconnect must not create another PTY.
  runtime.attach(session.id);
  runtime.write(session.id, "echo hi\r");
  runtime.resize(session.id, 120, 40);
  t.mock.timers.tick(86_400_000);
  assert.equal(probes, 0);
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0]?.program, "ssh");
  assert.doesNotMatch(String(spawns[0]?.args), /-lic|superthread-pid|codex|tmux/);
  assert.deepEqual(terminal.input, ["echo hi\r"]);
  assert.deepEqual(terminal.sizes, [[120, 40]]);
  assert.equal(runtime.has(session.id), true);
  runtime.kill(session.id);
  assert.equal(runtime.has(session.id), false);
});

test("Agent launch commands use the interactive login shell and preserve arguments", async () => {
  const terminal = fakePty();
  let program = "";
  let args: string[] = [];
  const runtime = testRuntime(undefined, (nextProgram, nextArgs) => {
    program = nextProgram;
    args = nextArgs as string[];
    return terminal.instance;
  });
  await runtime.create({ ...session, id: "agent-terminal" }, { ...workspace, path: "/tmp/agent workspace" }, { ...device, id: "local", type: "local" }, { ...connection, deviceId: "local", transport: "local", config: {} }, undefined, undefined, "'codex' '--profile' 'research mode'");
  assert.equal(program, process.env.SHELL || "/bin/zsh");
  assert.deepEqual(args.slice(0, 2), ["-lic", "'codex' '--profile' 'research mode'\nexec \"${SHELL:-/bin/sh}\" -l"]);
  runtime.kill("agent-terminal");
});

test("runtime refuses removed managed kinds before spawning", async () => {
  let spawns = 0;
  const runtime = testRuntime(undefined, () => { spawns++; return fakePty().instance; });
  for (const kind of ["tmux", "codex"]) {
    await assert.rejects(runtime.create({ ...session, kind } as unknown as Session, workspace, device, connection), /Only shell/);
  }
  assert.equal(spawns, 0);
});

test("Codex resume launches once through the login shell on the existing SSH connection", async () => {
  const terminal = fakePty();
  const spawns: string[][] = [];
  const runtime = testRuntime(undefined, (_program, args) => {
    spawns.push(args as string[]);
    return terminal.instance;
  });
  await runtime.create(session, workspace, device, connection, "recorded-session");
  assert.equal(spawns.length, 1);
  assert.doesNotMatch(spawns[0]!.at(-1)!, /codex resume|recorded-session|-lic|b64decode/);
  assert.match(spawns[0]!.at(-1)!, /^cd '\/tmp\/demo worktree'/);
  assert.deepEqual(terminal.input, [], "Startup must not race input against shell/SSH initialization");
  runtime.attach(session.id);
  runtime.resize(session.id, 80, 24);
  const nonce = nonceFrom(spawns[0]!.at(-1)!);
  terminal.output(announcement(nonce, "ready"));
  terminal.output(announcement(nonce, "ready"));
  assert.deepEqual(terminal.input, [remoteTerminalStart(nonce, { cols: 80, rows: 24, record: false, resumeId: "recorded-session" })]);
  assert.equal(spawns.length, 1);
  runtime.kill(session.id);
});

test("enabled SSH terminals capture only their own metadata on the existing PTY without activity probes", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminal = fakePty();
  let command = "";
  let probes = 0;
  const runtime = testRuntime(async () => { probes++; return ""; }, (program, args) => {
    assert.equal(program, "ssh");
    command = (args as string[]).at(-1)!;
    return terminal.instance;
  });
  const events: unknown[] = [];
  runtime.on("codex-recording", (event) => events.push(event));
  const document = { id: "ab".repeat(32), secret: "cd".repeat(32), port: 47000 };
  await runtime.create(session, workspace, { ...device, codexRecordingEnabled: true }, connection, undefined, document);
  assert.ok(!command.includes(document.id) && !command.includes(document.secret));
  assert.doesNotMatch(command, /b64decode|collector\.py|bootstrap/);
  const nonce = nonceFrom(command);
  terminal.output(announcement(nonce, "ready"));
  const config = JSON.parse(terminal.input[0]!.split(";init;")[1]!);
  assert.deepEqual(config.document, document);
  const token: string = config.token;
  assert.match(token, /^[a-f0-9]{48}$/);
  assert.ok(!command.includes(token));
  assert.match(command, /^cd '\/tmp\/demo worktree' && /);
  assert.match(command, /then exec python3/);
  const metadata = { token, id: "remote-conversation", cwd: "/tmp/demo worktree", event: "UserPromptSubmit", title: "A remote session" };
  const frame = CODEX_FRAME_PREFIX + Buffer.from(JSON.stringify(metadata)).toString("base64") + "\x07";
  terminal.output("before" + frame.slice(0, 18));
  terminal.output(frame.slice(18) + "after");
  assert.deepEqual(runtime.attach(session.id), { data: "beforeafter", sequence: 2 });
  assert.deepEqual(events, [{ terminalId: session.id, id: metadata.id, cwd: metadata.cwd, event: metadata.event, title: metadata.title }]);
  const activity = { id: metadata.id, event:"Activity", runId:"ab".repeat(16), cwd: metadata.cwd, activity:{state:"idle"} };
  const status = CODEX_FRAME_PREFIX + Buffer.from(JSON.stringify({token, ...activity})).toString("base64") + "\x07";
  terminal.output(status.slice(0, 28));
  terminal.output(status.slice(28));
  assert.deepEqual(events.at(-1), { ...activity, terminalId:session.id });
  assert.equal(runtime.attach(session.id).data, "beforeafter");
  const deliver = runtime.preparePaste(session.id)!;
  const text = "\x1b[200~line 1\rline 2\x1b[201~";
  deliver(text);
  assert.equal(terminal.input.at(-1), remoteTerminalInput(text));
  t.mock.timers.tick(60_000);
  assert.equal(probes, 0);
  runtime.kill(session.id);
  assert.throws(() => deliver(text), /changed/);
});

test("remote heartbeat waits for readiness, frames input/resize, survives detach and stops on close", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminal = fakePty();
  let command = "";
  let spawns = 0;
  const runtime = testRuntime(undefined, (_program, args) => {
    spawns++;
    command = (args as string[]).at(-1)!;
    return terminal.instance;
  });
  await runtime.create(session, workspace, device, connection);
  t.mock.timers.tick(REMOTE_HEARTBEAT_MS * 2);
  assert.deepEqual(terminal.input, [], "Never send control frames to SSH authentication prompts");
  runtime.write(session.id, "password\r");
  assert.deepEqual(terminal.input, ["password\r"]);
  runtime.resize(session.id, 117, 43);
  const nonce = nonceFrom(command);
  const frame = announcement(nonce, 456);
  terminal.output(frame);
  assert.equal(terminal.input.length, 1, "PID is accepted after init only");
  const ready = announcement(nonce, "ready");
  terminal.output(ready.slice(0, 20));
  assert.equal(terminal.input.length, 1);
  terminal.output(ready.slice(20));
  assert.equal(terminal.input[1], remoteTerminalStart(nonce, { cols: 117, rows: 43, record: false }));
  runtime.write(session.id, "before shell PID\r");
  assert.equal(terminal.input[2], remoteTerminalInput("before shell PID\r"));
  terminal.output(frame);
  assert.equal(terminal.input[3], remoteTerminalControl("ping"));
  assert.deepEqual(runtime.attach(session.id), { data: "", sequence: 0 });
  runtime.write(session.id, "中文\r\x03");
  assert.equal(terminal.input.at(-1), remoteTerminalInput("中文\r\x03"));
  runtime.resize(session.id, 80, 24);
  assert.equal(terminal.input.at(-1), remoteTerminalControl("resize", 80, 24));
  terminal.output(frame); // Repeated announcements must not add timers.
  const count = terminal.input.length;
  runtime.attach(session.id);
  t.mock.timers.tick(REMOTE_HEARTBEAT_MS * 3);
  assert.equal(terminal.input.length, count + 3);
  assert.equal(spawns, 1);
  runtime.kill(session.id);
  assert.equal(terminal.input.at(-1), remoteTerminalControl("close"));
  const closedCount = terminal.input.length;
  t.mock.timers.tick(REMOTE_HEARTBEAT_MS * 3);
  runtime.write(session.id, "late input");
  assert.equal(terminal.input.length, closedCount);
});

test("local activity sampling emits command completion and ignores a late result after exit", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminal = fakePty();
  let output = "123 456";
  let pending: ((value: string) => void) | undefined;
  const runtime = testRuntime(async (program) => {
    assert.equal(program, "ps");
    if (output === "pending") return new Promise<string>((resolve) => { pending = resolve; });
    return output;
  }, () => terminal.instance);
  const events: unknown[] = [];
  runtime.on("activity", (event) => events.push(event));
  await runtime.create(session, workspace, { ...device, type: "local" }, { ...connection, transport: "local", config: {} });
  await Promise.resolve();
  output = "123 123";
  t.mock.timers.tick(1000);
  await Promise.resolve();
  assert.deepEqual(events, [
    { sessionId: session.id, activityStatus: "busy", resultReady: false },
    { sessionId: session.id, activityStatus: "idle", resultReady: true }
  ]);
  output = "pending";
  t.mock.timers.tick(1000);
  runtime.kill(session.id);
  pending?.("123 456");
  await Promise.resolve();
  assert.equal(events.length, 2);
});

test("local terminals remain usable when the Codex helper cannot be deployed", async () => {
  const terminal = fakePty();
  const runtime = new TerminalRuntime(async () => "123 123", (program, args, options) => {
    assert.equal(program, "/bin/sh");
    assert.match((args as string[]).at(-1)!, /Codex recording unavailable.*exec/);
    assert.equal(options.env?.SUPERTHREAD_CODEX_BOOTSTRAP, undefined);
    return terminal.instance;
  }, undefined, undefined, async () => { throw new Error("Home directory is read-only"); });
  await runtime.create(session, workspace, { ...device, type: "local", codexRecordingEnabled: true }, { ...connection, transport: "local", config: {} });
  runtime.write(session.id, "echo ok\r");
  assert.deepEqual(terminal.input, ["echo ok\r"]);
  runtime.kill(session.id);
});

test("attach returns an empty baseline for a missing session", () => {
  assert.deepEqual(new TerminalRuntime().attach("missing"), { data: "", sequence: 0 });
});

test("foreground process groups distinguish an idle shell from an occupying command", () => {
  assert.equal(foregroundProcessIsBusy("123 123"), false);
  assert.equal(foregroundProcessIsBusy("123 456"), true);
  assert.equal(foregroundProcessIsBusy(""), false);
});

test("remote terminals retain SSH connection timeout and keepalives", () => {
  assert.deepEqual(sshTerminalArgs(connection, "run remote shell"), [
    "-t", "-o", "ConnectTimeout=5", "-o", "ServerAliveInterval=5", "-o", "ServerAliveCountMax=3",
    "-p", "2222", "builder@never-connected.invalid", "run remote shell"
  ]);
});

test("process inspection excludes an idle login shell, includes foreground/background/stopped jobs and ignores zombies", () => {
  const root = "123 1 Ss /bin/zsh\n";
  assert.deepEqual(terminalPrograms(root, 123), []);
  assert.deepEqual(terminalPrograms("123 1 Ss -zsh -l\n124 123 S python3 /tmp/test.py --name foo", 123), ["python3 /tmp/test.py --name foo"]);
  assert.deepEqual(terminalPrograms("123 1 S powershell.exe\tPowerShell -NoExit\n124 123 R node.exe\tnode app.js", 123), ["node app.js"]);
  assert.deepEqual(terminalPrograms(root + "124 123 S node\n125 124 S node\n126 123 T vim\n127 123 Z sleep\n128 999 S other\n", 123), ["node", "vim"]);
  assert.deepEqual(terminalPrograms("123 1 S /usr/bin/python3\n", 123), ["python3"]);
  assert.deepEqual(terminalPrograms("123 1 S -bash\n", 123), []);
  assert.deepEqual(terminalPrograms("123 1 S (bash)\n124 123 S (sleep)\n", 123), ["sleep"]);
  assert.throws(() => terminalPrograms("malformed", 123), /not found/);
});

test("foreground occupancy excludes background and stopped jobs after the shell regains input", () => {
  const jobs = "124 123 124 124 S /usr/bin/node\n125 124 124 124 S /usr/bin/node\n126 123 126 124 S /bin/sleep\n127 123 127 124 T /usr/bin/vim\n128 123 124 124 Z dead\n129 999 124 124 S unrelated\n";
  assert.deepEqual(terminalForegroundPrograms("123 1 123 124 Ss /bin/zsh\n" + jobs, 123), ["node"]);
  assert.deepEqual(terminalForegroundPrograms("123 1 123 123 Ss /bin/zsh\n" + jobs, 123), []);
  assert.deepEqual(terminalForegroundPrograms("123 1 123 127 Ss /bin/zsh\n" + jobs, 123), []);
  assert.deepEqual(terminalForegroundPrograms("123 1 123 124 Ss /bin/zsh\n124 123 124 124 S node server.js --port 3000\n", 123), ["node server.js --port 3000"]);
  assert.throws(() => terminalForegroundPrograms("123 1 123 -1 Ss /bin/zsh\n", 123), /unavailable/);
  assert.throws(() => terminalForegroundPrograms("unsupported output", 123), /not found/);
});

test("local Activity reads foreground groups, while quit retains its complete process-tree check", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminal = fakePty();
  let occupied = true;
  const runtime = testRuntime(async (_program, args) => {
    if (args[0] !== "-A") return "123 123";
    if (args === terminalForegroundProcessArgs) {
      return `123 1 123 ${occupied ? 124 : 123} Ss /bin/zsh\n124 123 124 124 S node server.js --port 3000\n125 123 125 123 T vim\n`;
    }
    assert.deepEqual(args, terminalProcessArgs);
    return "123 1 Ss /bin/zsh\n124 123 S node\n125 123 T vim\n";
  }, () => terminal.instance);
  await runtime.create(session, workspace, { ...device, type: "local" }, { ...connection, transport: "local" });
  assert.ok(terminalForegroundProcessArgs.includes("-ww"));
  assert.ok(terminalForegroundProcessArgs.includes("args="));
  assert.deepEqual((await runtime.inspectForegroundPrograms())[0]?.programs, ["node server.js --port 3000"]);
  occupied = false;
  assert.deepEqual((await runtime.inspectForegroundPrograms())[0]?.programs, []);
  assert.deepEqual((await runtime.inspectPrograms())[0]?.programs, ["node", "vim"]);
  runtime.kill(session.id);
});

test("Windows Activity distinguishes server commands and falls back to the executable when unavailable", async () => {
  const terminal = fakePty();
  let script = "";
  const runtime = new TerminalRuntime(async (_program, args) => {
    script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
    return "123 1 R powershell.exe\tPowerShell -NoExit\n124 123 R node.exe\tnode server.js --port 3000\n" +
      "125 123 R node.exe\tnode server.js --port 3001\n126 123 R helper.exe\t\n127 1 R unrelated.exe\tother";
  }, () => terminal.instance, undefined, undefined, undefined, () => true);
  await runtime.create(session, workspace, { ...device, type: "local" }, { ...connection, transport: "local" });
  const [inspection] = await runtime.inspectForegroundPrograms();
  assert.match(script, /\$_\.CommandLine/);
  assert.deepEqual(inspection?.programs,
    ["node server.js --port 3000", "node server.js --port 3001", "helper.exe"]);
  runtime.kill(session.id);
});

test("remote foreground checks batch by device and do not schedule SSH probes", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminals = [fakePty(), fakePty()];
  let created = 0;
  let probes = 0;
  const runtime = testRuntime(undefined, (_program, args) => {
    const terminal = terminals[created++]!;
    const token = /superthread-terminal;([a-f0-9]{48});/.exec((args as string[]).at(-1)!)![1];
    const pid = created === 1 ? 456 : 789;
    queueMicrotask(() => terminal.output(announcement(token!, "ready") + announcement(token!, pid)));
    return terminal.instance;
  }, async (_connection, args) => {
    probes++;
    assert.deepEqual(args, terminalForegroundProcessArgs);
    return "456 1 456 500 Ss bash\n500 456 500 500 S node\n789 1 789 789 Ss zsh\n790 789 790 789 T vim\n";
  });
  await runtime.create(session, workspace, device, connection);
  await runtime.create({ ...session, id: "idle" }, workspace, device, connection);
  await Promise.resolve();
  assert.deepEqual((await runtime.inspectForegroundPrograms()).map((item) => item.programs), [["node"], []]);
  t.mock.timers.tick(60_000);
  assert.equal(probes, 1);
  runtime.kill(session.id); runtime.kill("idle");
});

test("remote PID announcement is stripped across every chunk boundary and accepts only its own token", () => {
  const token = "ab".repeat(24);
  const frame = `\x1b]777;superthread-terminal;${token};456\x07`;
  for (let split = 0; split <= frame.length; split++) {
    const pids: number[] = [];
    const decoder = new TerminalPidDecoder(token, (pid) => pids.push(pid));
    assert.equal(decoder.feed("before" + frame.slice(0, split)) + decoder.feed(frame.slice(split) + "after"), "beforeafter");
    assert.deepEqual(pids, [456]);
  }
  const pids: number[] = [];
  const decoder = new TerminalPidDecoder(token, (pid) => pids.push(pid));
  decoder.feed(frame.replace(token, "cd".repeat(24)) + frame.replace("456", "-1"));
  assert.deepEqual(pids, []);
});

test("close inspections take fresh snapshots, group SSH queries by device and do not change remote activity", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminals = [fakePty(), fakePty()];
  let remoteProbes = 0;
  let fail = false;
  let snapshot = "456 1 Ss /bin/bash\n789 1 Ss /bin/zsh\n900 456 S node\n";
  let created = 0;
  const activities: unknown[] = [];
  const runtime = testRuntime(async () => { throw new Error("No local SSH activity checks"); }, (_program, args) => {
    const terminal = terminals[created++]!;
    const command = (args as string[]).at(-1)!;
    const token = /superthread-terminal;([a-f0-9]{48});/.exec(command)![1];
    // onData is attached after spawn returns.
    queueMicrotask(() => terminal.output(announcement(token!, "ready") + announcement(token!, created === 1 ? 456 : 789) + "prompt"));
    return terminal.instance;
  }, async (actual) => {
    assert.deepEqual(actual, connection);
    remoteProbes++;
    if (fail) throw new Error("SSH timed out");
    return snapshot;
  });
  runtime.on("activity", (event) => activities.push(event));
  await runtime.create(session, workspace, device, connection);
  await Promise.resolve();
  await runtime.create({ ...session, id: "idle" }, workspace, device, connection);
  await Promise.resolve();
  assert.deepEqual(runtime.attach(session.id), { data: "prompt", sequence: 1 });
  assert.deepEqual(await runtime.inspectPrograms(), [
    { sessionId: session.id, programs: ["node"], error: undefined },
    { sessionId: "idle", programs: [], error: undefined }
  ]);
  assert.equal(remoteProbes, 1);
  snapshot = "456 1 Ss /bin/bash\n789 1 Ss /bin/zsh\n";
  assert.deepEqual((await runtime.inspectPrograms([session.id]))[0]?.programs, []);
  assert.equal(remoteProbes, 2);
  t.mock.timers.tick(60_000);
  assert.equal(remoteProbes, 2);
  assert.deepEqual(activities, []);
  fail = true;
  assert.deepEqual((await runtime.inspectPrograms()).map((item) => [item.programs, item.error]), [[[], "SSH timed out"], [[], "SSH timed out"]]);
  assert.equal(remoteProbes, 3);
  runtime.kill(session.id);
  runtime.kill("idle");
});

test("local close inspection uses the current process tree instead of stale activity and ignores exits during a query", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminal = fakePty();
  let snapshot: string | Promise<string> = "123 1 Ss /bin/zsh\n124 123 S sleep\n";
  const runtime = testRuntime(async (_program, args) => {
    if (args[0] !== "-A") return "123 123";
    assert.deepEqual(args, terminalProcessArgs);
    return snapshot;
  }, () => terminal.instance);
  await runtime.create(session, workspace, { ...device, type: "local" }, { ...connection, transport: "local" });
  assert.deepEqual((await runtime.inspectPrograms())[0]?.programs, ["sleep"]);
  snapshot = "123 1 Ss /bin/zsh\n";
  assert.deepEqual((await runtime.inspectPrograms())[0]?.programs, []);
  let finish!: (value: string) => void;
  snapshot = new Promise<string>((resolve) => { finish = resolve; });
  const pending = runtime.inspectPrograms();
  runtime.kill(session.id);
  finish("123 1 Ss /bin/zsh\n124 123 S sleep\n");
  assert.deepEqual(await pending, []);
});

test("failed checks and connecting SSH shells are reported as unchecked, never as running programs", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const terminal = fakePty();
  const runtime = testRuntime(async () => { throw new Error("ps unavailable"); }, () => terminal.instance);
  await runtime.create(session, workspace, device, connection);
  assert.match((await runtime.inspectPrograms())[0]!.error!, /still connecting/);
  runtime.kill(session.id);
  await runtime.create(session, workspace, { ...device, type: "local" }, { ...connection, transport: "local" });
  const result = (await runtime.inspectPrograms())[0]!;
  assert.deepEqual(result.programs, []);
  assert.equal(result.error, "ps unavailable");
  runtime.kill(session.id);
});
