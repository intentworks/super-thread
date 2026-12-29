import { createHash } from "node:crypto";
import { z } from "zod";
import { TerminalFrameDecoder } from "./terminal-frame";
import { DeviceCommandRunner } from "./command-runner";
import { quoteShellArgument } from "./login-shell";
import type { DeviceConnection } from "../../shared/domain";

export const TRACKING_FRAME = "\x1b]777;superthread-git;";
const hookNames = ["prepare-commit-msg", "reference-transaction", "post-commit", "post-merge", "post-rewrite"] as const;
// Keep the standard hook entry points available when Git only supports one hook directory.
const forwardedHooks = [...hookNames, "applypatch-msg", "pre-applypatch", "post-applypatch",
  "pre-commit", "pre-merge-commit", "commit-msg", "pre-rebase", "post-checkout",
  "pre-push", "pre-receive", "update", "proc-receive", "post-receive", "post-update",
  "push-to-checkout", "sendemail-validate", "p4-changelist", "p4-prepare-changelist",
  "p4-post-changelist", "p4-pre-submit", "pre-auto-gc", "post-index-change", "fsmonitor-watchman", "fsmonitor-watchmanv2"];

const installation = String.raw`
import base64, json, os, re, shlex, subprocess, sys, tempfile, time
from pathlib import Path

root = Path(sys.argv[4]) if len(sys.argv) > 4 else Path.home() / ".superthread" / "integrations" / "git"
root.mkdir(parents=True, exist_ok=True, mode=0o700)
for path in root.glob("pending-*"):
    try:
        if time.time() - path.stat().st_mtime > 86400:
            path.unlink()
    except OSError:
        pass
source = base64.b64decode(sys.argv[1])
version = sys.argv[2]
path = root / ("commit-tracking-" + version + ".py")
def write_managed(destination, data, mode):
    if destination.is_file() and destination.read_bytes() == data and (mode == 0o600 or os.access(destination, os.X_OK)):
        return
    with tempfile.NamedTemporaryFile(dir=destination.parent, delete=False) as f:
        temporary = f.name
        f.write(data)
    try:
        os.chmod(temporary, mode)
        os.replace(temporary, destination)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)

try:
    installed_git = subprocess.check_output(["git", "--version"], text=True).strip()
except FileNotFoundError:
    raise SystemExit("Git is not available on this device’s PATH.")
probe = subprocess.run(["git", "-c", "hook.superthread-probe.event=post-commit",
    "-c", "hook.superthread-probe.command=true", "hook", "list", "post-commit"], capture_output=True, text=True)
named = not probe.returncode and "superthread-probe" in probe.stdout.splitlines()
path_to_config = None
if not named:
    minimum = re.search(r"git version (\d+)\.(\d+)", installed_git)
    if os.name == "nt" or not minimum or tuple(map(int, minimum.groups())) < (2, 31):
        requirement = "Git with named hook support" if os.name == "nt" else "Git 2.31 or later"
        raise SystemExit("Commit tracking requires " + requirement + ". Found " + installed_git + ".")

write_managed(path, source, 0o600)
if not named:
    hooks = root / ("hooks-" + version)
    hooks.mkdir(mode=0o700, exist_ok=True)
    command = "exec " + shlex.quote(sys.executable) + " -I " + shlex.quote(str(path)) + " --forward "
    for event in json.loads(sys.argv[3]):
        wrapper = '#!/bin/sh\n' + command + event + ' "$@"\n'
        write_managed(hooks / event, wrapper.encode("utf-8"), 0o700)
    config = root / ("hooks-" + version + ".gitconfig")
    data = "[core]\n\thooksPath = " + json.dumps(hooks.as_posix(), ensure_ascii=False) + "\n"
    write_managed(config, data.encode("utf-8"), 0o600)
    path_to_config = config.as_posix()
print(json.dumps({"python": sys.executable.replace(os.sep, "/"), "helper": path.as_posix(), "legacyConfig": path_to_config}))
`;
const helper = String.raw`
import base64, errno, json, os, re, subprocess, sys
from pathlib import Path

def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL, timeout=3).decode("utf-8", "replace").rstrip("\n")

def send(token, payload):
    data = base64.b64encode(json.dumps({"token": token, **payload}, ensure_ascii=False).encode("utf-8"))
    if len(data) > 60000:
        raise ValueError("Git tracking metadata exceeded its size limit")
    frame = b"\x1b]777;superthread-git;" + data + b"\x07"
    try:
        with open("CONOUT$" if os.name == "nt" else "/dev/tty", "wb", buffering=0) as tty:
            tty.write(frame)
    except OSError:
        sys.stdout.buffer.write(frame)
        sys.stdout.buffer.flush()

def commit(oid):
    result = git("show", "-s", "--no-show-signature", "--format=%H%x00%cI%x00%s", oid, "--")
    hash, date, subject = result.split("\x00", 2)
    return {"hash": hash, "committedAt": date, "subject": subject[:800]}

def track(event, token, args, stdin):
    expected = os.environ.get("SUPERTHREAD_GIT_ROOT")
    if not expected or not re.fullmatch("[0-9a-f]{48}", token):
        return
    actual = git("rev-parse", "--show-toplevel")
    if os.path.normcase(os.path.realpath(expected)) != os.path.normcase(os.path.realpath(actual)):
        return
    marker = Path(__file__).with_name("pending-" + token + "-" + str(os.getppid()))
    if event == "prepare-commit-msg":
        marker.write_text("")
    elif event == "reference-transaction" and args == ["committed"] and marker.exists():
        updates = [line.split() for line in stdin.decode("utf-8", "replace").splitlines()]
        try:
            target = git("symbolic-ref", "--quiet", "HEAD")
        except subprocess.CalledProcessError:
            target = "HEAD"
        head = next((new for old, new, ref in updates if ref in ("HEAD", target) and re.fullmatch("(?:[0-9a-f]{40}|[0-9a-f]{64})", new) and int(new, 16)), None)
        if head:
            marker.write_text(head)
    elif event in ("post-commit", "post-merge"):
        oid = marker.read_text() if marker.exists() else ""
        marker.unlink(missing_ok=True)
        if not oid and event == "post-merge":
            return  # Fast-forward updates do not create commits.
        if not oid:
            raise ValueError("Could not identify the exact commit written by Git")
        try:
            branch = git("symbolic-ref", "--quiet", "--short", "HEAD")
        except subprocess.CalledProcessError:
            branch = "Detached HEAD"
        send(token, {"branch": branch, "commit": commit(oid)})
    elif event == "post-rewrite":
        for line in stdin.decode("utf-8", "replace").splitlines():
            fields = line.split()
            if len(fields) < 2 or not all(re.fullmatch("(?:[0-9a-f]{40}|[0-9a-f]{64})", oid) for oid in fields[:2]):
                continue
            old, new = fields[:2]
            try:
                branch = git("symbolic-ref", "--quiet", "--short", "HEAD")
            except subprocess.CalledProcessError:
                branch = "Detached HEAD"
            send(token, {"branch": branch, "commit": commit(new), "replaces": old})

def run_tracking(event, args, stdin):
    token = os.environ.get("SUPERTHREAD_GIT_TOKEN", "")
    try:
        track(event, token, args, stdin)
    except Exception as exc:
        if re.fullmatch("[0-9a-f]{48}", token):
            try:
                send(token, {"error": str(exc)[:500]})
            except Exception:
                pass
            print("[SuperThread] Could not record Git commit: " + str(exc), file=sys.stderr)

def original_environment():
    env = dict(os.environ)
    include = env.pop("SUPERTHREAD_GIT_COMPAT_INCLUDE", "")
    config = env.pop("SUPERTHREAD_GIT_COMPAT_CONFIG", "")
    remaining = []
    for i in range(int(env.get("GIT_CONFIG_COUNT", "0") or "0")):
        key = env.pop("GIT_CONFIG_KEY_" + str(i))
        value = env.pop("GIT_CONFIG_VALUE_" + str(i))
        if key != include or value != config:
            remaining.append((key, value))
    for i, (key, value) in enumerate(remaining):
        env["GIT_CONFIG_KEY_" + str(i)] = key
        env["GIT_CONFIG_VALUE_" + str(i)] = value
    env["GIT_CONFIG_COUNT"] = str(len(remaining))
    return env

def forward(event, args, stdin):
    env = original_environment()
    # Ask Git to resolve default, shared-worktree and configured hook paths
    # under the original config, using the same repository and working directory.
    result = subprocess.run(["git", "rev-parse", "--path-format=absolute", "--git-path", "hooks/" + event],
                            env=env, stdout=subprocess.PIPE)
    if result.returncode:
        return result.returncode
    hook = Path(os.fsdecode(result.stdout.rstrip(b"\n")))
    if not hook.is_file() or not os.access(hook, os.X_OK):
        return 0
    command = [str(hook), *args]
    try:
        result = subprocess.run(command, env=env, input=stdin)
    except OSError as error:
        if error.errno != errno.ENOEXEC:
            raise
        result = subprocess.run(["/bin/sh", *command], env=env, input=stdin)
    return result.returncode

forwarding = sys.argv[1] == "--forward"
event, *args = sys.argv[2 if forwarding else 1:]
stdin = sys.stdin.buffer.read() if event in ("reference-transaction", "post-rewrite") else None
if event in ("prepare-commit-msg", "reference-transaction", "post-commit", "post-merge", "post-rewrite"):
    run_tracking(event, args, stdin)
if forwarding:
    sys.exit(forward(event, args, stdin))
`;

