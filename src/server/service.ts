import { validateBoards } from "../shared/tasks";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "../shared/app-settings";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { z } from "zod";
import { Assistant } from "../main/application/assistant";
import {
  fingerprint,
  serverSnapshot,
  type Envelope,
  type ServerReply,
  type Transfer,
} from "../main/application/server-data";
import { PersonalCodex, type AgentProvider } from "../main/runtime/personal-codex";
import { serverCommand, type RunStatus } from "../shared/server-mode";
import { AutonomousService } from "./autonomous-service";
import { CURRENT_SCHEMA_VERSION } from "../shared/domain";

interface Dataset extends Transfer {
  owner: string;
  generation: string;
  mode: "staged" | "active" | "returned";
}

export class ServerService {
  private db: DatabaseSync;
  private dataset?: Dataset;
  private assistant?: Assistant;
  private retry?: NodeJS.Timeout;
  private run?: RunStatus;
  private autonomous: AutonomousService;

  constructor(
    private home: string,
    private provider: () => AgentProvider = () => new PersonalCodex(),
    private now = () => new Date(),
    execute?: import("./autonomous-service").Executor,
  ) {
    this.db = new DatabaseSync(join(home, "work.sqlite"));
    this.db.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const rows = this.db.prepare("SELECT key,value FROM state").all();
    for (const row of rows) {
      if (row.key === "dataset") this.dataset = JSON.parse(String(row.value));
      if (row.key === "run") this.run = JSON.parse(String(row.value));
    }
    if (this.dataset && this.dataset.data.schemaVersion === CURRENT_SCHEMA_VERSION - 1) {
      this.dataset = { ...this.dataset, data: { ...this.dataset.data, schemaVersion: CURRENT_SCHEMA_VERSION } };
      this.save("dataset", this.dataset);
    }
    this.autonomous = new AutonomousService(this.db, () => this.dataset?.mode === "active" ? this.dataset : undefined, this.now, execute);
    if (this.dataset?.mode === "active") this.start(this.dataset);
  }

