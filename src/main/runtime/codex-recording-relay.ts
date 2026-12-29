/** Relays the TUI WebSocket to the original shared daemon. */
export const codexRecordingRelay = String.raw`
import hashlib, hmac, http.client, signal, socket, socketserver, subprocess, threading, time

MAX_RPC_BYTES = 64 * 1024 * 1024
DOCUMENT_RETRY_TIMEOUT = 5
DOCUMENT_RETRY_INTERVAL = 0.2

def wait_for_cli(args, environment):
    child = subprocess.Popen(args, env=environment)
    previous = {}
    try:
        # The child shares the foreground process group and handles Ctrl+C itself.
        previous[signal.SIGINT] = signal.signal(signal.SIGINT, lambda *_: None)
        def forward_signal(number, _):
            try:
                child.send_signal(number)
            except OSError:
                pass
        for sig in (signal.SIGTERM, signal.SIGHUP):
            previous[sig] = signal.signal(sig, forward_signal)
        return child.wait()
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=3)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        for sig, handler in previous.items():
            signal.signal(sig, handler)

class ConversationObserver:
    def __init__(self, emit):
        self.emit = emit
        self.pending = {}
        self.threads = {}
        self.current = None
        self.turn = None
        self.finished = {}
        self.last_state = None
        self.lock = threading.Lock()

    def observe(self, payload, outgoing):
        # Recording is advisory: unknown protocol versions still pass through.
        try:
            message = json.loads(payload)
            if not isinstance(message, dict):
                return
            with self.lock:
                self.message(message, outgoing)
        except Exception:
            pass

    def activity(self, state):
        data = {"state": state}
        if self.turn:
            data["turnId"] = self.turn
        if self.current and data != self.last_state:
            self.last_state = data
            self.emit(self.current, "Activity", self.threads[self.current], data)

    def retire_turn(self):
        if self.turn:
            if len(self.finished) >= 256:
                self.finished.pop(next(iter(self.finished)))
            self.finished[self.turn] = True
            self.turn = None

    def status(self, status):
        if not isinstance(status, dict):
            return
        kind = status.get("type")
        flags = status.get("activeFlags") or []
        if kind == "active":
            self.activity("approval" if "waitingOnApproval" in flags else
                          "input" if "waitingOnUserInput" in flags else "working")
        elif kind == "systemError":
            self.activity("failed")
        elif kind == "idle":
            self.activity("idle")
        else:
            self.activity("unknown")

    def notify(self, method, params):
        # A daemon also publishes notifications for other clients and helper threads.
        if not self.current or not isinstance(params, dict) or params.get("threadId") != self.current:
            return
        if method == "thread/status/changed":
            self.status(params.get("status"))
        elif method == "thread/closed":
            self.activity("unknown")
        elif method in ("turn/started", "turn/completed"):
            turn = params.get("turn")
            tid = turn.get("id") if isinstance(turn, dict) else None
            if not isinstance(tid, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,160}", tid) or tid in self.finished:
                return
            if method == "turn/started":
                if self.turn != tid:
                    # Superseded turns may finish after the newer turn has already settled.
                    self.retire_turn()
                    self.turn = tid
                    self.activity("working")
            elif tid == self.turn or self.turn is None:
                self.turn = tid
                outcome = turn.get("status")
                self.activity(outcome if outcome in ("completed", "failed", "interrupted") else "unknown")
                self.retire_turn()

    def message(self, message, outgoing):
        if not outgoing and message.get("method") == "thread/name/updated":
            params = message.get("params")
            if isinstance(params, dict) and isinstance(params.get("threadId"), str) and params["threadId"] in self.threads:
                self.record_title(params["threadId"], params.get("threadName"))
            return
        if not outgoing and "method" in message and "id" not in message:
            self.notify(message["method"], message.get("params"))
            return
        request_id = message.get("id")
        if type(request_id) not in (str, int):
            return
        key = (type(request_id), request_id)
        if outgoing:
            method = message.get("method")
            params = message.get("params")
            if not isinstance(params, dict):
                return
            if method in ("thread/start", "thread/resume", "thread/fork"):
                # The TUI also creates ephemeral helpers (for example title generation)
                # on this connection. They are not resumable user conversations.
                if params.get("ephemeral") is True:
                    return
                context = (method, None, None)
            elif method in ("turn/start", "turn/steer") and params.get("threadId") in self.threads:
                # Revoke an idle paste target as soon as a new request is sent.
                if (method == "turn/start" and self.current == params["threadId"] and
                        self.last_state and self.last_state["state"] == "idle"):
                    self.activity("unknown")
                # Retain only a bounded summary, never the input array or history.
                parts = []
                for item in params.get("input", []):
                    if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
                        parts.append(item["text"][:640])
                        if sum(map(len, parts)) >= 640:
                            break
                title = re.sub(r"\s+", " ", " ".join(parts)).strip()[:160]
                context = (method, params["threadId"], title)
            else:
                return
            if len(self.pending) >= 1024:
                self.pending.pop(next(iter(self.pending)))
            self.pending[key] = context
            return
        # Notifications, server requests and unrelated clients cannot establish ownership.
        if "method" in message:
            return
        context = self.pending.pop(key, None)
        result = message.get("result")
        if context is None or "error" in message or not isinstance(result, dict):
            return
        method, thread_id, title = context
        if method.startswith("thread/"):
            thread = result.get("thread")
            if not isinstance(thread, dict) or thread.get("ephemeral") is True:
                return
            thread_id, cwd = thread.get("id"), thread.get("cwd")
            if not isinstance(thread_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,160}", thread_id) or not isinstance(cwd, str):
                return
            if len(self.threads) >= 256 and thread_id not in self.threads:
                self.threads.pop(next(iter(self.threads)))
            self.threads[thread_id] = cwd[:4096]
            self.current = thread_id
            self.turn = self.last_state = None
            self.emit(thread_id, "SessionStart", cwd[:4096], None)
            self.status(thread.get("status"))
            if "name" in thread:
                self.record_title(thread_id, thread["name"])
        elif thread_id in self.threads:
            if method == "turn/start" and not isinstance(result.get("turn"), dict):
                return
            if method == "turn/steer" and not isinstance(result.get("turnId"), str):
                return
            self.emit(thread_id, "UserPromptSubmit", self.threads[thread_id], title)
            if method == "turn/start" and result["turn"].get("status") == "inProgress" and self.turn is None:
                self.notify("turn/started", {"threadId": thread_id, "turn": result["turn"]})

    def record_title(self, thread_id, title):
        if title is not None and (not isinstance(title, str) or len(title) > 4096):
            return
        # Names are metadata, not prompt summaries; preserve the complete valid name.
        title = re.sub(r"[\x00-\x1f\x7f]", " ", title or "").strip()
        self.emit(thread_id, "SessionTitle", self.threads[thread_id], title)

def websocket_text(payload, masked):
    size = len(payload)
    marker = 0x80 if masked else 0
    if size < 126:
        header = bytes([0x81, marker | size])
    else:
        length = 2 if size < 65536 else 8
        header = bytes([0x81, marker | (126 if length == 2 else 127)]) + size.to_bytes(length, "big")
    if not masked:
        return header + payload
    mask = os.urandom(4)
    return header + mask + bytes(value ^ mask[index % 4] for index, value in enumerate(payload))

def request_key(message):
    identifier = message.get("id")
    return (type(identifier), identifier) if type(identifier) in (str, int) else None

class DocumentRelay:
    def __init__(self, settings, reject):
        self.settings, self.reject = settings, reject
        self.url = "http://127.0.0.1:" + str(settings["port"])
        self.pending = {}
        self.warned = False

    def control(self, params):
        payload = json.dumps(params, separators=(",", ":")).encode()
        nonce = os.urandom(32).hex()
        secret = self.settings["secret"].encode()
        sign = lambda data: hmac.new(secret, data, hashlib.sha256).hexdigest()
        headers = {
            "Content-Type": "application/json",
            "X-SuperThread-Terminal": self.settings["id"],
            "X-SuperThread-Nonce": nonce,
            "X-SuperThread-Proof": sign(nonce.encode() + b"\n" + payload),
        }
        # A remote shell can start before its separate reverse forward is ready.
        deadline = time.monotonic() + DOCUMENT_RETRY_TIMEOUT
        while True:
            timeout = max(0.001, min(1.5, deadline - time.monotonic()))
            client = http.client.HTTPConnection("127.0.0.1", self.settings["port"], timeout=timeout)
            try:
                client.request("POST", "/session", payload, headers)
                response = client.getresponse()
                result = response.read(4096)
                if response.status != 200 or not hmac.compare_digest(
                    response.getheader("X-SuperThread-Proof", ""),
                    sign(nonce.encode() + b"\nresponse\n" + result)
                ):
                    raise ValueError("Invalid SuperThread MCP response")
                return json.loads(result)
            except (OSError, http.client.IncompleteRead):
                if deadline - time.monotonic() <= DOCUMENT_RETRY_INTERVAL:
                    raise
            finally:
                client.close()
            time.sleep(DOCUMENT_RETRY_INTERVAL)

    def warn(self):
        if not self.warned:
            print("[SuperThread] SuperThread MCP is unavailable. For an SSH workspace, check its tunnel in All devices.", file=sys.stderr)
            self.warned = True

    def outgoing(self, payload):
        try:
            message = json.loads(payload)
        except (ValueError, UnicodeError):
            return payload
        if not isinstance(message, dict):
            return payload
        method = message.get("method")
        if method not in ("thread/start", "thread/resume", "thread/fork"):
            return payload
        params = message.get("params")
        key = request_key(message)
        if key is None or not isinstance(params, dict) or params.get("ephemeral") is True:
            return payload
        action = method.split("/")[1]
        thread_id = params.get("threadId")
        context = {"action": action}
        if isinstance(thread_id, str):
            context["codexId"] = thread_id
        try:
            result = self.control(context)
        except (OSError, ValueError, http.client.HTTPException):
            self.warn()
            # A new conversation can run without SuperThread tools.
            if action == "start":
                return payload
            result = {"error": "Could not connect this Codex session to SuperThread MCP. Reconnect the tunnel or start a new session."}
        if result.get("error"):
            self.reject(json.dumps({"jsonrpc": "2.0", "id": message["id"],
                "error": {"code": -32602, "message": result["error"]}}).encode())
            return None
        token = result.get("token")
        if not token:
            return payload
        config = params.setdefault("config", {})
        if config is None:
            config = params["config"] = {}
        if not isinstance(config, dict):
            return payload
        servers = config.setdefault("mcp_servers", {})
        if not isinstance(servers, dict):
            return payload
        servers["superthread"] = {"url": self.url + "/mcp", "http_headers": {"Authorization": "Bearer " + token},
                                  "startup_timeout_sec": 3, "required": False}
        if len(self.pending) >= 128:
            self.pending.pop(next(iter(self.pending)))
        self.pending[key] = token
        return json.dumps(message, separators=(",", ":")).encode()

    def incoming(self, payload):
        try:
            message = json.loads(payload)
            if not isinstance(message, dict) or "method" in message:
                return payload
            token = self.pending.pop(request_key(message), None)
            if token:
                result = message.get("result") or {}
                thread = result.get("thread") or {}
                if isinstance(thread.get("id"), str) and thread.get("ephemeral") is not True:
                    confirmed = self.control({"action": "confirm", "token": token, "codexId": thread["id"]})
                    if confirmed.get("error"):
                        self.warn()
        except (OSError, ValueError, http.client.HTTPException):
            self.warn()
        return payload

class WebSocketObserver:
    def __init__(self, observer, outgoing, forward=None, transform=None):
        self.observer, self.outgoing = observer, outgoing
        self.pending = bytearray()
        self.fragment = None
        self.forward, self.transform = forward, transform
        self.original = []
        self.upgraded = False
        self.enabled = True

    def disable(self):
        if self.forward:
            raise ValueError("Unsupported Codex document relay framing")
        self.enabled = False
        self.pending.clear()
        self.fragment = None

    def feed(self, chunk):
        # Ordinary recording observes a copy. The document relay also rewrites selected RPC messages.
        if not self.enabled:
            return
        self.pending.extend(chunk)
        if not self.upgraded:
            end = self.pending.find(b"\r\n\r\n")
            if end < 0:
                if len(self.pending) > 16384:
                    self.disable()
                return
            if end > 16384 or not self.pending.startswith(b"GET " if self.outgoing else b"HTTP/1.1 101 "):
                self.disable()
                return
            if self.forward:
                self.forward(bytes(self.pending[:end + 4]))
            del self.pending[:end + 4]
            self.upgraded = True
        while len(self.pending) >= 2:
            first, second = self.pending[:2]
            final, opcode, masked = bool(first & 0x80), first & 0xf, bool(second & 0x80)
            if first & 0x70 or masked != self.outgoing or opcode not in (0, 1, 2, 8, 9, 10):
                self.disable()
                return
            size, offset = second & 0x7f, 2
            extra = 2 if size == 126 else 8 if size == 127 else 0
            if len(self.pending) < offset + extra:
                return
            if extra:
                size = int.from_bytes(self.pending[offset:offset + extra], "big")
                offset += extra
            if size > MAX_RPC_BYTES:
                self.disable()
                return
            if masked:
                offset += 4
            if len(self.pending) < offset + size:
                return
            payload = bytes(self.pending[offset:offset + size])
            if masked:
                mask = self.pending[offset - 4:offset]
                payload = bytes(value ^ mask[index % 4] for index, value in enumerate(payload))
            frame = bytes(self.pending[:offset + size]) if self.forward else None
            del self.pending[:offset + size]
            if opcode >= 8:
                if self.forward:
                    self.forward(frame)
                continue
            if opcode == 2 or (opcode == 0 and self.fragment is None) or (opcode == 1 and self.fragment is not None):
                self.disable()
                return
            if opcode == 1:
                self.fragment = bytearray()
            self.fragment.extend(payload)
            if self.forward:
                self.original.append(frame)
            if len(self.fragment) > MAX_RPC_BYTES:
                self.disable()
                return
            if final:
                content = bytes(self.fragment)
                transformed = self.transform(content) if self.transform else content
                if transformed is not None:
                    self.observer.observe(content, self.outgoing)
                    if self.forward:
                        self.forward(b"".join(self.original) if transformed == content else websocket_text(transformed, self.outgoing))
                self.original.clear()
                self.fragment = None

class RecordingRelay(socketserver.ThreadingUnixStreamServer):
    daemon_threads = False
    block_on_close = True

    def __init__(self, path, executable, environment, emit, document=None):
        self.executable, self.environment, self.emit = executable, environment, emit
        self.document = document
        self.active = set()
        self.active_lock = threading.Lock()
        self.emit_lock = threading.Lock()
        self.stopping = False
        super().__init__(path, RecordingRelayConnection)
        os.chmod(path, 0o600)

    def stop(self):
        self.shutdown()
        with self.active_lock:
            self.stopping = True
            for connection in list(self.active):
                connection.close()
        self.server_close()

    def record(self, *event):
        with self.emit_lock:
            self.emit(*event)

class RecordingRelayConnection(socketserver.BaseRequestHandler):
    def close(self):
        try:
            self.request.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        upstream = getattr(self, "upstream", None)
        if upstream is not None and upstream.poll() is None:
            try:
                upstream.terminate()
            except OSError:
                pass

    def handle(self):
        self.upstream = None
        with self.server.active_lock:
            if self.server.stopping:
                self.close()
                return
            self.server.active.add(self)
        try:
            # This attaches to the existing daemon. Terminating the proxy never stops it.
            self.upstream = subprocess.Popen([self.server.executable, "app-server", "proxy"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=self.server.environment)
            observer = ConversationObserver(self.server.record)
            settings = self.server.document
            if settings:
                send_lock = threading.Lock()
                def send_client(chunk):
                    with send_lock:
                        self.request.sendall(chunk)
                def send_upstream(chunk):
                    self.upstream.stdin.write(chunk)
                    self.upstream.stdin.flush()
                doc = DocumentRelay(settings, lambda error: send_client(websocket_text(error, False)))
                outgoing = WebSocketObserver(observer, True, send_upstream, doc.outgoing)
                incoming = WebSocketObserver(observer, False, send_client, doc.incoming)
            else:
                outgoing, incoming = WebSocketObserver(observer, True), WebSocketObserver(observer, False)
            def receive():
                try:
                    while True:
                        chunk = os.read(self.upstream.stdout.fileno(), 65536)
                        if not chunk:
                            break
                        incoming.feed(chunk)
                        if not settings:
                            self.request.sendall(chunk)
                except (OSError, ValueError):
                    pass
                finally:
                    self.close()
            receiver = threading.Thread(target=receive, daemon=True)
            receiver.start()
            while True:
                chunk = self.request.recv(65536)
                if not chunk:
                    break
                outgoing.feed(chunk)
                if not settings:
                    self.upstream.stdin.write(chunk)
                    self.upstream.stdin.flush()
        except (OSError, ValueError, EOFError):
            pass
        finally:
            self.close()
            if self.upstream is not None:
                try:
                    self.upstream.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    self.upstream.kill()
                    self.upstream.wait()
                self.upstream.stdin.close()
                self.upstream.stdout.close()
            with self.server.active_lock:
                self.server.active.discard(self)

def shared_client_args(args):
    # --remote omits implicit cwd from thread/start, so the daemon would use its
    # own directory. This relay is on the same device as the invoking terminal.
    result = list(args)
    has_cwd, command, index = False, None, 0
    while index < len(result):
        arg = result[index]
        if arg == "--":
            break
        if arg in ("-C", "--cd"):
            has_cwd = True
            if index + 1 < len(result) and result[index + 1] and not result[index + 1].startswith("-"):
                result[index + 1] = os.path.abspath(result[index + 1])
            index += 2
            continue
        if arg.startswith("--cd=") or (arg.startswith("-C") and len(arg) > 2):
            has_cwd = True
            prefix = "--cd=" if arg.startswith("--cd=") else "-C=" if arg.startswith("-C=") else "-C"
            path = arg[len(prefix):]
            if path:
                result[index] = prefix + os.path.abspath(path)
        elif arg in VALUE_OPTIONS:
            index += 2
            continue
        elif not arg.startswith("-") and command is None:
            command = arg
        index += 1
    # An implicit directory must not replace a saved resume/fork directory.
    if not has_cwd and command not in ("resume", "fork"):
        result = ["--cd", os.getcwd()] + result
    return result

def launch_shared(executable, args, environment, token, tty, document=None):
    # Probe before starting any CLI session. Unsupported versions run unchanged.
    try:
        probe = subprocess.run([executable, "app-server", "proxy", "--help"], capture_output=True, timeout=5, env=environment)
        if probe.returncode != 0 or b"--sock" not in probe.stdout:
            return None
        started = subprocess.run([executable, "app-server", "daemon", "start"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15, env=environment)
        if started.returncode != 0:
            return None
    except (OSError, subprocess.SubprocessError):
        return None
    directory = None
    relay = None
    try:
        directory = tempfile.TemporaryDirectory(prefix="st-codex-", dir="/tmp")
        path = str(Path(directory.name) / "rpc.sock")
        def emit(session_id, event, cwd, title):
            if environment.get("SUPERTHREAD_CODEX_RECORDING_OFF") != "1":
                emit_metadata(token, tty, session_id, event, cwd, title)
        relay = RecordingRelay(path, executable, environment, emit, json.loads(document) if document else None)
        server = threading.Thread(target=relay.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        server.start()
    except (OSError, RuntimeError):
        if relay is not None:
            relay.server_close()
        if directory is not None:
            directory.cleanup()
        return None
    with directory:
        child = None
        previous = {}
        try:
            try:
                child = subprocess.Popen([executable, "--remote", "unix://" + path] + shared_client_args(args), env=environment)
            except OSError:
                return None
            # Both processes remain in the terminal's foreground group. Let the TUI
            # handle Ctrl+C; forward termination without ever signalling the daemon.
            previous[signal.SIGINT] = signal.signal(signal.SIGINT, lambda *_: None)
            def forward_signal(number, _):
                try:
                    child.send_signal(number)
                except OSError:
                    pass
            for sig in (signal.SIGTERM, signal.SIGHUP):
                previous[sig] = signal.signal(sig, forward_signal)
            return child.wait()
        finally:
            if child is not None and child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            for sig, handler in previous.items():
                signal.signal(sig, handler)
            relay.stop()
            server.join(timeout=2)
`;
