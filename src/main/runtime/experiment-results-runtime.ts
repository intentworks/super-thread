import type { DeviceConnection } from "../../shared/domain";
import { EXPERIMENT_RESULTS_DATABASE_PATHS, type ExperimentResultRecord, type ExperimentResultsSnapshot } from "../../shared/experiment-results";
import { quoteShellArgument } from "./login-shell";
import { BinaryProcessRunner, type BinaryCommandRunner } from "./binary-command-runner";

const MAX_QUERY_BYTES = 8 * 1024 * 1024;
const MAX_ROWS = 500;

// The helper exposes fixed read/list and temporary-context staging operations. Database queries only use SELECT.
const remoteExperimentHelper = String.raw`
import getpass, json, os, socket, sqlite3, subprocess, sys, time, uuid

CLEANUP_WORKER = r'''import fcntl, os, sys, time
directory = sys.argv[1]
lock_path = os.path.join(directory, ".cleanup.lock")
with open(lock_path, "a") as lock:
    try:
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        sys.exit(0)
    while True:
        now = time.time()
        next_expiry = None
        for entry in os.scandir(directory):
            if not (entry.name.startswith(("results-", "lark-doc-")) and entry.name.endswith(".json")):
                continue
            try:
                if not entry.is_file(follow_symlinks=False):
                    continue
                expires = entry.stat(follow_symlinks=False).st_mtime + 5 * 24 * 60 * 60
                if expires <= now:
                    os.unlink(entry.path)
                else:
                    next_expiry = expires if next_expiry is None else min(next_expiry, expires)
            except OSError:
                pass
        if next_expiry is None:
            break
        time.sleep(max(1, next_expiry - time.time()))
'''

DATABASES = [
    "/home/anka.zhao/develop/llm-eval-pipeline/web_data/experiments.sqlite3",
    "/workspace/web_data/experiments.sqlite3"
]
started = time.monotonic()
request = json.load(sys.stdin)
mode = request.get("mode")

def write_context(payload, prefix="results-"):
    directory = os.path.join(os.path.expanduser("~"), ".cache", "superthread", "experiment-context")
    os.makedirs(directory, mode=0o700, exist_ok=True)
    os.chmod(directory, 0o700)
    cutoff = time.time() - 5 * 24 * 60 * 60
    for entry in os.scandir(directory):
        try:
            if entry.is_file(follow_symlinks=False) and entry.name.startswith(("results-", "lark-doc-")) and entry.name.endswith(".json") and entry.stat(follow_symlinks=False).st_mtime < cutoff:
                os.unlink(entry.path)
        except OSError:
            pass
    path = os.path.join(directory, prefix + uuid.uuid4().hex + ".json")
    data = json.dumps(payload, ensure_ascii=False, indent=2, default=str).encode("utf-8")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(fd, "wb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
    except Exception:
        try: os.unlink(path)
        except OSError: pass
        raise
    try:
        subprocess.Popen(
            [sys.executable, "-c", CLEANUP_WORKER, directory],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            start_new_session=True, close_fds=True
        )
    except OSError:
        try: os.unlink(path)
        except OSError: pass
        raise RuntimeError("Could not schedule automatic cleanup for the experiment context file")
    return path

def parse_json(value):
    if not isinstance(value, str): return value
    try: return json.loads(value)
    except (ValueError, TypeError): return value

def unique_names(values):
    result = []
    for value in values:
        if value is None: continue
        name = value.get("name") or value.get("arg_set") if isinstance(value, dict) else value
        if isinstance(name, (str, int, float)) and str(name).strip() and str(name) not in result:
            result.append(str(name))
    return result

def flexible_score(metrics):
    if not isinstance(metrics, dict): return "—"
    for key, value in metrics.items():
        normalized_key = str(key).lower().replace("_", "-")
        if isinstance(value, (int, float)) and "stderr" not in normalized_key and "flexible-extract" in normalized_key:
            return format(value, ".5g")
    return "—"

def normalize_rows(row):
    item = dict(row)
    parameters = parse_json(item.pop("parameters", None))
    result = parse_json(item.pop("result", None))
    if not isinstance(parameters, dict): parameters = {"value": parameters}
    if not isinstance(result, dict): result = {"value": result}
    parameter_names = []
    for key in ("server_arg_sets", "parameter_sets", "llama_arg_sets", "llama_arg_variants"):
        value = parameters.get(key)
        if isinstance(value, list): parameter_names.extend(unique_names(value))
    snapshots = parameters.get("arg_set_snapshots")
    if isinstance(snapshots, dict):
        for values in snapshots.values():
            if isinstance(values, list): parameter_names.extend(unique_names(values))
    configured_sets = parse_json(item.pop("experiment_parameter_sets", None))
    if isinstance(configured_sets, list): parameter_names.extend(unique_names(configured_sets))
    server_sets = parse_json(item.pop("experiment_server_arg_sets", None))
    if isinstance(server_sets, list): parameter_names.extend(unique_names(server_sets))
    parameter_names = list(dict.fromkeys(parameter_names))
    files = result.get("files") if isinstance(result.get("files"), list) else []
    models = parameters.get("models") if isinstance(parameters.get("models"), list) else []
    experiment_model = parameters.get("model") or item.pop("experiment_model", None) or ""
    group = item.pop("experiment_group", None) or "未分组"
    normalized = []
    for file_index, output in enumerate(files):
        if not isinstance(output, dict): continue
        model = output.get("model") or (models[file_index] if file_index < len(models) else experiment_model)
        arg_set = output.get("server_arg_set") or output.get("parameter_set") or ", ".join(parameter_names) or "未标注参数集"
        benchmark_results = output.get("benchmark_results") if isinstance(output.get("benchmark_results"), list) else []
        if not benchmark_results:
            output_results = output.get("results") if isinstance(output.get("results"), dict) else {}
            benchmark_results = [
                {"benchmark_id": name, "metrics": metrics}
                for name, metrics in output_results.items() if isinstance(metrics, dict)
            ]
        if not benchmark_results:
            benchmark_results = [{"benchmark_id": "", "metrics": {}}]
        for benchmark_index, benchmark_result in enumerate(benchmark_results):
            if not isinstance(benchmark_result, dict): continue
            benchmark = benchmark_result.get("benchmark_id") or benchmark_result.get("task") or ""
            metrics = benchmark_result.get("metrics") if isinstance(benchmark_result.get("metrics"), dict) else {}
            selected_output = dict(output)
            selected_output["benchmark_results"] = [benchmark_result]
            selected_output.pop("results", None)
            selected_result = dict(result)
            selected_result["files"] = [selected_output]
            selected_parameters = dict(parameters)
            if model:
                selected_parameters["model"] = model
                selected_parameters["models"] = [model]
            selected = dict(item)
            selected.update({
                "experiment_group": group,
                "model": model or "",
                "parameter_set": str(arg_set),
                "flexible_acc": flexible_score(metrics),
                "benchmark": benchmark,
                "__superthread_file_index": file_index,
                "__superthread_benchmark_index": benchmark_index,
                "parameters": selected_parameters,
                "result": selected_result
            })
            normalized.append(selected)
    if normalized: return normalized
    item.update({"experiment_group": group, "model": experiment_model, "parameter_set": ", ".join(parameter_names) or "未标注参数集", "flexible_acc": "—", "__superthread_file_index": 0, "__superthread_benchmark_index": 0, "parameters": parameters, "result": result})
    return [item]

QUERY = """SELECT r.rowid AS __superthread_id, r.id AS result_id, r.experiment_id,
    r.experiment_name, r.experiment_type, r.parameters, r.result, r.run_at,
    g.name AS experiment_group, e.model AS experiment_model,
    e.benchmarks AS experiment_benchmarks, e.parameter_sets AS experiment_parameter_sets,
    e.server_arg_sets AS experiment_server_arg_sets
    FROM experiment_results r
    LEFT JOIN experiments e ON e.id = r.experiment_id
    LEFT JOIN experiment_groups g ON g.id = e.group_id
    WHERE COALESCE(r.deleted_at, '') = '' """

if mode == "stage":
    records = request.get("records")
    database = request.get("databasePath")
    if not isinstance(records, list) or not 1 <= len(records) <= 100:
        raise ValueError("Choose between 1 and 100 result records")
    if database not in DATABASES:
        raise ValueError("Invalid experiment database source")
    payload = {"source": database, "read_only": True,
        "read_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "records": records}
    path = write_context(payload)
    print(json.dumps({"contextPath": path, "recordCount": len(records)}))
    sys.exit(0)

if mode == "stage-document":
    documents = request.get("documents")
    if not isinstance(documents, list) or not 1 <= len(documents) <= 10:
        raise ValueError("Choose between 1 and 10 Feishu documents")
    for document in documents:
        if not isinstance(document, dict) or not isinstance(document.get("content"), str) or not document["content"].strip():
            raise ValueError("Every selected Feishu document must include its content")
        if len(document["content"].encode("utf-8")) > 5 * 1024 * 1024:
            raise ValueError("A Feishu document exceeds 5 MiB")
    payload = {"source": "feishu-wiki", "read_only": True,
        "fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "document_count": len(documents), "documents": documents}
    path = write_context(payload, "lark-doc-")
    print(json.dumps({"contextPath": path}))
    sys.exit(0)

if mode not in ("list", "select"):
    raise ValueError("Unsupported experiment-results operation")

connection = None
database = None
open_errors = []
for candidate in DATABASES:
    try:
        uri = "file:" + candidate.replace("?", "%3f").replace("#", "%23") + "?mode=ro"
        connection = sqlite3.connect(uri, uri=True, timeout=3)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA query_only=ON")
        connection.execute("PRAGMA trusted_schema=OFF")
        connection.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
        database = candidate
        break
    except Exception as error:
        open_errors.append(candidate + ": " + str(error))
        if connection:
            connection.close()
            connection = None

if connection is None:
    checks = []
    for candidate in DATABASES:
        parent = os.path.dirname(candidate)
        try:
            info = os.stat(candidate)
            state = "file exists; readable=" + str(os.access(candidate, os.R_OK)) + "; mode=" + oct(info.st_mode & 0o777)
        except OSError as error:
            state = "not accessible: " + str(error)
        checks.append(candidate + " [" + state + "]")
    raise RuntimeError("Could not open the experiment database from this SSH device. SSH identity=" + getpass.getuser() + "@" + socket.gethostname() + ". Tried: " + " | ".join(checks) + ". SQLite: " + " | ".join(open_errors))

connection.set_progress_handler(lambda: 1 if time.monotonic() - started > 8 else 0, 10_000)
try:
    if mode == "list":
        rows = connection.execute(
            QUERY + " ORDER BY r.run_at DESC, r.rowid DESC LIMIT ?",
            (min(max(int(request.get("limit", 100)), 1), 500),)
        ).fetchall()
        print(json.dumps({"databasePath": database, "records": [item for row in rows for item in normalize_rows(row)]}, ensure_ascii=False, default=str))
    else:
        selections = request.get("selections")
        if not isinstance(selections, list) or not 1 <= len(selections) <= 100:
            raise ValueError("Choose between 1 and 100 valid result records")
        wanted = set()
        for selection in selections:
            if not isinstance(selection, dict): raise ValueError("Invalid experiment result selection")
            record_id = selection.get("recordId")
            file_index = selection.get("fileIndex")
            benchmark_index = selection.get("benchmarkIndex")
            if any(type(value) is not int or value < 0 for value in (file_index, benchmark_index)) or type(record_id) is not int or record_id <= 0:
                raise ValueError("Invalid experiment result selection")
            wanted.add((record_id, file_index, benchmark_index))
        if len(wanted) != len(selections): raise ValueError("Duplicate experiment result selection")
        ids = sorted({selection[0] for selection in wanted})
        placeholders = ",".join("?" for _ in ids)
        rows = connection.execute(
            QUERY + " AND r.rowid IN (" + placeholders + ") ORDER BY r.run_at DESC, r.rowid DESC",
            tuple(ids)
        ).fetchall()
        if len(rows) != len(ids):
            raise ValueError("Some selected results changed or are no longer available; refresh the panel")
        normalized = [item for row in rows for item in normalize_rows(row)]
        selected = [item for item in normalized if (item.get("__superthread_id"), item.get("__superthread_file_index"), item.get("__superthread_benchmark_index")) in wanted]
        if len(selected) != len(wanted):
            raise ValueError("Some selected model or benchmark results changed; refresh the panel")
        print(json.dumps({"databasePath": database, "records": selected}, ensure_ascii=False, default=str))
finally:
    connection.close()
`;

