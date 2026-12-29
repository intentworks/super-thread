import { UnconfirmedTurnError } from "./codex-task-session";
import { randomUUID } from "node:crypto";
import { changeTasks, emptyBoard, taskCommand, type TaskBoard, type TaskResult } from "../shared/tasks";
import type { DatabaseSync } from "node:sqlite";
import type { AutonomousRun } from "../shared/server-mode";
import type { BusinessData } from "../main/application/server-data";
import { dueToday, executionPrompt, taskOutcome, newRun, routeExecution } from "./autonomous-execution";

export type Executor = (
  deviceId: string | undefined,
  route: BusinessData["links"][number],
  prompt: string,
  signal: AbortSignal,
  observe: import("./codex-task-session").ObserveExecution,
  title: string,
  currentThread: () => import("../shared/domain").WorkThread | undefined,
) => Promise<{ stdout: string }>;

export class AutonomousService {
  private live = new Map<string, { runId: string; sessionId: string; messages: string[] }>();
  private active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private draining = false;
  private timer?: NodeJS.Timeout;
  private closed = false;

  constructor(
    private db: DatabaseSync,
    private dataset: () => { data: BusinessData; serverDeviceId?: string } | undefined,
    private now = () => new Date(),
    private execute: Executor = (serverDeviceId, route, prompt, signal, observe, title, currentThread) =>
      routeExecution(serverDeviceId, route, prompt, signal, undefined, observe, title, currentThread),
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS task_boards (thread TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS autonomous_runs (
        id TEXT PRIMARY KEY,
        work_thread_id TEXT NOT NULL,
        status TEXT NOT NULL,
        trigger TEXT NOT NULL,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        summary TEXT,
        error TEXT,
        scheduled_day TEXT,
        document_revision INTEGER,
        workspace_id TEXT,
        device_id TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS autonomous_one_active_run
        ON autonomous_runs(work_thread_id) WHERE status IN ('queued', 'running');
      CREATE TABLE IF NOT EXISTS autonomous_schedule_days (
        work_thread_id TEXT PRIMARY KEY,
        day TEXT NOT NULL
      );
    `);
    const columns = this.db.prepare("PRAGMA table_info(autonomous_runs)").all() as Array<{ name: string }>;
    for (const [name, type] of [
      ["document_revision", "INTEGER"],
      ["workspace_id", "TEXT"],
      ["device_id", "TEXT"],
    ]) {
      if (!columns.some((column) => column.name === name))
        this.db.exec(`ALTER TABLE autonomous_runs ADD COLUMN ${name} ${type}`);
    }
    this.db
      .prepare(
        "UPDATE autonomous_runs SET status='failed', finished_at=?, error=? WHERE status IN ('queued','running')",
      )
      .run(this.now().toISOString(), "Server restarted while this run was active. Start another run to retry.");
    this.interrupt("failed", "Server restarted while this task was active. Review changes before retrying.");
  }

  private board(id: string): TaskBoard {
    const row = this.db.prepare("SELECT value FROM task_boards WHERE thread=?").get(id);
    return row ? JSON.parse(String(row.value)) : emptyBoard(id);
  }

  boards(): TaskBoard[] {
    return this.db
      .prepare("SELECT value FROM task_boards")
      .all()
      .map((row) => JSON.parse(String(row.value)));
  }

  // Task state, run snapshot and schedule marker share one SQLite commit.
  private save(board: TaskBoard) {
    this.db.prepare("INSERT OR REPLACE INTO task_boards VALUES (?, ?)").run(board.workThreadId, JSON.stringify(board));
  }

  replaceBoards(boards: TaskBoard[]) {
    this.db.exec("DELETE FROM task_boards");
    for (const board of boards) this.save(board);
  }

  remove(id: string) {
    this.db.prepare("DELETE FROM task_boards WHERE thread=?").run(id);
    this.db.prepare("DELETE FROM autonomous_runs WHERE work_thread_id=?").run(id);
    this.db.prepare("DELETE FROM autonomous_schedule_days WHERE work_thread_id=?").run(id);
  }

  activity(id: string) {
    const live = this.live.get(id);
    return live && { runId: live.runId, messages: [...live.messages] };
  }

  tasks(raw: unknown) {
    const input = taskCommand.parse(raw);
    const thread = this.dataset()?.data.workThreads.find((t) => t.id === input.workThreadId);
    if (!thread || this.draining) throw Error("Work Thread unavailable.");
    const board = this.board(thread.id);
    if (input.action !== "list") {
      if (thread.status === "finished") throw Error("Finished Work Threads are read-only.");
      changeTasks(board, input, this.now().toISOString(), randomUUID);
      this.save(board);
    }
    return board;
  }

  startScheduler() {
    this.closed = false;
    this.draining = false;
    this.tick();
    this.timer = setInterval(() => this.tick(), 15_000);
    this.timer.unref();
  }

  tick() {
    const dataset = this.dataset();
    if (this.closed || this.draining || !dataset?.serverDeviceId) return;
    const now = this.now();
    for (const thread of dataset.data.workThreads) {
      const config = thread.autonomousExecution;
      if (!config?.enabled || thread.status === "finished") continue;
      const route = dataset.data.links.find(
        (link) => link.id === config.workspaceId && link.workThreadId === thread.id,
      );
      if (!route?.deviceId || !route.path) continue;
      let day: string | undefined;
      try {
        const previous = this.db
          .prepare("SELECT day FROM autonomous_schedule_days WHERE work_thread_id=?")
          .get(thread.id) as { day?: string } | undefined;
        day = dueToday(now, config.dailyTime, config.timeZone, this.board(thread.id).scheduledDay ?? previous?.day);
      } catch {
        continue;
      }
      if (day) {
        try {
          this.begin(thread.id, day);
        } catch (error) {
          console.error("Autonomous schedule failed", error);
        }
      }
    }
  }

  list(workThreadId?: string): AutonomousRun[] {
    const rows = this.db
      .prepare(
        `
      SELECT id, work_thread_id, status, trigger, started_at, finished_at, summary, error, document_revision, workspace_id, device_id
      FROM autonomous_runs ${workThreadId ? "WHERE work_thread_id=?" : ""}
      ORDER BY started_at DESC LIMIT 100
    `,
      )
      .all(...(workThreadId ? [workThreadId] : [])) as Array<Record<string, string | null>>;
    const legacy: AutonomousRun[] = rows.map((row) => ({
      id: row.id!,
      workThreadId: row.work_thread_id!,
      status: row.status as AutonomousRun["status"],
      trigger: row.trigger as AutonomousRun["trigger"],
      startedAt: row.started_at!,
      ...(row.document_revision !== null && { documentRevision: Number(row.document_revision) }),
      ...(row.workspace_id && { workspaceId: row.workspace_id }),
      ...(row.device_id && { deviceId: row.device_id }),
      ...(row.finished_at && { finishedAt: row.finished_at }),
      ...(row.summary && { summary: row.summary }),
      ...(row.error && { error: row.error }),
    }));
    const boards = workThreadId ? [this.board(workThreadId)] : this.boards();
    return [...boards.flatMap((b) => b.runs), ...legacy]
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 100)
      .map(({ task: _snapshot, ...run }) => run);
  }

  run(id: string) {
    return this.begin(id);
  }

  async cancel(id: string) {
    const batch = this.active.get(id);
    if (!batch) throw Error("No active run for this Work Thread.");
    batch.controller.abort();
    await batch.done;
  }

  async drain() {
    this.draining = true;
    await Promise.all([...this.active.keys()].map((id) => this.cancel(id)));
  }

  isActive(id: string) {
    return this.active.has(id);
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    this.interrupt("cancelled", "Server stopped while this run was active.");
    for (const batch of this.active.values()) batch.controller.abort();
    this.active.clear();
  }

  private interrupt(status: "failed" | "cancelled", reason: string) {
    for (const board of this.boards()) {
      const run = board.runs.find((r) => r.status === "running");
      if (run) this.finish(board.workThreadId, run.id, status, reason);
    }
  }

  private begin(id: string, scheduledDay?: string) {
    if (this.closed || this.draining) throw Error("Execution is paused.");
    const { route } = this.assertRunnable(id);
    const board = this.board(id);
    if (scheduledDay) {
      if (board.scheduledDay === scheduledDay) return;
      board.scheduledDay = scheduledDay;
    }
    const queue = board.tasks.filter((t) => t.status === "queued").map((t) => ({ id: t.id, version: t.version }));
    const running = board.runs.find((r) => r.status === "running");
    if (running || this.active.has(id) || !queue.length) {
      if (scheduledDay) this.save(board);
      return running;
    }
    const batch = { controller: new AbortController(), done: Promise.resolve() };
    this.active.set(id, batch);
    const batchId = randomUUID();
    batch.done = this.process(board, queue, batchId, route.id, batch.controller.signal, !!scheduledDay)
      .catch((error) => console.error("Task batch failed", error))
      .finally(() => {
        if (this.active.get(id) === batch) this.active.delete(id);
      });
    const first = this.board(id).runs.find((r) => r.batchId === batchId);
    if (!first) throw Error("Could not save the task claim.");
    return first;
  }

  private async process(
    board: TaskBoard,
    queue: { id: string; version: number }[],
    batchId: string,
    workspaceId: string,
    signal: AbortSignal,
    scheduled: boolean,
  ) {
    const id = board.workThreadId;
    for (const entry of queue) {
      if (signal.aborted || this.closed || this.draining) break;
      const { dataset, thread, route } = this.assertRunnable(id);
      if (route.id !== workspaceId) break;
      const item = board.tasks.find((t) => t.id === entry.id);
      if (!item || item.status !== "queued" || item.version !== entry.version) continue;
      const { title, description, acceptance } = item;
      const run: AutonomousRun = {
        ...newRun(id, scheduled ? "scheduled" : "manual", this.now()),
        batchId,
        taskId: item.id,
        taskVersion: item.version,
        task: { title, description, acceptance },
        documentRevision: thread.documentRevision ?? 0,
        workspaceId,
        deviceId: route.deviceId,
        projectId: route.projectId,
      };
      item.status = "running";
      item.updatedAt = run.startedAt;
      board.revision++;
      board.runs.unshift(run);
      this.save(board);
      let result: TaskResult | undefined;
      let unconfirmed = false;
      let error: string | undefined;
      try {
        const prompt = executionPrompt(item);
        const output = await this.execute(dataset.serverDeviceId, route, prompt, signal, (sessionId, message) => {
          if (signal.aborted || this.closed || this.active.get(id)?.controller.signal !== signal) return;
          const live = this.live.get(id);
          if (live?.runId === run.id) {
            if (message && sessionId === live.sessionId) live.messages = [...live.messages.slice(-5), message];
            return;
          }
          const latest = this.board(id);
          const attempt = latest.runs.find(r => r.id === run.id && r.status === "running");
          if (!attempt || (attempt.codexSessionId && attempt.codexSessionId !== sessionId)) return;
          if (!attempt.codexSessionId) {
            attempt.codexSessionId = sessionId;
            latest.revision++;
            this.save(latest);
            this.live.set(id, { runId: run.id, sessionId, messages: message ? [message] : [] });
          }
        }, title, () => {
          // Recheck ownership for every read, including calls racing a cancellation or retry.
          if (signal.aborted || this.closed || this.draining || this.live.get(id)?.runId !== run.id ||
              this.active.get(id)?.controller.signal !== signal) return;
          const current = this.assertRunnable(id);
          if (current.route.id === workspaceId && current.route.deviceId === route.deviceId) return current.thread;
          return undefined;
        });
        result = taskOutcome(output.stdout);
      } catch (e) {
        unconfirmed = e instanceof UnconfirmedTurnError;
        error = e instanceof Error ? e.message.slice(-4000) : "Agent execution failed.";
      }
      if (this.closed || this.active.get(id)?.controller.signal !== signal) return;
      if (signal.aborted && !unconfirmed) {
        this.finish(id, run.id, "cancelled", "Execution cancelled.");
        return;
      }
      const status = result?.status ?? "failed";
      if (!this.finish(id, run.id, status, error ?? result?.reason ?? undefined, result) || status !== "completed")
        return;
      board = this.board(id);
    }
  }

  private finish(
    id: string,
    runId: string,
    status: TaskResult["status"] | "cancelled",
    error?: string,
    result?: TaskResult,
  ) {
    const board = this.board(id);
    const run = board.runs.find((r) => r.id === runId && r.status === "running");
    const task = board.tasks.find((t) => t.id === run?.taskId);
    if (!run || !task || task.status !== "running" || task.version !== run.taskVersion) return false;
    this.live.delete(id);
    task.status = status;
    task.updatedAt = this.now().toISOString();
    task.version++;
    run.finishedAt = task.updatedAt;
    run.status = status === "completed" ? "succeeded" : status;
    run.result = result;
    run.summary = result?.summary;
    run.error = error;
    board.revision++;
    this.save(board);
    return true;
  }

  private assertRunnable(workThreadId: string) {
    const dataset = this.dataset();
    if (!dataset?.serverDeviceId)
      throw new Error("Server Device identity is unavailable. Select a Server Device in Settings.");
    const thread = dataset.data.workThreads.find((item) => item.id === workThreadId);
    const config = thread?.autonomousExecution;
    if (!thread || !config?.enabled || thread.status === "finished")
      throw new Error("This Work Thread is not enabled for autonomous execution.");
    const route = dataset.data.links.find((link) => link.id === config.workspaceId && link.workThreadId === thread.id);
    if (!route?.deviceId || !route.path)
      throw new Error("The configured Workspace is no longer linked to this Work Thread.");
    if (route.deviceId !== dataset.serverDeviceId && (route.transport !== "ssh" || !route.host))
      throw new Error("The Workspace Device has no Server-side SSH route.");
    return { dataset, thread, config, route };
  }
}
