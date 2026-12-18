import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { remoteTerminalCommand, remoteTerminalInput } from "../src/main/runtime/remote-terminal";
import { remoteTerminalScript } from "../src/main/runtime/remote-terminal-script";
import { codexRecordingSource } from "../src/main/runtime/codex-recording-script";
import { TerminalScripts } from "../src/main/runtime/terminal-scripts";
import { ProcessCommandRunner } from "../src/main/runtime/command-runner";
import type { DeviceConnection } from "../src/shared/domain";

const exec = promisify(execFile);

test("deploys both versioned Python files through stdin and repairs a missing deployment", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "superthread-terminal-install-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const connection: DeviceConnection = { deviceId: "fixture", transport: "local", config: {} };
  const skill = "规划 \"OKR\"\n";
  let count = 0;
  const scripts = new TerminalScripts(skill, async (_connection, input) => {
    count++;
    return (await new ProcessCommandRunner().run("python3", ["-I", "-"], {
      input, env: { HOME: home, CODEX_HOME: join(home, ".codex") }
    })).stdout;
  });
  assert.deepEqual(await Promise.all([scripts.ensure(connection), scripts.ensure(connection)]), [true, true]);
  assert.equal(await scripts.ensure(connection), true);
  assert.equal(count, 1);
  const supervisor = join(home, scripts.directory, "supervisor.py");
  const collector = join(home, scripts.directory, "collector.py");
  assert.equal(await readFile(supervisor, "utf8"), remoteTerminalScript);
  assert.equal(await readFile(collector, "utf8"), codexRecordingSource(skill));
  assert.equal((await stat(supervisor)).mode & 0o777, 0o600);
  assert.equal((await stat(collector)).mode & 0o777, 0o600);
  assert.notEqual(new TerminalScripts("different skill").directory, scripts.directory);
  await rm(supervisor);
  scripts.forget(connection);
  assert.equal(await scripts.ensure(connection), true);
  assert.equal(await readFile(supervisor, "utf8"), remoteTerminalScript);
  assert.equal(count, 2);
  assert.match(await scripts.installRecording(connection), /Installed/);
  assert.equal(await readFile(join(home, ".superthread/integrations/codex/collector.py"), "utf8"), codexRecordingSource(skill));
});

test("missing Python fails visibly instead of starting an unsupervised remote shell", async () => {
  await assert.rejects(exec("/bin/sh", ["-c", remoteTerminalCommand(".superthread/test", "ab".repeat(24))], {
    env: { PATH: "/superthread-no-python" }
  }), (error: unknown) => {
    const result = error as Error & { code: number; stdout: string; stderr: string };
    assert.equal(result.code, 127);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /cleanup requires Python 3/);
    return true;
  });
});

test("input frames preserve Unicode, control keys and large pastes without protocol collisions", () => {
  const input = '中文\r\x03\x1b[A["ping"]\n' + "🙂".repeat(5000);
  const frames = remoteTerminalInput(input).trim().split("\n").map((line) => JSON.parse(line) as string[]);
  assert.ok(frames.length > 1);
  assert.ok(frames.every(([type, value]) => type === "input" && Buffer.from(value!, "base64").length <= 4096));
  assert.equal(Buffer.concat(frames.map(([, value]) => Buffer.from(value!, "base64"))).toString(), input);
});

