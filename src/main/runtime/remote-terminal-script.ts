/** Runs only inside the interactive SSH connection; no daemon, PID file or extra SSH probe. */
export const remoteTerminalScript = String.raw`
import base64, errno, fcntl, json, os, pty, select, signal, struct, subprocess, sys, termios, time, tty

marker, command, lease = sys.argv[1], sys.argv[2], float(sys.argv[3])
stopping = False
def stop(signum, frame):
    global stopping
    stopping = True

for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
    signal.signal(sig, stop)

initial_modes = termios.tcgetattr(0)
initial_size = fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8)
child, master = pty.fork()
if child == 0:
    for sig in (signal.SIGHUP, signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, signal.SIG_DFL)
    termios.tcsetattr(0, termios.TCSANOW, initial_modes)
    fcntl.ioctl(0, termios.TIOCSWINSZ, initial_size)
    os.execv("/bin/sh", ["sh", "-c", command])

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
    # Keep the outer SSH tty raw; only the inner PTY interprets Ctrl-C, echo,
    # line editing and application terminal modes. Never block lease expiry
    # on a full SSH output buffer or a child that has stopped reading input.
    tty.setraw(0, termios.TCSANOW)
    os.set_blocking(0, False)
    os.set_blocking(1, False)
    os.set_blocking(master, False)
    fcntl.ioctl(master, termios.TIOCSWINSZ, initial_size)
    output = ("\033]777;" + marker + str(child) + "\007").encode()
    incoming = b""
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
