import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { ProcessCommandRunner } from "../src/main/runtime/command-runner";
import { appendTrackingGitConfig, GitTrackingDecoder, installGitTracking, trackingEnvironment } from "../src/main/runtime/git-commit-tracking";
import { remoteTerminalStart } from "../src/main/runtime/remote-terminal";
import { remoteTerminalScript } from "../src/main/runtime/remote-terminal-script";
import { quoteShellArgument } from "../src/main/runtime/login-shell";

const runSupervisorCommit = String.raw`
import base64, errno, os, pty, select, signal, sys, time
repo, supervisor, init = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.chdir(repo)
    os.environ["SHELL"] = "/bin/sh"
    os.execv(sys.executable, [sys.executable, supervisor, "superthread-terminal;probe;", "5"])
output = b""
started = False
deadline = time.monotonic() + 10
try:
    while time.monotonic() < deadline:
        if not select.select([fd], [], [], 0.1)[0]:
            continue
        try:
            chunk = os.read(fd, 65536)
        except OSError as error:
            if error.errno != errno.EIO:
                raise
            break
        if not chunk:
            break
        output += chunk
        if not started and b"superthread-terminal;probe;ready\x07" in output:
            os.write(fd, base64.b64decode(init))
            started = True
    sys.stdout.buffer.write(output)
finally:
    if not os.waitpid(pid, os.WNOHANG)[0]:
        os.kill(pid, signal.SIGTERM)
        os.waitpid(pid, 0)
    os.close(fd)
`;