export class ExperimentResultsRuntime {
  constructor(private readonly connection: DeviceConnection, private readonly runner: BinaryCommandRunner = new BinaryProcessRunner()) {}

  private async run(input: Record<string, unknown>, maxBytes = MAX_QUERY_BYTES): Promise<Buffer> {
    if (this.connection.transport !== "ssh") {
      if (input.mode !== "stage" && input.mode !== "stage-document") throw new Error("Choose a remote SSH device for experiment results.");
      try { return await this.runner.run("python3", ["-c", quoteShellArgument(remoteExperimentHelper)], { input: JSON.stringify(input), maxBytes, timeoutMs: 30_000 }); }
      catch (cause) { throw new Error(cause instanceof Error ? cause.message : String(cause)); }
    }
    const { host, user, port } = this.connection.config;
    if (!host) throw new Error("SSH host is missing");
    const args = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5"];
    if (port) args.push("-p", String(port));
    const target = user ? `${user}@${host}` : host;
    const execute = async (command: string): Promise<Buffer> => this.runner.run("ssh", [...args, "--", target, command], {
      input: JSON.stringify(input), maxBytes, timeoutMs: 30_000
    });
    const concise = (cause: unknown): string => {
      const raw = cause instanceof Error ? cause.message : String(cause);
      return raw.split("\n").filter((line) => line.trim()).at(-1) || raw;
    };
    const script = `python3 -c ${quoteShellArgument(remoteExperimentHelper)}`;
    try { return await execute(script); }
    catch (directCause) {
      const directMessage = directCause instanceof Error ? directCause.message : String(directCause);
      if (input.mode === "stage" || input.mode === "stage-document" || !/Could not open the experiment database|unable to open database file/i.test(directMessage)) throw new Error(concise(directCause));
      const containerScript = `docker exec -i llm-eval-web ${script}`;
      try { return await execute(containerScript); }
      catch (containerCause) {
        throw new Error(`${concise(directCause)} Docker fallback (llm-eval-web): ${concise(containerCause)}`);
      }
    }
  }