  private save(key: string, value: unknown) {
    this.db.prepare("INSERT OR REPLACE INTO state VALUES (?, ?)").run(key, JSON.stringify(value));
  }
  private replace(next: Dataset, syncTasks?: () => void) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      syncTasks?.();
      this.save("dataset", next);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.dataset = next;
  }

  private start(dataset: Dataset) {
    process.env.TZ = dataset.zone;
    const agent = new Assistant(
      join(this.home, dataset.generation),
      () => serverSnapshot(this.dataset!.data),
      this.provider,
      this.now,
    );
    agent.exportData();
    this.assistant = agent;
    agent.onRun = (run) => {
      clearTimeout(this.retry);
      this.run = run;
      this.save("run", run);
      const phase = run.error ? "failed" : run.completed ? "completed" : "started";
      console.info("Memory update %s · %s · %d threads", phase, run.day, run.processed);
      if (run.error) this.retry = setTimeout(() => agent.tick(), 300000).unref();
    };
    this.autonomous.startScheduler();
    agent.tick();
  }

  async request(envelope: Envelope): Promise<ServerReply> {
    const { version, owner, generation, operation } = envelope;
    if (version !== 1) throw Error("Server protocol mismatch.");
    if (operation.action === "health") return { protocol: 1 };
    z.string().uuid().parse(owner);
    z.string().uuid().parse(generation);
    const current = this.dataset;
    if (current && current.owner !== owner)
      throw Error("Server already belongs to a different installation.");
    if (operation.action === "check") {
      const provider = this.provider();
      try {
        const codex =
          provider instanceof PersonalCodex ? await provider.checkServer() : await provider.check();
        return { codex, taskProtocol: 1 };
      } finally {
        provider.close?.();
      }
    }
    if (operation.action === "upload") {
      if (current?.mode === "active" || (current?.mode === "returned" && current.generation === generation))
        throw Error("Transfer expired or already active.");
      const transfer = operation.transfer;
      z.string().min(1).parse(transfer.zone);
      serverCommand.parse({ action: "upload", zone: transfer.zone });
      serverSnapshot(transfer.data);
      const { taskBoards = [], ...data } = transfer;
      validateBoards(taskBoards, data.data.workThreads);
      this.replace({ ...data, owner, generation, mode: "staged" }, () => this.autonomous.replaceBoards(taskBoards));
      return { digest: fingerprint(transfer) };
    }
    if (!current || current.generation !== generation) throw Error("Transfer unavailable. Upload again.");
    const digest = fingerprint(current.data);
    if (operation.action === "activate") {
      if (current.mode === "returned") throw Error("Transfer already closed.");
      if (current.mode === "staged") {
        Assistant.restore(join(this.home, generation), current.agent);
        this.run = undefined;
        this.db.exec("DELETE FROM state WHERE key='run'");
        this.replace({ ...current, mode: "active" });
      }
      if (!this.assistant) this.start(current);
      return { digest };
    }
    if (operation.action === "return") {
      if (current.mode === "staged") throw Error("Inactive transfer.");
      if (current.mode === "active") {
        await this.autonomous.drain();
        if (this.dataset !== current) throw Error("Work data changed during handoff. Retry.");
        const agent = this.assistant!.exportData();
        this.replace({ ...current, agent, mode: "returned" });
        this.stop();
      }
      return { data: current.data, agent: this.dataset!.agent, taskBoards: this.autonomous.boards(), digest };
    }
    if (current.mode !== "active" || !this.assistant) throw Error("Server mode is inactive.");
    switch (operation.action) {
      case "tasks":
        return { board: this.autonomous.tasks(operation.input), activity: this.autonomous.activity(operation.input.workThreadId) };
      case "read":
        return { data: current.data, digest };
      case "status":
        return { digest, run: this.run, autonomousRuns: this.autonomous.list(), serverBundleDigest: this.serverBundleDigest() };
      case "commit": {
        const next = fingerprint(operation.data);
        if (digest === next) return { digest };
        if (operation.base !== digest) throw Error("Stale work data. Reconnect before saving.");
        serverSnapshot(operation.data);
        const previous = new Map(current.data.workThreads.map((thread) => [thread.id, thread]));
        for (const thread of operation.data.workThreads) {
          const old = previous.get(thread.id);
          if (thread.document.length > MAX_WORK_THREAD_DOCUMENT_LENGTH) throw Error("Document too large.");
          if (!old) continue;
          const revision = thread.documentRevision ?? 0;
          const base = old.documentRevision ?? 0;
          if (revision < base || (thread.document !== old.document && revision !== base + 1))
            throw Error("Document revision conflict.");
        }
        const remaining = new Map(operation.data.workThreads.map(t => [t.id, t]));
        const stopped: Promise<void>[] = [];
        this.replace({ ...current, data: operation.data }, () => {
          for (const id of previous.keys()) {
            if (!remaining.has(id)) {
              if (this.autonomous.isActive(id)) throw Error("Stop execution before deleting the thread.");
              this.autonomous.remove(id);
            }
          }
        });
        for (const [id, old] of previous) {
          const nextThread = remaining.get(id);
          if (this.autonomous.isActive(id) && (!nextThread?.autonomousExecution?.enabled ||
              nextThread.status === "finished" || nextThread.autonomousExecution.workspaceId !== old.autonomousExecution?.workspaceId))
            stopped.push(this.autonomous.cancel(id));
        }
        if (stopped.length) await Promise.all(stopped);
        this.autonomous.tick();
        return { digest: next };
      }
      case "run-queue":
        {
          if (operation.serverDeviceId !== undefined) {
            z.string().min(1).max(180).parse(operation.serverDeviceId);
            const active = this.dataset;
            if (active?.serverDeviceId && active.serverDeviceId !== operation.serverDeviceId)
              throw Error("Server Device identity does not match the active Server.");
            if (active && !active.serverDeviceId)
              this.replace({ ...active, serverDeviceId: operation.serverDeviceId });
          }
          const run = await this.autonomous.run(operation.workThreadId);
          return { autonomousRuns: run ? [run] : [] };
        }
      case "cancel-thread":
        await this.autonomous.cancel(operation.workThreadId);
        return { autonomousRuns: this.autonomous.list(operation.workThreadId) };
      case "assistant":
        return { value: await this.assistant.request(operation.input) };
      case "lookup":
        return { value: this.assistant.lookup(...operation.args) };
      default:
        throw Error("Unsupported operation.");
    }
  }

  private serverBundleDigest() {
    const bundle = fileURLToPath(import.meta.url);
    return createHash("sha256").update(readFileSync(bundle)).digest("hex");
  }

  private stop() {
    clearTimeout(this.retry);
    this.autonomous.close();
    this.assistant?.close();
    this.assistant = undefined;
  }
  async shutdown() {
    await this.autonomous.drain();
    this.close();
  }

  close() {
    this.stop();
    this.db.close();
  }
}
