import { codexRecordingRelay } from "./codex-recording-relay";

/** Installed only in the device user's home; never in project repositories. */
export const codexRecordingScript = String.raw`
import base64, fcntl, json, os, re, select, shlex, shutil, stat, sys, tempfile
from contextlib import contextmanager
from pathlib import Path

VERSION = "3"
ROOT = Path.home() / ".superthread" / "integrations" / "codex"
HELPER = ROOT / "collector.py"
PREFIX = "\x1b]777;superthread-codex;"
VALUE_OPTIONS = {"-c", "--config", "-p", "--profile", "-m", "--model", "-C", "--cd", "-s", "--sandbox", "-a", "--ask-for-approval", "-i", "--image", "--add-dir", "--enable", "--disable", "--local-provider", "--remote-auth-token-env"}

def atomic(path, text, mode=0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=str(path.parent), prefix=".superthread-")
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write(text)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)

def codex_home():
    return Path(os.environ.get("CODEX_HOME", str(Path.home() / ".codex")))

def install_planning_skill():
    source = globals().get("PLANNING_SKILL")
    if not source:
        return
    path = codex_home() / "skills" / "plan-superthread-okr" / "SKILL.md"
    existing = path.read_text(encoding="utf-8") if path.exists() else None
    if existing != source and (existing is None or "<!-- Installed by SuperThread -->" in existing):
        atomic(path, source)

@contextmanager
def installation_lock():
    ROOT.mkdir(parents=True, exist_ok=True, mode=0o700)
    # Serialize online provisioning and Terminal starts on this device.
    with (ROOT / "install.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield

def install(record_hooks=True, planning=False):
    with installation_lock():
        source_path = Path(__file__).resolve()
        if source_path != HELPER.resolve():
            source = source_path.read_text(encoding="utf-8")
            if not HELPER.is_file() or HELPER.read_text(encoding="utf-8") != source:
                atomic(HELPER, source)
        if planning:
            install_planning_skill()
        if record_hooks:
            hooks_path = codex_home() / "hooks.json"
            data = json.loads(hooks_path.read_text()) if hooks_path.exists() else {}
            if not isinstance(data, dict) or not isinstance(data.get("hooks", {}), dict):
                raise ValueError("Existing Codex hooks.json is not an object; left unchanged")
            hooks = data.setdefault("hooks", {})
            command = shlex.quote(sys.executable) + " " + shlex.quote(str(HELPER)) + " hook"
            for event in ("SessionStart", "UserPromptSubmit"):
                groups = hooks.setdefault(event, [])
                if not isinstance(groups, list):
                    raise ValueError("Existing Codex hook event is not an array; left unchanged")
                # Own only entries carrying our exact identifier, preserving every user hook.
                groups[:] = [g for g in groups if not (isinstance(g, dict) and len(g.get("hooks", [])) == 1 and isinstance(g["hooks"][0], dict) and g["hooks"][0].get("command") == command)]
                groups.append({"hooks": [{"type": "command", "command": command, "timeout": 2}]})
            updated = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
            if not hooks_path.exists() or hooks_path.read_text() != updated:
                if hooks_path.exists():
                    atomic(hooks_path.with_name("hooks.json.superthread-backup"), hooks_path.read_text())
                atomic(hooks_path, updated)
        # Zsh startup files preserve the user's normal login/interactive startup order.
        zsh_dir = ROOT / "zsh"
        for name in (".zshenv", ".zprofile", ".zshrc", ".zlogin", ".zlogout"):
            content = 'ZDOTDIR="$SUPERTHREAD_USER_ZDOTDIR"\n'
            content += '[ ! -r "$ZDOTDIR/' + name + '" ] || source "$ZDOTDIR/' + name + '"\n'
            content += 'export SUPERTHREAD_USER_ZDOTDIR="$ZDOTDIR"\n'
            if name == ".zshrc":
                content += 'function codex { command "$SUPERTHREAD_PYTHON" "$SUPERTHREAD_COLLECTOR" launch "$@"; }\n'
            if name != ".zlogin" and name != ".zlogout":
                content += 'ZDOTDIR="$SUPERTHREAD_ZSH_DIR"\n'
            atomic(zsh_dir / name, content)

def bootstrap(token, command=None, document=None, record_hooks=True):
    shell = os.environ.get("SHELL", "/bin/sh")
    def start_shell(recording=False):
        if not command:
            os.execv(shell, [shell, "-l"])
        # Zsh's login startup restores the user's ZDOTDIR. Reapply our wrapper
        # for the ordinary shell after the one-shot command finishes.
        after = 'export ZDOTDIR="$SUPERTHREAD_ZSH_DIR"; ' if recording and Path(shell).name == "zsh" else ""
        os.execv(shell, [shell, "-lic", command + "\n" + after + "exec " + shlex.quote(shell) + " -l"])
    try:
        install(record_hooks)
        name = Path(shell).name
        if name not in ("bash", "zsh"):
            raise ValueError("Codex recording supports bash and zsh terminals")
        if document:
            os.environ["SUPERTHREAD_CODEX_DOCUMENT"] = document
        if not record_hooks:
            os.environ["SUPERTHREAD_CODEX_RECORDING_OFF"] = "1"
        os.environ["SUPERTHREAD_TERMINAL_TOKEN"] = token
        os.environ["SUPERTHREAD_TERMINAL_TTY"] = os.ttyname(0)
        os.environ["SUPERTHREAD_PYTHON"] = sys.executable
        os.environ["SUPERTHREAD_COLLECTOR"] = str(HELPER)
        if name == "zsh":
            os.environ["SUPERTHREAD_USER_ZDOTDIR"] = os.environ.get("ZDOTDIR", str(Path.home()))
            os.environ["SUPERTHREAD_ZSH_DIR"] = str(ROOT / "zsh")
            os.environ["ZDOTDIR"] = str(ROOT / "zsh")
            start_shell(True)
        # Import just this function, keeping Bash's genuine login-shell startup
        # and avoiding sourcing .bashrc twice via a user's .bash_profile.
        os.environ["BASH_FUNC_codex%%"] = '() { command "$SUPERTHREAD_PYTHON" "$SUPERTHREAD_COLLECTOR" launch "$@"; }'
        start_shell(True)
    except Exception as error:
        print("[SuperThread] Codex recording unavailable: " + str(error), file=sys.stderr)
        start_shell()

def launch(args):
    # Shell startup may select a custom CODEX_HOME after Terminal bootstrap.
    try:
        install(os.environ.get("SUPERTHREAD_CODEX_RECORDING_OFF") != "1", bool(os.environ.get("SUPERTHREAD_CODEX_DOCUMENT")))
    except Exception as error:
        print("[SuperThread] Could not configure Codex hooks: " + str(error), file=sys.stderr)
    executable = shutil.which("codex")
    if not executable:
        print("codex: command not found", file=sys.stderr)
        return 127
    environment = os.environ.copy()
    document = environment.pop("SUPERTHREAD_CODEX_DOCUMENT", None)
    for key in ("SUPERTHREAD_CODEX_TOKEN", "SUPERTHREAD_CODEX_TTY", "SUPERTHREAD_CODEX_RECORDING_VERSION"):
        environment.pop(key, None)
    # Default interactive sessions use a per-invocation relay to the same daemon.
    passthrough = {"agents", "app", "app-server", "remote-control", "login", "logout", "mcp", "plugin", "update", "doctor", "completion", "features", "help", "debug", "cloud", "sandbox", "queue", "archive", "delete", "unarchive", "migrate-rollouts", "apply", "exec-server"}
    command = None
    external = False
    isolated = False
    custom = bool(environment.get("CODEX_EXEC_SERVER_URL"))
    skip = False
    for arg in args:
        if skip:
            skip = False
            continue
        if arg == "--":
            break
        if arg == "--remote" or arg.startswith("--remote="):
            external = True
        if arg == "--no-daemon":
            isolated = True
        if arg in ("-h", "--help", "-V", "--version", "--oss", "--strict-config", "--dangerously-bypass-hook-trust", "-c", "--config", "-p", "--profile", "--enable", "--disable", "--search") or arg.startswith(("--config=", "--profile=", "--enable=", "--disable=")) or (arg.startswith(("-c", "-p")) and len(arg) > 2):
            custom = True
        if arg in VALUE_OPTIONS:
            skip = True
        elif not arg.startswith("-") and command is None:
            command = arg
    special = command in passthrough
    token = environment.get("SUPERTHREAD_TERMINAL_TOKEN", "")
    tty = environment.get("SUPERTHREAD_TERMINAL_TTY", "")
    if not isolated and not special and command not in ("exec", "e", "review", "a") and not external and not custom and re.fullmatch(r"[a-f0-9]{48}", token) and tty.startswith("/dev/"):
        result = launch_shared(executable, args, environment, token, tty, document)
        if result is not None:
            return result if result >= 0 else 128 - result
        print("[SuperThread] Shared-server recording unavailable; running Codex unchanged. Update Codex or explicitly use --no-daemon with trusted hooks to record.", file=sys.stderr)
    if isolated and not special and not external and os.environ.get("SUPERTHREAD_CODEX_RECORDING_OFF") != "1":
        environment["SUPERTHREAD_CODEX_TOKEN"] = environment.get("SUPERTHREAD_TERMINAL_TOKEN", "")
        environment["SUPERTHREAD_CODEX_TTY"] = environment.get("SUPERTHREAD_TERMINAL_TTY", "")
        environment["SUPERTHREAD_CODEX_RECORDING_VERSION"] = VERSION
        return wait_for_cli([executable] + args, environment)
    os.execve(executable, [executable] + args, environment)

def hook():
    # Ignore environments retained by servers started before explicit opt-in.
    if os.environ.get("SUPERTHREAD_CODEX_RECORDING_VERSION") != VERSION:
        return
    token = os.environ.get("SUPERTHREAD_CODEX_TOKEN", "")
    tty = os.environ.get("SUPERTHREAD_CODEX_TTY", "")
    if not re.fullmatch(r"[a-f0-9]{48}", token) or not tty.startswith("/dev/"):
        return
    data = json.loads(sys.stdin.read(1024 * 1024))
    session_id = data.get("session_id", "")
    if not isinstance(session_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,160}", session_id):
        return
    event = data.get("hook_event_name")
    if event not in ("SessionStart", "UserPromptSubmit"):
        return
    emit_metadata(token, tty, session_id, event, str(data.get("cwd", ""))[:4096], re.sub(r"\s+", " ", str(data.get("prompt", ""))).strip()[:160] if event == "UserPromptSubmit" else None)

def emit_metadata(token, tty, session_id, event, cwd, title):
    payload = {"token": token, "id": session_id, "event": event, "cwd": cwd}
    run_id = os.environ.get("SUPERTHREAD_RECORDING_RUN_ID", "")
    if re.fullmatch(r"[a-f0-9]{32}", run_id):
        payload["runId"] = run_id
    if event == "Activity":
        payload["activity"] = title
    elif title is not None:
        payload["title"] = title
    frame = PREFIX + base64.b64encode(json.dumps(payload, ensure_ascii=False).encode()).decode() + "\x07"
    descriptor = os.open(tty, os.O_WRONLY | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        if stat.S_ISCHR(os.fstat(descriptor).st_mode):
            pending = frame.encode()
            while pending and select.select([], [descriptor], [], 0.5)[1]:
                pending = pending[os.write(descriptor, pending):]
    finally:
        os.close(descriptor)

${codexRecordingRelay}

if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else ""
    if mode == "install":
        install()
        print("Installed. Open a new Terminal and run codex to record while keeping desktop sharing. Explicit --no-daemon recording requires trusted SuperThread hooks in Codex /hooks.")
    elif mode == "install-planning-skill":
        with installation_lock():
            install_planning_skill()
    elif mode == "bootstrap":
        config = json.loads(os.environ.pop("SUPERTHREAD_CODEX_BOOTSTRAP"))
        document = config.get("document")
        bootstrap(config["token"], config.get("command"), json.dumps(document) if document else None, config["record"])
    elif mode == "launch":
        run_id = os.urandom(16).hex()
        os.environ["SUPERTHREAD_RECORDING_RUN_ID"] = run_id
        try:
            result = launch(sys.argv[2:]) or 0
        finally:
            try:
                if os.environ.get("SUPERTHREAD_CODEX_RECORDING_OFF") != "1":
                    emit_metadata(os.environ.get("SUPERTHREAD_TERMINAL_TOKEN", ""), os.environ.get("SUPERTHREAD_TERMINAL_TTY", ""), run_id, "LaunchEnd", "", None)
            except Exception:
                pass
        sys.exit(result if result >= 0 else 128 - result)
    elif mode == "hook":
        # Recording must never block or add context to the user's Codex turn.
        try:
            hook()
        except Exception:
            pass
`;

export function codexRecordingSource(planningSkill?: string): string {
  return planningSkill ? `PLANNING_SKILL = ${JSON.stringify(planningSkill)}\n${codexRecordingScript}` : codexRecordingScript;
}
