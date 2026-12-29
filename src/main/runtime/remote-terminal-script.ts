/** Runs only inside the interactive SSH connection; there is no daemon or PID file. */
export const remoteTerminalScript = String.raw`
import base64, errno, fcntl, json, os, pty, runpy, select, shlex, signal, struct, subprocess, sys, termios, time, tty
from pathlib import Path

marker, lease = sys.argv[1], float(sys.argv[2])
def announce(value):
    return ("\033]777;" + marker + value + "\007").encode()

stopping = False
def stop(signum, frame):
    global stopping
    stopping = True

for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
    signal.signal(sig, stop)

initial_modes = termios.tcgetattr(0)
def receive_start():
    prefix = ("\x1e" + marker + "init;").encode()
    received = b""
    deadline = time.monotonic() + lease
    while not stopping and time.monotonic() < deadline:
        if not select.select([0], [], [], 0.25)[0]:
            continue
        chunk = os.read(0, 65536)
        if not chunk:
            break
        received += chunk
        start = received.find(prefix)
        if start < 0:
            # A keystroke sent during SSH authentication can arrive before init.
            received = received[-(len(prefix) - 1):]
            continue
        received = received[start:]
        end = received.find(b"\n", len(prefix))
        if end >= 0 and end <= 65536:
            try:
                config = json.loads(received[len(prefix):end])
                cols, rows = config["cols"], config["rows"]
                if type(cols) is not int or type(rows) is not int or not (1 <= cols <= 65535 and 1 <= rows <= 65535):
                    raise ValueError()
            except (KeyError, TypeError, ValueError):
                raise ValueError("Invalid terminal startup configuration") from None
            return config, struct.pack("HHHH", rows, cols, 0, 0), received[end + 1:]
        if len(received) > 65536:
            raise ValueError("Terminal startup configuration is too large")
    raise ValueError("SSH channel closed or timed out before terminal startup")

try:
    # Announce readiness only after disabling outer PTY echo and line editing.
    tty.setraw(0, termios.TCSANOW)
    os.write(1, announce("ready"))
    config, initial_size, incoming = receive_start()
except (OSError, ValueError) as error:
    try: termios.tcsetattr(0, termios.TCSANOW, initial_modes)
    except termios.error: pass
    sys.exit("[SuperThread] " + str(error))

start_read, start_write = os.pipe()
child, master = pty.fork()
if child == 0:
    os.close(start_write)
    ready = os.read(start_read, 1)
    os.close(start_read)
    if not ready:
        os._exit(1)
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, signal.SIG_DFL)
    termios.tcsetattr(0, termios.TCSANOW, initial_modes)
    resume = config.get("resumeId")
    command = config.get("command")
    if command is not None and (not isinstance(command, str) or len(command) > 8192):
        raise ValueError("Invalid terminal startup command")
    if command is None and resume:
        command = "codex resume " + shlex.quote(resume)
    git_environment = config.get("gitEnvironment")
    if git_environment:
        try:
            count = int(os.environ.get("GIT_CONFIG_COUNT", "0") or "0")
            if not 0 <= count <= 4096:
                raise ValueError("Invalid GIT_CONFIG_COUNT")
            os.environ.update(git_environment["variables"])
            for key, value in git_environment["config"]:
                os.environ["GIT_CONFIG_KEY_" + str(count)] = key
                os.environ["GIT_CONFIG_VALUE_" + str(count)] = value
                count += 1
            os.environ["GIT_CONFIG_COUNT"] = str(count)
        except (ValueError, KeyError) as error:
            message = "Git commit tracking could not extend GIT_CONFIG_COUNT."
            tracking_token = git_environment.get("variables", {}).get("SUPERTHREAD_GIT_TOKEN", "")
            details = base64.b64encode(json.dumps({"token": tracking_token, "error": message}).encode())
            os.write(1, b"\x1b]777;superthread-git;" + details + b"\x07")
            print("[SuperThread] " + message + " " + str(error), file=sys.stderr)
    token = config.get("token")
    if token:
        bootstrap = runpy.run_path(str(Path(__file__).with_name("collector.py")))["bootstrap"]
        document = config.get("document")
        bootstrap(token, command, json.dumps(document) if document else None, config["record"])
    shell = os.environ.get("SHELL") or "/bin/sh"
    args = ["-lic", command + "\nexec " + shlex.quote(shell) + " -l"] if command else ["-l"]
    os.execv(shell, [shell] + args)
os.close(start_read)

def members():
    # Session ownership includes foreground/background/stopped jobs, even after
    # reparenting. A shared Codex daemon or another terminal has a different SID.
    candidates = subprocess.check_output(["ps", "-axo", "pid="], timeout=2).split()
    result = []
    for value in candidates:
        pid = int(value)
        try:
            if os.getsid(pid) == child:
                result.append(pid)
        except OSError:
            pass
    return result

def terminate_owned(sig):
    try:
        owned = members()
    except (OSError, subprocess.SubprocessError):
        # Still close both the shell's and terminal foreground process groups
        # if the platform cannot enumerate the complete session.
        groups = {child}
        try: groups.add(os.tcgetpgrp(master))
        except OSError: pass
        for group in groups:
            if group <= 0: continue
            try:
                if os.getsid(group) == child:
                    os.killpg(group, sig)
            except OSError: pass
        return
    for pid in owned:
        try:
            if os.getsid(pid) == child:
                os.kill(pid, sig)
        except OSError:
            pass

status = None
watcher = None
try:
    # Set the size before the shell can start. Only the supervisor writes it,
    # so a resize received during startup cannot be overwritten by the child.
    try:
        fcntl.ioctl(master, termios.TIOCSWINSZ, initial_size)
        os.write(start_write, b"1")
    finally:
        os.close(start_write)
    # Only the inner PTY interprets Ctrl-C, echo and line editing. Never block lease expiry
    # on a full SSH output buffer or a child that has stopped reading input.
    os.set_blocking(0, False)
    os.set_blocking(1, False)
    os.set_blocking(master, False)
    output = announce(str(child))
    pending_input = b""
    expires = time.monotonic() + lease
    limit = 1024 * 1024
    # macOS lacks waitid; kqueue observes exit without reaping the SID anchor.
    if not hasattr(os, "waitid"):
        watcher = select.kqueue()
        watcher.control([select.kevent(child, filter=select.KQ_FILTER_PROC,
            flags=select.KQ_EV_ADD | select.KQ_EV_ONESHOT, fflags=select.KQ_NOTE_EXIT)], 0, 0)
    while not stopping:
        remaining = expires - time.monotonic()
        if remaining <= 0:
            break
        reads = [0] + ([master] if len(output) < limit else [])
        writes = ([1] if output else []) + ([master] if pending_input else [])
        readable, writable, _ = select.select(reads, writes, [], min(remaining, 0.25))
        if time.monotonic() >= expires: break
        if 0 in readable:
            chunk = os.read(0, 65536)
            if not chunk: break
            incoming += chunk
            if len(incoming) > limit: break
        while b"\n" in incoming:
            line, incoming = incoming.split(b"\n", 1)
            message = json.loads(line)
            if message == ["ping"]:
                expires = time.monotonic() + lease
            elif message == ["close"]:
                stopping = True
            elif len(message) == 2 and message[0] == "input":
                pending_input += base64.b64decode(message[1], validate=True)
                if len(pending_input) > limit:
                    stopping = True
                    break
            elif len(message) == 3 and message[0] == "resize":
                cols, rows = message[1:]
                if type(cols) is int and type(rows) is int and 1 <= cols <= 65535 and 1 <= rows <= 65535:
                    fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
            else:
                raise ValueError("Invalid terminal control frame")
        if master in writable:
            try: pending_input = pending_input[os.write(master, pending_input[:65536]):]
            except BlockingIOError: pass
        if master in readable:
            try: chunk = os.read(master, 65536)
            except OSError as error:
                if error.errno != errno.EIO: raise
                chunk = b""
            if not chunk: break
            output += chunk
        if 1 in writable:
            try: output = output[os.write(1, output[:65536]):]
            except BlockingIOError: pass
        # Do not reap the session leader yet: its PID anchors ownership until
        # cleanup finishes, preventing a reused SID from targeting a new shell.
        if status is None and hasattr(os, "waitid"):
            ended = os.waitid(os.P_PID, child, os.WEXITED | os.WNOHANG | os.WNOWAIT)
            if ended is not None:
                status = ended.si_status if ended.si_code == os.CLD_EXITED else 128 + ended.si_status
                break
        elif watcher is not None and watcher.control([], 1, 0):
            break
finally:
    # SIGCONT lets stopped jobs handle termination. SIGKILL bounds cleanup
    # when a program ignores HUP/TERM. No signalling by username or cached PID.
    terminate_owned(signal.SIGCONT)
    terminate_owned(signal.SIGHUP)
    terminate_owned(signal.SIGTERM)
    time.sleep(0.3)
    terminate_owned(signal.SIGKILL)
    if watcher is not None: watcher.close()
    # Drain already-produced output after shell exit, including short-lived
    # startup commands, but bound memory and time on a broken transport.
    if 'output' in locals():
        while len(output) < 1024 * 1024:
            try: chunk = os.read(master, 65536)
            except OSError: break
            if not chunk: break
            output += chunk
    os.close(master)
    _, waited = os.waitpid(child, 0)
    if status is None:
        status = os.WEXITSTATUS(waited) if os.WIFEXITED(waited) else 128 + os.WTERMSIG(waited)
    # Best-effort final output only; a dead transport must never block cleanup.
    if 'output' in locals() and output:
        deadline = time.monotonic() + 0.25
        while output and time.monotonic() < deadline:
            if not select.select([], [1], [], 0.02)[1]: continue
            try: output = output[os.write(1, output):]
            except OSError: break
    try: termios.tcsetattr(0, termios.TCSANOW, initial_modes)
    except termios.error: pass
sys.exit(status)
`;