for (const legacy of [false, true]) {
  test(`${legacy ? "Compatibility" : "Named"} hooks attribute Main commits and preserve repository hooks`, async t => {
    const windows = process.platform === "win32";
    if (legacy && windows) { t.skip("Compatibility hooks use the Unix shell"); return; }
    const runner = new ProcessCommandRunner();
    try {
      await runner.run(windows ? "python" : "python3", ["--version"]);
      if (!legacy) await runner.run("git", ["-c", "hook.superthread-probe.event=post-commit",
        "-c", "hook.superthread-probe.command=true", "hook", "list", "post-commit"]);
    } catch { t.skip("Missing Python 3 or named hook support"); return; }

    const root = await mkdtemp(join(tmpdir(), "superthread-git-tracking-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    if (legacy) {
      // Exercise the old-Git path in CI even when its Git supports named hooks.
      const { stdout: git } = await runner.run("sh", ["-c", "command -v git"]);
      const bin = join(root, "bin");
      await mkdir(bin);
      await writeFile(join(bin, "git"), `#!/bin/sh
if [ "$5" = hook ] && [ "$6" = list ]; then exit 129; fi
exec ${quoteShellArgument(git)} "$@"
`, { mode: 0o755 });
      const previousPath = process.env.PATH;
      process.env.PATH = [bin, previousPath].join(delimiter);
      t.after(() => { if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath; });
    }
    const repo = join(root, "shared [repo]");
    const hooks = join(repo, "user hooks");
    await runner.run("git", ["init", repo]);
    await mkdir(hooks);
    await writeFile(join(hooks, "post-commit"), "#!/bin/sh\necho USER_HOOK\n", { mode: 0o755 });
    await runner.run("git", ["-C", repo, "config", "core.hooksPath", "user hooks"]);
    const installation = await installGitTracking({ deviceId: "test", transport: "local", config: {} },
      windows, join(root, "integration"));
    assert.equal(Boolean(installation.legacyConfig), legacy);
    const tokenA = "a".repeat(48);
    const tokenB = "b".repeat(48);
    const environment = async (token: string) => {
      const tracking = await trackingEnvironment(installation, token, repo, runner);
      const env: Record<string, string> = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "superthread.fixture", GIT_CONFIG_VALUE_0: "kept" };
      assert.ok(appendTrackingGitConfig(env, tracking));
      return env;
    };
    const envA = await environment(tokenA);
    const envB = await environment(tokenB);
    const commit = (subject: string, env?: NodeJS.ProcessEnv, amend = false, cwd = repo) => runner.run("git", [
      "-C", cwd, "-c", "user.name=Shared author", "-c", "user.email=shared@example.test",
      "-c", "commit.gpgSign=false", "commit", "--allow-empty", ...(amend ? ["--amend"] : []), "-m", subject
    ], { env });
    const a: unknown[] = [];
    const b: unknown[] = [];
    const decodeA = new GitTrackingDecoder(tokenA, event => a.push(event));
    const decodeB = new GitTrackingDecoder(tokenB, event => b.push(event));
    const read = (output: Awaited<ReturnType<typeof commit>>) => {
      const value = output.stdout + "\n" + output.stderr;
      assert.match(value, /USER_HOOK/);
      decodeA.feed(value);
      decodeB.feed(value);
    };
    read(await commit("A first", envA));
    const head = async () => (await runner.run("git", ["-C", repo, "rev-parse", "HEAD"])).stdout;
    const old = await head();
    read(await commit("A amended", envA, true));
    const amended = await head();
    read(await commit("B first", envB));
    read(await commit("Untracked external commit"));

    const other = join(root, "other");
    await runner.run("git", ["init", other]);
    await mkdir(join(other, ".git", "hooks"), { recursive: true });
    await writeFile(join(other, ".git", "hooks", "post-commit"), "#!/bin/sh\necho USER_HOOK\n", { mode: 0o755 });
    read(await commit("Different repository", envA, false, other));

    assert.equal(a.length, 3, JSON.stringify(a));
    assert.equal(b.length, 1, JSON.stringify(b));
    assert.match(JSON.stringify(a[0]), /A first/);
    assert.match(JSON.stringify(a[1]), new RegExp(amended));
    assert.match(JSON.stringify(a[2]), new RegExp(`"replaces":"${old}"`));
    assert.match(JSON.stringify(b[0]), /B first/);

    if (legacy) {
      await writeFile(join(hooks, "reference-transaction"), `#!/bin/sh
[ "$1" = prepared ] || exit 0
IFS=" " read -r old new ref
[ -n "$new" ] && [ -n "$ref" ] || exit 1
test "$(git config --get core.hooksPath)" = "user hooks" || exit 1
test "$(git config --get superthread.fixture)" = kept || exit 1
echo FORWARDED_REF
`, { mode: 0o755 });
      const forwarded = await commit("Reference hook reads stdin", envA);
      assert.match(forwarded.stdout + forwarded.stderr, /FORWARDED_REF/);
      const supervisor = join(root, "supervisor.py");
      await writeFile(supervisor, remoteTerminalScript);
      const remoteInit = remoteTerminalStart("probe", {
        cols: 80, rows: 24, record: false,
        gitEnvironment: await trackingEnvironment(installation, tokenA, repo, runner),
        command: `export PATH=${quoteShellArgument(process.env.PATH ?? "")}
git -c user.name=SSH -c user.email=ssh@example.test -c commit.gpgSign=false commit --allow-empty -m "Supervisor commit"
exit`
      });
      const supervised = await runner.run("python3", ["-c", runSupervisorCommit, repo, supervisor,
        Buffer.from(remoteInit).toString("base64")], { timeoutMs: 16_000, preserveOutput: true, env: {
        GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "superthread.fixture", GIT_CONFIG_VALUE_0: "kept"
      } });
      read(supervised);
      assert.equal(a.length, 4, supervised.stdout + supervised.stderr);
      assert.match(JSON.stringify(a[3]), /Supervisor commit/);

      await writeFile(join(hooks, "pre-commit"), "#!/bin/sh\necho USER_HOOK_REJECTED >&2\nexit 1\n", { mode: 0o755 });
      const before = await head();
      await assert.rejects(commit("Rejected by user hook", envA), /USER_HOOK_REJECTED/);
      assert.equal(await head(), before);
      assert.equal((await runner.run("git", ["-C", repo, "config", "--local", "--get", "core.hooksPath"])).stdout, "user hooks");
    }
  });
}
