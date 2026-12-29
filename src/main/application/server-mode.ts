import { boardSchema, taskCommand, changeTasks, emptyBoard, validateBoards, type TaskView } from "../../shared/tasks";
import { DeviceCommandRunner } from "../runtime/command-runner";
import { destination, remoteDevice } from "./server-deployment";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assistantInput } from "../../shared/assistant";
import { serverCommand, type ModeStatus, type ServerCommand } from "../../shared/server-mode";
import { JsonStore } from "../persistence/json-store";
import { Assistant } from "./assistant";
import {
  mergeBusinessData,
  sameWireData,
  serverSnapshot,
  businessData,
  fingerprint,
  type BusinessData,
  type Envelope,
  type Operation,
  type ServerReply,
  type Transfer,
} from "./server-data";

interface Config extends ModeStatus {
  owner: string;
  generation: string;
}

function save(file: string, value: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(value), { mode: 0o600, flush: true });
  renameSync(file + ".tmp", file);
}

// Noninteractive macOS SSH sessions often omit Homebrew and nvm from PATH.
const relay = `if test -x "$HOME/.superthread/server-node"; then
  exec "$HOME/.superthread/server-node" "$HOME/.superthread/server.mjs" request
fi
exec node "$HOME/.superthread/server.mjs" request`;

export function sshRequest(host: string, envelope: Envelope): Promise<ServerReply> {
  serverCommand.parse({ action: "check", host });
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ssh",
      [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "ConnectTimeout=6",
        "--",
        host,
        `sh -c '${relay}'`,
      ],
      { timeout: envelope.operation.action === "assistant" ? 150000 : 30000 },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.resume();
    child.on("error", reject);
    child.stdin.on("error", () => {});
    child.on("close", (code) => {
      try {
        if (code) throw Error();
        const result = JSON.parse(Buffer.concat(chunks).toString());
        if (result.error) reject(Error(result.error));
        else if (result.reply) resolve(result.reply);
        else throw Error();
      } catch {
        reject(Error("Server unavailable. Check SSH access and the SuperThread service."));
      }
    });
    child.stdin.end(JSON.stringify(envelope));
  });
}

export class ServerMode {
  private config: Config;
  private file: string;
  private agentHome: string;
  private agent: Assistant;
  private switching = false;
  private online?: boolean;
  private problem?: string;
  private pending: string;
  private pendingConflict = false;
  private verifiedCache?: { local: string; remote: string };

  constructor(
    private home: string,
    private store: JsonStore,
    private send = sshRequest,
    private updateServer?: (deviceId: string) => Promise<void>,
    private sendToDevice?: (id: string, host: string, envelope: Envelope) => Promise<ServerReply>,
    private expectedServerBundleDigest?: string,
  ) {
    this.file = join(home, "server-mode.json");
    this.pending = join(home, "server-write.json");
    this.agentHome = join(home, "personal-agent");
    this.config = existsSync(this.file)
      ? JSON.parse(readFileSync(this.file, "utf8"))
      : {
          mode: "local",
          owner: randomUUID(),
          generation: randomUUID(),
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        };
    this.agent = this.openAgent();
  }

  private openAgent() {
    return new Assistant(this.agentHome, () => this.store.snapshot());
  }
  get requiresStartupServerCheck() {
    return this.config.mode === "server";
  }
  private persist(next: Config) {
    save(this.file, next);
    this.config = next;
  }
  private async deviceRequest(id: string, host: string, envelope: Envelope): Promise<ServerReply> {
    const device = remoteDevice(this.store.snapshot().connections, id);
    if (destination(device) !== host)
      throw Error("The server device address changed. Restore its SSH settings.");
    const { stdout } = await new DeviceCommandRunner(device).run("sh", ["-c", relay], {
      input: JSON.stringify(envelope),
      timeoutMs: envelope.operation.action === "assistant" ? 150000 : 30000,
    });
    if (destination(remoteDevice(this.store.snapshot().connections, id)) !== host)
      throw Error("Server device changed during the request.");
    const response = JSON.parse(stdout);
    if (response.error) throw Error(response.error);
    if (!response.reply) throw Error("Invalid server response.");
    return response.reply;
  }

  private async call(operation: Operation, config = this.config) {
    if (!config.host) throw Error("Enter an SSH host.");
    try {
      const envelope: Envelope = {
        version: 1,
        owner: config.owner,
        generation: config.generation,
        operation,
      };
      const result = config.deviceId
        ? await (this.sendToDevice ?? this.deviceRequest.bind(this))(config.deviceId, config.host, envelope)
        : await this.send(config.host, envelope);
      this.online = true;
      this.problem = undefined;
      return result;
    } catch (e) {
      this.online = false;
      this.problem = e instanceof Error ? e.message : "Connection failed.";
      throw e;
    }
  }

