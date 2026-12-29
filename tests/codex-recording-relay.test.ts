import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codexRecordingScript } from "../src/main/runtime/codex-recording-script";
import { CodexRecordingDecoder, type CodexRecordingEvent } from "../src/main/runtime/codex-recording";

const exec = promisify(execFile);

test("startup failure falls back once, while a started TUI failure is never relaunched", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-relay-fallback-"));
  const helper = join(directory, "collector.py");
  const bin = join(directory, "bin");
  const audit = join(directory, "audit.jsonl");
  await mkdir(bin);
  await writeFile(helper, codexRecordingScript);
  await writeFile(join(bin, "codex"), `#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
if args == ["app-server", "proxy", "--help"]:
    print("--sock")
elif args == ["app-server", "daemon", "start"]:
    sys.exit(1 if os.environ.get("FAIL_START") == "1" else 0)
else:
    with open(os.environ["RELAY_AUDIT"], "a") as log: log.write(json.dumps(args) + "\\n")
    sys.exit(23 if "--remote" in args else 0)
`, { mode: 0o755 });
  const env = { ...process.env, HOME: directory, CODEX_HOME: join(directory, ".codex"), PATH: `${bin}:${process.env.PATH}`,
    SUPERTHREAD_TERMINAL_TOKEN: "ab".repeat(24), SUPERTHREAD_TERMINAL_TTY: "/dev/null", RELAY_AUDIT: audit };
  const fallback = await exec("python3", [helper, "launch"], { env: { ...env, FAIL_START: "1" } });
  assert.match(fallback.stderr, /running Codex unchanged/);
  await assert.rejects(exec("python3", [helper, "launch"], { env: { ...env, FAIL_START: "0" } }), { code: 23 });
  const launches: string[][] = (await readFile(audit, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(launches.length, 2);
  assert.deepEqual(launches[0], []);
  assert.equal(launches[1]![0], "--remote");
  assert.match(launches[1]![1]!, /^unix:\/\/\/tmp\/st-codex-.*\/rpc.sock$/);
  assert.deepEqual(launches[1]!.slice(2), ["--cd", process.cwd()]);
  await assert.rejects(access(launches[1]![1]!.slice("unix://".length)), { code: "ENOENT" });
});

test("RPC attribution is scoped to each connection, confirmed responses and exact thread IDs", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-observer-"));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  const { stdout } = await exec("python3", ["-c", `
import json, runpy, sys
Observer = runpy.run_path(sys.argv[1])["ConversationObserver"]
records = [[], []]
observers = [Observer(lambda *event: records[0].append(event)), Observer(lambda *event: records[1].append(event))]
def observe(index, message, outgoing=False):
    observers[index].observe(json.dumps(message), outgoing)
for index in (0, 1):
    observe(index, {"id": 1, "method": "thread/start", "params": {"cwd": "/same"}}, True)
    observe(index, {"method": "thread/started", "params": {"thread": {"id": "foreign", "cwd": "/same"}}})
    observe(index, {"id": 99, "result": {"thread": {"id": "foreign", "cwd": "/same"}}})
    observe(index, {"id": 1, "method": "approval/request", "params": {}})
    assert records[index] == []
    observe(index, {"id": 1, "result": {"thread": {"id": "thread-" + str(index), "cwd": "/same", "turns": [{"secret": "historical transcript"}]}}})
    observe(index, {"id": 1, "result": {"thread": {"id": "duplicate", "cwd": "/same"}}})
    observe(index, {"id": 2, "method": "turn/start", "params": {"threadId": "foreign", "input": [{"type": "text", "text": "wrong thread"}]}}, True)
    observe(index, {"id": 2, "result": {"turn": {"id": "foreign-turn"}}})
    observe(index, {"id": 3, "method": "turn/start", "params": {"threadId": "thread-" + str(index), "input": [{"type": "text", "text": " rejected prompt "}]}}, True)
    observe(index, {"id": 3, "error": {"code": -1, "message": "rejected"}})
    observe(index, {"id": 4, "method": "turn/start", "params": {"threadId": "thread-" + str(index), "input": [{"type": "image", "url": "private-image"}, {"type": "text", "text": "  prompt\\n" + str(index)}]}}, True)
    assert len(records[index]) == 1
    observe(index, {"id": 4, "result": {"turn": {"id": "turn"}}})
    assert records[index] == [("thread-" + str(index), "SessionStart", "/same", None), ("thread-" + str(index), "UserPromptSubmit", "/same", "prompt " + str(index))]
    observe(index, {"id": "resume", "method": "thread/resume", "params": {"threadId": "thread-" + str(index)}}, True)
    observe(index, {"id": "resume", "result": {"thread": {"id": "thread-" + str(index), "cwd": "/same"}}})
    observe(index, {"id": "fork", "method": "thread/fork", "params": {"threadId": "thread-" + str(index)}}, True)
    observe(index, {"id": "fork", "result": {"thread": {"id": "fork-" + str(index), "cwd": "/same"}}})
    assert records[index][-1][0] == "fork-" + str(index)
    assert len(records[index]) == 4
    observers[index].observe(b"invalid json", False)
print("ATTRIBUTION_OK")
`, helper]);
  assert.match(stdout, /ATTRIBUTION_OK/);
});

test("native names and rename notifications only update confirmed user threads", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-titles-"));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  const { stdout } = await exec("python3", ["-c", `
import json, runpy, sys
Observer = runpy.run_path(sys.argv[1])["ConversationObserver"]
records = []
observer = Observer(lambda *event: records.append(event))
def observe(message, outgoing=False): observer.observe(json.dumps(message), outgoing)
def rename(thread_id, title): observe({"method": "thread/name/updated", "params": {"threadId": thread_id, "threadName": title}})
rename("owned", "Not confirmed yet")
for method in ("thread/start", "thread/resume", "thread/fork"):
    observe({"id": method, "method": method, "params": {"cwd": "/same"}}, True)
    observe({"id": method, "result": {"thread": {"id": "owned", "cwd": "/same", "name": "完整标题🚀" * 100}}})
    assert records[-1] == ("owned", "SessionTitle", "/same", "完整标题🚀" * 100)
observe({"id": "helper", "method": "thread/start", "params": {"cwd": "/same"}}, True)
observe({"id": "helper", "result": {"thread": {"id": "helper", "cwd": "/same", "ephemeral": True, "name": "Helper title"}}})
count = len(records)
for thread_id in ("foreign", "helper", [], {}): rename(thread_id, "Ignored")
for invalid in (17, {}, "x" * 4097): rename("owned", invalid)
assert len(records) == count
rename("owned", "Renamed title")
assert records[-1] == ("owned", "SessionTitle", "/same", "Renamed title")
for empty in ("", None):
    rename("owned", empty)
    assert records[-1] == ("owned", "SessionTitle", "/same", "")
print("NATIVE_TITLES_OK")
`, helper]);
  assert.match(stdout, /NATIVE_TITLES_OK/);
});

test("ephemeral helper threads never record sessions or prompts, even on the user's connection", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-ephemeral-"));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  const { stdout } = await exec("python3", ["-c", `
import json, runpy, sys
Observer = runpy.run_path(sys.argv[1])["ConversationObserver"]
records = []
observer = Observer(lambda *event: records.append(event))
def observe(message, outgoing=False):
    observer.observe(json.dumps(message), outgoing)
def request(key, method, params):
    observe({"id": key, "method": method, "params": params}, True)
def response(key, result):
    observe({"id": key, "result": result})
title_prompt = "Generate a concise, single-line task title of at most 36 characters and under five words where possible."
for method in ("thread/start", "thread/resume", "thread/fork"):
    for request_flag, response_flag in ((True, None), (True, False), (None, True), (False, True), (True, True)):
        key = str((method, request_flag, response_flag))
        params = {"threadId": "parent", "cwd": "/same"}
        thread = {"id": "helper", "cwd": "/same"}
        if request_flag is not None: params["ephemeral"] = request_flag
        if response_flag is not None: thread["ephemeral"] = response_flag
        request(key, method, params)
        # A concurrent ordinary thread must retain its independent attribution.
        request("user", "thread/start", {"cwd": "/same", "ephemeral": False})
        response(key, {"thread": thread})
        response("user", {"thread": {"id": "user", "cwd": "/same", "ephemeral": False}})
        request("title", "turn/start", {"threadId": "helper", "input": [{"type": "text", "text": title_prompt}]})
        response("title", {"turn": {"id": "title-turn"}})
        request("steer", "turn/steer", {"threadId": "helper", "input": [{"type": "text", "text": "helper follow-up"}]})
        response("steer", {"turnId": "title-turn"})
        assert records == [("user", "SessionStart", "/same", None)], records
        assert "helper" not in observer.threads
        assert not observer.pending
        records.clear()
# Missing/null flags remain compatible with older servers. Prompt text is not a classifier.
for flag in ({}, {"ephemeral": None}, {"ephemeral": False}):
    request("ordinary", "thread/start", {"cwd": "/same", **flag})
    response("ordinary", {"thread": {"id": "ordinary", "cwd": "/same", **flag}})
    request("prompt", "turn/start", {"threadId": "ordinary", "input": [{"type": "text", "text": title_prompt}]})
    response("prompt", {"turn": {"id": "user-turn"}})
    assert records == [("ordinary", "SessionStart", "/same", None), ("ordinary", "UserPromptSubmit", "/same", title_prompt)]
    records.clear()
print("EPHEMERAL_FILTER_OK")
`, helper]);
  assert.match(stdout, /EPHEMERAL_FILTER_OK/);
});

test("shared launches pin new sessions to the terminal directory and preserve explicit or saved directory choices", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-relay-cwd-"));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  const { stdout } = await exec("python3", ["-c", `
import os, runpy, sys
arguments = runpy.run_path(sys.argv[1])["shared_client_args"]
cwd = os.getcwd()
for args in ([], ["Fix the project"], ["--no-alt-screen"], ["--model", "resume"], ["--", "--cd", "prompt text"]):
    assert arguments(args) == ["--cd", cwd] + args
for args in (["resume", "saved-id"], ["fork", "saved-id"], ["resume", "--last"], ["--model", "test", "fork", "--last"]):
    assert arguments(args) == args
for flag in ("-C", "--cd"):
    assert arguments([flag, "../other project", "prompt"]) == [flag, os.path.abspath("../other project"), "prompt"]
    assert arguments(["resume", "saved-id", flag, "../other project"]) == ["resume", "saved-id", flag, os.path.abspath("../other project")]
    assert arguments([flag, "/explicit/project"]) == [flag, "/explicit/project"]
    assert arguments([flag]) == [flag]
for prefix in ("--cd=", "-C", "-C="):
    assert arguments([prefix + "../other project"]) == [prefix + os.path.abspath("../other project")]
    assert arguments([prefix + "/explicit/project"]) == [prefix + "/explicit/project"]
assert arguments(["--config", "--cd"]) == ["--cd", cwd, "--config", "--cd"]
assert arguments(["--cd="]) == ["--cd="]
print("CWD_ARGUMENTS_OK")
`, helper], { cwd: directory });
  assert.match(stdout, /CWD_ARGUMENTS_OK/);
});

test("bash and zsh concurrently record same-directory shared-daemon sessions through private relays", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-relay-pty-"));
  const helper = join(directory, "collector.py");
  const bin = join(directory, "bin");
  const audit = join(directory, "audit.jsonl");
  await mkdir(bin);
  await writeFile(helper, codexRecordingScript);
  await writeFile(join(bin, "codex"), await readFile(new URL("./fixtures/codex-relay-cli.py", import.meta.url), "utf8"), { mode: 0o755 });
  const driver = `
import json, os, pty, select, signal, subprocess, sys, time
children = []
for index, shell in enumerate(("/bin/bash", "/bin/zsh")):
    home = os.path.join(os.environ["HOME"], str(index))
    os.makedirs(home)
    for name in (".bash_profile", ".zshrc"):
        with open(os.path.join(home, name), "w") as f:
            f.write("export PATH=" + os.environ["RELAY_BIN"] + ":$PATH\\n")
    pid, master = pty.fork()
    if pid == 0:
        os.environ.update(HOME=home, CODEX_HOME=os.path.join(home, ".codex"), SHELL=shell, ZDOTDIR=home, RELAY_LABEL=str(index))
        os.chdir(os.environ["RELAY_CWD"])
        os.environ["SUPERTHREAD_CODEX_BOOTSTRAP"] = json.dumps({"token": ("ab" if index == 0 else "cd") * 24, "record": True})
        os.execv(sys.executable, [sys.executable, sys.argv[1], "bootstrap"])
    children.append((pid, master))
try:
    for _, master in children:
        os.write(master, b"codex; echo SHELL_INPUT_OK; exit\\n")
    outputs = [b"", b""]
    active = {master: index for index, (_, master) in enumerate(children)}
    deadline = time.monotonic() + 20
    while active and time.monotonic() < deadline:
        for master in select.select(list(active), [], [], 0.1)[0]:
            try: chunk = os.read(master, 65536)
            except OSError: chunk = b""
            if chunk:
                outputs[active[master]] += chunk
            else:
                active.pop(master)
    print(json.dumps([output.decode(errors="replace") for output in outputs]))
finally:
    for pid, master in children:
        try: os.kill(pid, signal.SIGKILL)
        except ProcessLookupError: pass
        os.close(master)
        os.waitpid(pid, 0)
`;
  const { stdout } = await exec("python3", ["-c", driver, helper], { env: { ...process.env, HOME: directory,
    RELAY_BIN: bin, RELAY_CWD: directory, RELAY_AUDIT: audit }, timeout: 25_000 });
  const outputs: string[] = JSON.parse(stdout);
  const expectedCwd = directory.replace(/^\/var\//, "/private/var/");
  for (const [index, output] of outputs.entries()) {
    assert.match(output, /SHARED_RELAY_OK/, output);
    assert.match(output, /SHELL_INPUT_OK/, output);
    const events: Array<Omit<CodexRecordingEvent, "terminalId">> = [];
    const token = (index === 0 ? "ab" : "cd").repeat(24);
    new CodexRecordingDecoder(token, (event) => events.push(event)).feed(output);
    const runId = events[0]?.runId;
    assert.match(runId!, /^[a-f0-9]{32}$/);
    assert.ok(events.every((item) => item.runId === runId));
    assert.equal(events.at(-1)?.event, "LaunchEnd");
    assert.deepEqual(events.filter(e => e.event === "Activity").map(e => e.activity), [
      {state:"working", turnId:"turn"}, {state:"input", turnId:"turn"}, {state:"completed", turnId:"turn"}, {state:"idle"}
    ]);
    assert.deepEqual(events.filter((item) => item.event !== "LaunchEnd" && item.event !== "Activity").map(({ runId: _, ...item }) => item), [
      { id: `shared-${index}`, event: "SessionStart", cwd: expectedCwd },
      { id: `shared-${index}`, event: "UserPromptSubmit", cwd: expectedCwd, title: `Prompt ${index}` },
      { id: `shared-${index}`, event: "SessionStart", cwd: expectedCwd },
      { id: `fork-${index}`, event: "SessionStart", cwd: expectedCwd }
    ]);
    assert.doesNotMatch(output, /private transcript|foreign-thread/);
  }
  const entries = (await readFile(audit, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(entries.length, 4);
  for (const entry of entries) {
    if (entry.socket) await assert.rejects(access(entry.socket), { code: "ENOENT" });
    if (entry.proxyPid) assert.throws(() => process.kill(entry.proxyPid, 0), { code: "ESRCH" });
  }
});

test("WebSocket observation handles split frames and bounds unsupported messages without controlling transport", async () => {
  const directory = await mkdtemp(join(tmpdir(), "superthread-ws-observer-"));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  const { stdout } = await exec("python3", ["-c", `
import runpy, struct, sys
WebSocketObserver = runpy.run_path(sys.argv[1])["WebSocketObserver"]
class Sink:
    def __init__(self): self.messages = []
    def observe(self, data, outgoing): self.messages.append((bytes(data), outgoing))
def frame(data, outgoing, opcode=1, final=True):
    size = len(data)
    header = bytes(((128 if final else 0) | opcode, (128 if outgoing else 0) | (size if size < 126 else 126 if size <= 65535 else 127)))
    if size >= 126: header += size.to_bytes(2 if size <= 65535 else 8, "big")
    if outgoing:
        mask = b"abcd"
        return header + mask + bytes(value ^ mask[index % 4] for index, value in enumerate(data))
    return header + data
for outgoing in (True, False):
    header = b"GET / HTTP/1.1\\r\\n\\r\\n" if outgoing else b"HTTP/1.1 101 Switching Protocols\\r\\n\\r\\n"
    payload = b'{"id":1}'
    wire = header + frame(payload[:3], outgoing, final=False) + frame(b"ping", outgoing, opcode=9) + frame(payload[3:], outgoing, opcode=0)
    for split in range(len(wire) + 1):
        sink = Sink()
        observer = WebSocketObserver(sink, outgoing)
        observer.feed(wire[:split]); observer.feed(wire[split:])
        assert sink.messages == [(payload, outgoing)], (split, sink.messages)
    sink = Sink()
    observer = WebSocketObserver(sink, outgoing)
    observer.feed(header)
    for size in (200, 70000):
        payload = b"x" * size
        wire = frame(payload, outgoing)
        for offset in range(0, len(wire), 113): observer.feed(wire[offset:offset + 113])
        assert sink.messages[-1] == (payload, outgoing)
    observer.feed(bytes((129, (128 if outgoing else 0) | 127)) + struct.pack("!Q", 100 * 1024 * 1024))
    assert not observer.enabled and not observer.pending
    observer.feed(b"still forwarded by the relay")
print("FRAMING_OK")
`, helper]);
  assert.match(stdout, /FRAMING_OK/);
});

test("activity observes only owned turns and excludes text, duplicates and stale completions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "st-activity-"));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  await exec("python3", ["-c", `
import json, runpy, sys
records = []
observer = runpy.run_path(sys.argv[1])["ConversationObserver"](lambda *args: records.append(args))
observer.message({"id":1, "method":"thread/start", "params":{}}, True)
observer.message({"id":1, "result":{"thread":{"id":"owned", "cwd":"/repo", "status":{"type":"idle"}}}}, False)
def notify(method, thread="owned", **kwargs):
    observer.message({"method":method, "params":{"threadId":thread, **kwargs}}, False)
notify("turn/started", "foreign", turn={"id":"other"})
notify("turn/started", turn={"id":"first", "items":["private"]})
for flag in ["waitingOnApproval", "waitingOnApproval", "waitingOnUserInput"]:
    notify("thread/status/changed", status={"type":"active","activeFlags":[flag]})
notify("turn/started", turn={"id":"second"})
notify("turn/completed", turn={"id":"first", "status":"completed"})
for _ in range(2):
    notify("turn/completed", turn={"id":"second","status":"failed","error":"private"})
notify("turn/completed", turn={"id":"first","status":"completed"})
assert [x[3]["state"] for x in records if x[1]=="Activity"] == ["idle","working","approval","input","working","failed"], records
assert "private" not in str(records)
`, helper]);
});