const trackingInstallSchema = z.object({ python: z.string(), helper: z.string(), legacyConfig: z.string().nullable() });
export type GitTrackingInstall = z.infer<typeof trackingInstallSchema>;

export async function installGitTracking(connection: DeviceConnection, windows: boolean, directory?: string): Promise<GitTrackingInstall> {
  // The version keeps running terminals on their original helper during an update.
  const hookList = JSON.stringify(forwardedHooks);
  const version = createHash("sha256").update(helper).update(hookList).digest("hex").slice(0, 20);
  const { stdout } = await new DeviceCommandRunner(connection).run(windows ? "python" : "python3",
    ["-I", "-c", installation, Buffer.from(helper).toString("base64"), version, hookList, ...(directory ? [directory] : [])], { timeoutMs: 12_000 });
  return trackingInstallSchema.parse(JSON.parse(stdout));
}

export interface GitTrackingEnvironment {
  variables: Record<string, string>;
  config: [string, string][];
}

export async function trackingEnvironment(
  installation: GitTrackingInstall, token: string, path: string, runner: Pick<DeviceCommandRunner, "run">
): Promise<GitTrackingEnvironment> {
  const variables: Record<string, string> = { SUPERTHREAD_GIT_TOKEN: token, SUPERTHREAD_GIT_ROOT: path };
  if (installation.legacyConfig) {
    const { stdout } = await runner.run("git", ["-C", path, "rev-parse", "--absolute-git-dir"], {
      timeoutMs: 10_000, preserveOutput: true
    });
    // includeIf matches a Git directory using a glob. Escape literal glob syntax
    // so a workspace path containing brackets cannot enable hooks in another repo.
    const gitDirectory = stdout.replace(/\r?\n$/, "").replace(/[\\*?\[\]]/g, "\\$&");
    const key = `includeIf.gitdir:${gitDirectory}.path`;
    variables.SUPERTHREAD_GIT_COMPAT_INCLUDE = key;
    variables.SUPERTHREAD_GIT_COMPAT_CONFIG = installation.legacyConfig;
    return { variables, config: [[key, installation.legacyConfig]] };
  }
  return {
    variables,
    config: hookNames.flatMap((event): [string, string][] => [
      [`hook.superthread-tracking-${event}.event`, event],
      [`hook.superthread-tracking-${event}.command`, `exec ${quoteShellArgument(installation.python)} -I ${quoteShellArgument(installation.helper)} ${event}`]
    ])
  };
}