  async initialize() {
    if (this.config.mode !== "local") {
      await this.store.load();
      await this.ensureServerBundle();
      try {
        if (this.config.mode !== "server") await this.finishSwitch();
        else this.config.run = (await this.recover()).run;
      } catch (error) {
        this.online = false;
        this.problem = error instanceof Error ? error.message : "Reconnect in Settings.";
      }
    }
    this.store.beforeSave = async (current, next) => {
      if (this.config.mode === "local") return;
      if (this.config.deviceId) {
        const device = remoteDevice(next.connections, this.config.deviceId);
        if (destination(device) !== this.config.host)
          throw Error("Switch to Local before changing the server device address.");
      }
      const local = fingerprint(businessData(current));
      const data = businessData(next);
      const digest = fingerprint(data);
      if (local === digest) return;
      if (this.config.mode !== "server") throw Error("Complete the mode switch in Settings.");
      if (existsSync(this.pending)) throw Error("Reconnect in Settings before saving.");
      const base = this.verifiedCache?.local === local ? this.verifiedCache.remote : local;
      save(this.pending, { base, next });
      const reply = await this.call({ action: "commit", base, data });
      if (reply.digest !== digest) throw Error("Server did not confirm this revision.");
      return () => {
        this.verifiedCache = undefined;
        this.clearPending();
      };
    };
  }

  private async ensureServerBundle() {
    if (this.config.mode !== "server" || !this.expectedServerBundleDigest) return;
    let remote = await this.call({ action: "status" });
    if (remote.serverBundleDigest === this.expectedServerBundleDigest) return;
    if (!this.config.deviceId || !this.updateServer)
      throw Error("Server code differs from this app. Select a saved Server Device in Settings and retry.");
    await this.updateServer(this.config.deviceId);
    remote = await this.call({ action: "status" });
    if (remote.serverBundleDigest !== this.expectedServerBundleDigest)
      throw Error("Server deployment completed, but its bundle verification did not match this app. Retry from startup.");
  }

  private clearPending() {
    if (existsSync(this.pending)) unlinkSync(this.pending);
    this.pendingConflict = false;
  }
  private async recover(useServerCopy = false) {
    const status = await this.call({ action: "status" });
    const cache = this.store.snapshot();
    if (existsSync(this.pending)) {
      const journal = JSON.parse(readFileSync(this.pending, "utf8"));
      const { base, next } = journal;
      const nextData = businessData(next);
      const cachedData = businessData(cache);
      if (status.digest === fingerprint(nextData)) {
        if (status.digest !== fingerprint(cachedData)) await this.store.restoreBusinessWrite(next);
      } else if (status.digest !== base || useServerCopy) {
        const remote = await this.readVerifiedData();
        const version = remote.data.schemaVersion;
        const permittedVersions = cache.schemaVersion === 23 ? [22, 23] : [cache.schemaVersion];
        const matchesBase = (data: typeof cachedData) => permittedVersions.some(schemaVersion =>
          fingerprint({ ...data, schemaVersion }) === base);

        if (sameWireData(remote.data, { ...nextData, schemaVersion: version })) {
          await this.store.restoreBusinessWrite(next);
          this.rememberRevision(remote.data, remote.digest);
        } else if (!useServerCopy && (matchesBase(remote.data) ||
            (matchesBase(cachedData) && sameWireData(remote.data, { ...cachedData, schemaVersion: version })))) {
          const data = { ...nextData, schemaVersion: cache.schemaVersion };
          const reply = await this.call({ action: "commit", base: remote.digest, data });
          if (reply.digest !== fingerprint(data)) throw Error("Server did not confirm the recovered revision.");
          await this.store.restoreBusinessWrite(next);
          this.rememberRevision(data, reply.digest);
        } else {
          this.pendingConflict = true;
          if (!useServerCopy) throw Error("The pending edit and Server records differ. Review the pending edit or choose ‘Back up pending edit and use Server copy’ in Data & Server.");
          const restored = mergeBusinessData(cache, remote.data);
          const backup = join(this.home, "pending-save-" + randomUUID() + ".json");
          save(backup, journal);
          this.persist({ ...this.config, pendingBackup: backup });
          await this.store.restoreBusinessWrite(restored);
          this.rememberRevision(remote.data, remote.digest);
        }
        this.clearPending();
        return status;
      }
      this.clearPending();
    }
    if (status.digest !== fingerprint(businessData(this.store.snapshot()))) {
      const remote = await this.readVerifiedData();
      await this.store.restoreBusinessWrite(mergeBusinessData(this.store.snapshot(), remote.data));
      this.rememberRevision(remote.data, remote.digest);
    } else {
      this.verifiedCache = undefined;
    }
    return status;
  }