const driver = String.raw`
import base64, fcntl, json, os, pty, re, select, signal, struct, subprocess, sys, termios, time
root, mode = sys.argv[1:]
worker = os.path.join(root, "worker.py")
with open(worker, "w") as file:
    file.write("import os, signal, sys, time\n"
        "signal.signal(signal.SIGHUP, signal.SIG_IGN)\n"
        "signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
        "open(sys.argv[1], 'w').write(str(os.getpid()))\n"
        "if len(sys.argv) > 2: os.kill(os.getpid(), signal.SIGSTOP)\n"
        "while True: time.sleep(0.1)\n")
unrelated = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"], start_new_session=True)
pid, master = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))
    os.environ.update(HOME=root, SHELL="/bin/bash")
    os.execv(sys.executable, [sys.executable, os.path.join(root, "supervisor.py"),
        "superthread-terminal;test;", "1.2"])
output = b""
def pump(seconds=0.05):
    global output
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if not select.select([master], [], [], 0.02)[0]: continue
        try: chunk = os.read(master, 65536)
        except OSError: return
        if not chunk: return
        output += chunk
def send(message):
    os.write(master, json.dumps(message).encode() + b"\n")
def input_bytes(data):
    send(["input", base64.b64encode(data).decode()])
def wait_for(predicate, timeout=5):
    until = time.monotonic() + timeout
    while time.monotonic() < until:
        pump()
        if predicate(): return
        send(["ping"])
    raise AssertionError(output[-4000:])
def running(process):
    result = subprocess.run(["ps", "-o", "stat=", "-p", str(process)], capture_output=True, text=True)
    return bool(result.stdout.strip()) and not result.stdout.strip().startswith("Z")
jobs = []
try:
    wait_for(lambda: b"superthread-terminal;test;ready\x07" in output)
    init = b'\x1esuperthread-terminal;test;init;{"cols":80,"rows":24,"record":false}\n'
    # Send an early keystroke and a framed resize in the same chunk as init.
    initial = b'["resize",90,25]\n' if mode == "close" else b""
    os.write(master, b"early keystroke" + init + initial)
    wait_for(lambda: re.search(rb"superthread-terminal;test;(\d+)\x07", output))
    assert init not in output, "The outer PTY echoed startup configuration"
    if mode == "close":
        input_bytes(b"stty size\r")
        wait_for(lambda: b"\r\n25 90\r\n" in output)
    shell = int(re.search(rb"superthread-terminal;test;(\d+)\x07", output).group(1))
    if mode == "timeout":
        input_bytes(b"stty size\r")
        wait_for(lambda: b"\r\n24 80\r\n" in output)
    send(["resize", 117, 43])
    input_bytes(b"stty size; printf 'UTF_%s\\n' '\xe4\xb8\xad\xe6\x96\x87'\r")
    wait_for(lambda: b"43 117" in output and b"UTF_\xe4\xb8\xad\xe6\x96\x87" in output)
    # Survive multiple leases while only the existing transport carries heartbeats.
    until = time.monotonic() + 1.5
    while time.monotonic() < until:
        send(["ping"])
        pump(0.1)
    assert running(shell)
    # Ctrl-C still reaches the inner foreground process group, not the supervisor.
    input_bytes(b"sleep 30\r")
    pump(0.1)
    input_bytes(b"\x03")
    input_bytes(b"printf 'CONTROL_%s\\n' READY\r")
    wait_for(lambda: b"CONTROL_READY" in output)
    for name, stopped in [("background", False), ("stopped", True), ("foreground", False)]:
        if mode == "exit" and name == "foreground": continue
        path = os.path.join(root, name)
        command = "%s %s %s%s%s\r" % (sys.executable, worker, path, " stop" if stopped else "", " &" if name != "foreground" else "")
        input_bytes(command.encode())
        wait_for(lambda: os.path.exists(path) and os.path.getsize(path) > 0)
        jobs.append(int(open(path).read()))
    assert all(running(job) for job in jobs)
    if mode == "close": send(["close"])
    elif mode == "hangup": os.kill(pid, signal.SIGHUP)
    elif mode == "exit": input_bytes(b"exec /bin/sh -c 'exit 7'\r")
    elif mode == "backpressure":
        input_bytes(b"\x03")  # worker ignores TERM/HUP, but accepts SIGINT
        input_bytes(b"yes flooded-output\r")
        time.sleep(2)  # Do not read the outer PTY: lease must still expire.
    # Otherwise simulate a sleeping laptop: leave SSH tty open, stop heartbeats.
    until = time.monotonic() + 6
    while time.monotonic() < until:
        pump()
        ended, status = os.waitpid(pid, os.WNOHANG)
        if ended:
            if mode == "exit": assert os.WEXITSTATUS(status) == 7, status
            pid = None
            break
    assert pid is None, "Supervisor did not exit"
    assert all(not running(job) for job in jobs), "Owned jobs survived cleanup"
    assert unrelated.poll() is None, "Another session was killed"
    print("VERIFIED " + mode)
finally:
    if pid is not None:
        try: os.kill(pid, signal.SIGKILL)
        except OSError: pass
        os.waitpid(pid, 0)
    for job in jobs:
        try: os.kill(job, signal.SIGKILL)
        except OSError: pass
    unrelated.kill()
    unrelated.wait()
    os.close(master)
`;

for (const mode of ["timeout", "close", "hangup", "backpressure", "exit"]) {
  test(`remote supervisor cleans only its own foreground/background/stopped jobs on ${mode}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "superthread-remote-terminal-"));
    try {
      // Exercise a resize sent while the shell child is still starting.
      const slowChildStartup = mode === "close"
        ? "import os, time\nos.register_at_fork(after_in_child=lambda: time.sleep(0.5))\n"
        : "";
      await writeFile(join(root, "supervisor.py"), slowChildStartup + remoteTerminalScript);
      const { stdout } = await exec("python3", ["-c", driver, root, mode], { timeout: 20_000, maxBuffer: 1024 * 1024 });
      assert.match(stdout, new RegExp(`VERIFIED ${mode}`));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