  async list(): Promise<ExperimentResultsSnapshot> {
    const raw = await this.run({ mode: "list", limit: MAX_ROWS });
    const parsed = JSON.parse(raw.toString("utf8")) as { records: ExperimentResultRecord[]; databasePath?: unknown };
    if (!Array.isArray(parsed.records) || typeof parsed.databasePath !== "string" || !(EXPERIMENT_RESULTS_DATABASE_PATHS as readonly string[]).includes(parsed.databasePath)) throw new Error("The experiment database returned an invalid response.");
    return { records: parsed.records, databasePath: parsed.databasePath, readAt: new Date().toISOString() };
  }

  async select(selections: Array<{ recordId: number; fileIndex: number; benchmarkIndex: number }>): Promise<{ records: ExperimentResultRecord[]; databasePath: string }> {
    const raw = await this.run({ mode: "select", selections });
    const parsed = JSON.parse(raw.toString("utf8")) as { records: ExperimentResultRecord[]; databasePath?: unknown };
    if (!Array.isArray(parsed.records) || typeof parsed.databasePath !== "string" || !(EXPERIMENT_RESULTS_DATABASE_PATHS as readonly string[]).includes(parsed.databasePath)) throw new Error("The experiment database returned an invalid selection.");
    return { records: parsed.records, databasePath: parsed.databasePath };
  }