  private async readVerifiedData() {
    const { data, digest } = await this.call({ action: "read" });
    if (!data || !digest || digest !== fingerprint(data)) throw Error("Could not verify Server records.");
    serverSnapshot(data);
    return { data, digest };
  }

  // Local normalization may reorder object keys. Future writes must still compare
  // against the exact revision that supplied the restored records.
  private rememberRevision(data: BusinessData, remote: string) {
    const cached = businessData(this.store.snapshot());
    if (!sameWireData(cached, { ...data, schemaVersion: cached.schemaVersion }))
      throw Error("Restored work records differ from the verified Server copy.");
    this.verifiedCache = { local: fingerprint(cached), remote };
  }

  tick() {
    if (this.config.mode === "local" && !this.switching) this.agent.tick();
  }
  close() {
    this.agent.close();
  }

  async request(raw: unknown) {
    const input = assistantInput.parse(raw);
    if (this.switching) throw Error("Switch in progress.");
    if (input.action === "history" || this.config.mode === "local") return this.agent.request(input);
    if (this.config.mode !== "server") throw Error("Complete the mode switch in Settings.");
    return (await this.call({ action: "assistant", input })).value;
  }
  async lookup(...args: Parameters<Assistant["lookup"]>) {
    if (this.switching) return [];
    if (this.config.mode === "local") return this.agent.lookup(...args);
    if (this.config.mode !== "server") return [];
    const generation = this.config.generation;
    const reply = await this.call({ action: "lookup", args });
    if (this.switching || this.config.mode !== "server" || this.config.generation !== generation) return [];
    return reply.value;
  }

  async tasks(raw: unknown): Promise<TaskView> {
    const input = taskCommand.parse(raw);
    return this.store.exclusive(async () => {
      const snapshot = this.store.snapshot();
      const thread = snapshot.workThreads.find(t => t.id === input.workThreadId);
      if (!thread) throw Error("Work Thread unavailable.");
      if (input.action !== "list" && thread.status === "finished") throw Error("Finished Work Threads are read-only.");
      const boards = snapshot.taskBoards ?? [];
      const cached = boards.find(b => b.workThreadId === thread.id);
      let activity: TaskView["activity"];
      let board = cached ?? emptyBoard(thread.id);
      const server = this.config.mode === "server";
      if (server) {
        try {
          if (existsSync(this.pending)) throw Error("Reconnect before updating tasks.");
          const reply = await this.call({ action: "tasks", input });
          if (!reply.board || reply.board.workThreadId !== thread.id) throw Error("Invalid Server task reply.");
          board = boardSchema.parse(reply.board);
          activity = reply.activity;
        } catch (error) {
          if (input.action !== "list") throw error;
          return { board, server, offline: true };
        }
      } else if (this.config.mode !== "local") throw Error("Complete the mode switch in Settings.");
      else if (input.action !== "list") changeTasks(board, input, new Date().toISOString(), randomUUID);
      if (input.action !== "list" || (server && board.revision !== (cached?.revision ?? 0)))
        await this.store.restoreTasks([...boards.filter(b => b.workThreadId !== thread.id), board]);
      return { board, server, activity };
    });
  }

  private async finishSwitch() {
    const config = this.config;
    if (config.mode === "activating") {
      const result = await this.call({ action: "activate" });
      if (result.digest !== fingerprint(businessData(this.store.snapshot())))
        throw Error("Activation verification failed.");
      this.persist({ ...config, mode: "server", run: undefined });
    } else if (config.mode === "returning") {
      const result = await this.call({ action: "return" });
      if (
        !result.agent ||
        !result.data ||
        !sameWireData(result.data, businessData(this.store.snapshot()))
      )
        throw Error("Returned data could not be verified.");
      if (!result.taskBoards) throw Error("Server did not return task data.");
      validateBoards(result.taskBoards, result.data.workThreads);
      await this.store.restoreTasks(result.taskBoards);
      Assistant.restore(this.agentHome, result.agent);
      this.agent = this.openAgent();
      this.verifiedCache = undefined;
      this.persist({ ...config, mode: "local", generation: randomUUID(), uploaded: undefined });
    }
  }

