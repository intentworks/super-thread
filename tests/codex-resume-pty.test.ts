import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { codexRecordingScript } from "../src/main/runtime/codex-recording-script";
import { codexRecordingCommand } from "../src/main/runtime/codex-recording";
import { loginShellArgs, quoteShellArgument } from "../src/main/runtime/login-shell";

const exec = promisify(execFile);

test("Resume starts automatically after bash/zsh startup and leaves an interactive shell with or without recording", async () => {
  for (const shell of ["/bin/bash", "/bin/zsh"]) for (const recording of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), "superthread-resume-pty-"));
    const bin = join(root, "bin");
    await mkdir(bin);
    const helper = join(root, "collector.py");
    await writeFile(helper, codexRecordingScript);
    const env = { ...process.env, HOME: root, SHELL: shell, ZDOTDIR: root, CODEX_HOME: join(root, ".codex") };
    if (recording) await exec("sh", ["-c", codexRecordingCommand("install")], { env });
    const startup = `export PATH=${quoteShellArgument(bin)}:$PATH\n`;
    await Promise.all([".zshrc", ".bashrc"].map((name) => writeFile(join(root, name), startup)));
    await writeFile(join(root, ".bash_profile"), '. "$HOME/.bashrc"\n');
    await writeFile(join(bin, "codex"), `#!/usr/bin/env python3
import json, sys
if sys.argv[1:3] == ["app-server", "proxy"]:
    sys.exit(1)
assert sys.argv[1:] == ["resume", "saved-session-123"], sys.argv
print("RESUME_READY", flush=True)
assert input() == "hello resume"
print("RESUME_FINISHED", flush=True)
`, { mode: 0o755 });
    const command = "codex resume 'saved-session-123'";
    const driver = `
import json, os, pty, select, signal, sys, time
pid, master = pty.fork()
if pid == 0:
    os.chdir(os.environ["HOME"])
    if sys.argv[2] == "record":
        os.execv(sys.executable, [sys.executable, sys.argv[1], "bootstrap", "ab" * 24, sys.argv[3]])
    shell = os.environ["SHELL"]
    os.execv(shell, [shell] + json.loads(sys.argv[4]))
output = b""
sent_input = sent_shell = False
try:
    end = time.monotonic() + 10
    while time.monotonic() < end:
        if not select.select([master], [], [], 0.1)[0]:
            continue
        try: chunk = os.read(master, 65536)
        except OSError: break
        if not chunk: break
        output += chunk
        if b"RESUME_READY" in output and not sent_input:
            os.write(master, b"hello resume\\r")
            sent_input = True
        if b"RESUME_FINISHED" in output and not sent_shell:
            os.write(master, b"printf 'SHELL_%s\\\\n' READY; type codex; exit\\r")
            sent_shell = True
    sys.stdout.buffer.write(output)
finally:
    try: os.kill(pid, signal.SIGKILL)
    except ProcessLookupError: pass
    os.close(master)
    os.waitpid(pid, 0)
`;
    const { stdout } = await exec("python3", ["-c", driver, helper, recording ? "record" : "plain", command, JSON.stringify(loginShellArgs(command))], {
      env, timeout: 15_000
    });
    assert.match(stdout, /RESUME_READY/, `${shell} recording=${recording}: ${stdout}`);
    assert.match(stdout, /RESUME_FINISHED/);
    assert.match(stdout, /SHELL_READY/);
    if (recording) assert.match(stdout, /codex is a (?:shell )?function/, stdout);
    assert.equal((stdout.match(/RESUME_READY/g) ?? []).length, 1, "The resume command must run once");
  }
});