  async stage(records: ExperimentResultRecord[], databasePath: string): Promise<{ contextPath: string; recordCount: number }> {
    if (!(EXPERIMENT_RESULTS_DATABASE_PATHS as readonly string[]).includes(databasePath)) throw new Error("Invalid experiment database source.");
    const input = JSON.stringify({ mode: "stage", records, databasePath });
    if (Buffer.byteLength(input) > MAX_QUERY_BYTES) throw new Error("The selected result context is too large to send (8 MiB maximum).");
    const raw = await this.run({ mode: "stage", records, databasePath }, 16 * 1024);
    const result = JSON.parse(raw.toString("utf8")) as { contextPath?: unknown; recordCount?: unknown };
    if (typeof result.contextPath !== "string" || typeof result.recordCount !== "number") throw new Error("The server did not confirm the experiment context file.");
    return { contextPath: result.contextPath, recordCount: result.recordCount };
  }

  async stageFeishuDocuments(documents: Array<Record<string, unknown>>): Promise<{ contextPath: string }> {
    const input = { mode: "stage-document", documents };
    if (Buffer.byteLength(JSON.stringify(input)) > MAX_QUERY_BYTES) throw new Error("The Feishu document context is too large to send (8 MiB maximum).");
    const raw = await this.run(input, 16 * 1024);
    const result = JSON.parse(raw.toString("utf8")) as { contextPath?: unknown };
    if (typeof result.contextPath !== "string") throw new Error("The server did not confirm the Feishu document context file.");
    return { contextPath: result.contextPath };
  }
}