  async command(raw: unknown): Promise<ModeStatus> {
    const input = serverCommand.parse(raw);
    if (input.action === "status") {
      if (this.config.mode === "server" && !existsSync(this.pending)) {
        try {
          const remote = await this.call({ action: "status" });
          this.persist({ ...this.config, run: remote.run, autonomousRuns: remote.autonomousRuns });
        } catch (error) {
          this.problem = error instanceof Error ? error.message : "Server unavailable.";
        }
      }
      return this.status();
    }
    if ((input.action === "run-thread" || input.action === "cancel-thread") && this.config.mode !== "server")
      throw new Error("Switch to Server mode before controlling autonomous runs.");
    return this.store.exclusive(async () => {
      this.switching =
        input.action !== "check" || this.config.mode === "activating" || this.config.mode === "returning";
      try {
        await this.change(input);
        return this.status();
      } catch (error) {
        if (this.config.mode === "local" && input.action === "activate") {
          this.agent.close();
          this.agent = this.openAgent();
        }
        throw error;
      } finally {
        const switched = this.switching;
        this.switching = false;
        if (switched) this.tick();
      }
    });
  }
  private status(): ModeStatus {
    const { mode, host, deviceId, zone, uploaded, codex, run, autonomousRuns } = this.config;
    return {
      mode,
      deviceId,
      host,
      zone,
      uploaded,
      codex,
      run,
      autonomousRuns,
      online: mode === "server" && existsSync(this.pending) ? false : this.online,
      error: this.problem,
      pendingConflict: this.pendingConflict,
      pendingBackup: this.config.pendingBackup,
    };
  }
  private async change(input: ServerCommand) {
    const config = this.config;
    if (input.action === "use-server-copy" && (config.mode !== "server" || !this.pendingConflict))
      throw Error("Refresh Server status to review the pending save.");
    if (config.mode === "activating" || config.mode === "returning") return this.finishSwitch();
    if (config.mode === "server") {
      if (input.action === "run-thread" || input.action === "cancel-thread") {
        const operation: Operation = {
          action: input.action === "run-thread" ? "run-queue" : "cancel-thread",
          workThreadId: input.workThreadId!,
          ...(input.action === "run-thread" && this.config.deviceId ? { serverDeviceId: this.config.deviceId } : {}),
        };
        let result: ServerReply;
        try {
          result = await this.call(operation);
        } catch (error) {
          const message = error instanceof Error ? error.message : "";
          if (input.action !== "run-thread" || !this.config.deviceId || !this.updateServer || !message.includes("Unsupported operation."))
            throw error;
          await this.updateServer(this.config.deviceId);
          result = await this.call(operation);
        }
        this.persist({ ...config, autonomousRuns: result.autonomousRuns });
        return;
      }
      const remote = await this.recover(input.action === "use-server-copy");
      this.persist({ ...this.config, run: remote.run, autonomousRuns: remote.autonomousRuns });
      if (input.action === "local") {
        this.persist({ ...this.config, mode: "returning" });
        await this.finishSwitch();
      }
      return;
    }
    if (input.action === "local") return;
    const deviceId = input.deviceId ?? (input.host ? undefined : config.deviceId);
    const host = deviceId
      ? destination(remoteDevice(this.store.snapshot().connections, deviceId))
      : input.host || config.host;
    const target = { ...config, deviceId, host, zone: input.zone || config.zone };
    if (deviceId !== config.deviceId || host !== config.host || target.zone !== config.zone)
      target.uploaded = undefined;
    if (!target.host) throw Error("Enter an SSH host.");
    const { codex, taskProtocol } = await this.call({ action: "check" }, target);
    this.persist({ ...target, codex });
    if (input.action === "check") return;
    if (input.action === "activate" && target.uploaded === undefined)
      throw Error("Upload to this server first.");
    const snapshot = this.store.snapshot();
    if (taskProtocol !== 1) throw Error("Update SuperThread Server before transferring tasks.");
    const transfer: Transfer = { taskBoards: snapshot.taskBoards ?? [], zone: target.zone, data: businessData(snapshot), agent: this.agent.exportData() };
    transfer.serverDeviceId = target.deviceId;
    save(join(this.home, "before-server-" + target.generation + ".json"), {
      snapshot,
      agent: transfer.agent,
    });
    if (input.action === "activate") this.agent.close();
    const reply = await this.call({ action: "upload", transfer });
    if (reply.digest !== fingerprint(transfer)) throw Error("Upload verification failed.");
    this.persist({ ...this.config, uploaded: transfer.data.workThreads.length });
    if (input.action === "activate") {
      this.persist({ ...this.config, mode: "activating" });
      await this.finishSwitch();
    }
  }
}