export function appendTrackingGitConfig(env: Record<string, string>, tracking: GitTrackingEnvironment): boolean {
  const count = Number(env.GIT_CONFIG_COUNT || 0);
  if (!Number.isSafeInteger(count) || count < 0 || count > 4096) return false;
  Object.assign(env, tracking.variables);
  for (const [offset, [key, value]] of tracking.config.entries()) {
    env[`GIT_CONFIG_KEY_${count + offset}`] = key;
    env[`GIT_CONFIG_VALUE_${count + offset}`] = value;
  }
  env.GIT_CONFIG_COUNT = String(count + tracking.config.length);
  return true;
}

const hash = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const payload = z.union([
  z.object({ token: z.string(), error: z.string().max(500) }).strict(),
  z.object({ token: z.string(), branch: z.string().max(1024), replaces: hash.optional(),
    commit: z.object({ hash, committedAt: z.string().datetime({ offset: true }), subject: z.string().max(8192) }).strict()
  }).strict()
]);
type WithoutToken<T> = T extends { token: string } ? Omit<T, "token"> : never;
export type GitTrackingEvent = WithoutToken<z.infer<typeof payload>> & { terminalId: string; workspaceId: string };

export class GitTrackingDecoder extends TerminalFrameDecoder {
  constructor(token: string, emit: (event: WithoutToken<z.infer<typeof payload>>) => void) {
    super(TRACKING_FRAME, data => {
      const result = payload.safeParse(data);
      if (result.success && result.data.token === token) {
        const { token: _token, ...event } = result.data;
        emit(event);
      }
    });
  }
}
