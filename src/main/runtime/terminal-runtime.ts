import { EventEmitter } from "node:events";
import { sshAuthenticationArgs, sshEnvironment } from "./ssh-auth";
import os from "node:os";
import { join } from "node:path";
import type { IPty } from "node-pty";
import * as pty from "node-pty";
import type { Device, DeviceConnection, Session, SessionActivityStatus, TerminalOutput, TerminalReplay, TerminalProcessInspection, Workspace } from "../../shared/domain";
import { DeviceCommandRunner, ProcessCommandRunner } from "./command-runner";
import { loginShellArgs, quoteShellArgument } from "./login-shell";
import { randomBytes } from "node:crypto";
import { appendTrackingGitConfig, GitTrackingDecoder, installGitTracking, trackingEnvironment, type GitTrackingEvent, type GitTrackingInstall } from "./git-commit-tracking";
import { CodexRecordingDecoder } from "./codex-recording";
import type { SuperThreadMcpTerminal } from "./superthread-mcp";
import { TerminalPidDecoder, terminalProcessArgs, terminalPrograms, terminalForegroundProcessArgs, terminalForegroundPrograms } from "./terminal-processes";
import { REMOTE_HEARTBEAT_MS, remoteTerminalCommand, remoteTerminalControl, remoteTerminalInput, remoteTerminalStart } from "./remote-terminal";
import { TerminalScripts, type DeployTerminalScripts } from "./terminal-scripts";
import { powerShellProcessArgs, powerShellTerminalArgs, windowsPowerShell } from "./windows-powershell";

interface LiveSession {
  pty: IPty;
  buffer: string;
  sequence: number;
  activityStatus: SessionActivityStatus;
  activityTimer?: NodeJS.Timeout;
  probing: boolean;
  deviceId: string;
  connection: DeviceConnection;
  supervised: boolean;
  nativePowerShell: boolean;
  remoteReady?: boolean;
  shellPid?: number;
  heartbeatTimer?: NodeJS.Timeout;
  closing?: boolean;
  cols: number;
  rows: number;
}
export interface TerminalExitEvent { sessionId: string; exitCode?: number; }
export interface TerminalActivityEvent { sessionId: string; activityStatus: SessionActivityStatus; resultReady: boolean; }

export function foregroundProcessIsBusy(output: string): boolean {
  const [processGroup, terminalProcessGroup] = output.trim().split(/\s+/).map(Number);
  return processGroup !== undefined && terminalProcessGroup !== undefined
    && Number.isInteger(processGroup) && Number.isInteger(terminalProcessGroup)
    && terminalProcessGroup > 0 && terminalProcessGroup !== processGroup;
}

export function sshTerminalArgs(connection: DeviceConnection, command: string): string[] {
  const config = connection.config;
  const target = config.user ? `${config.user}@${config.host}` : String(config.host);
  const args = [
    "-t",
    ...sshAuthenticationArgs(connection, false),
    "-o", "ConnectTimeout=5",
    "-o", "ServerAliveInterval=5",
    "-o", "ServerAliveCountMax=3"
  ];
  if (config.port) args.push("-p", String(config.port));
  args.push(target, command);
  return args;
}

const runLocalProbe = async (program: string, args: string[]): Promise<string> =>
  (await new ProcessCommandRunner().run(program, args, { timeoutMs: program === windowsPowerShell ? 6_000 : 1_500 })).stdout;
const runRemoteProbe = async (connection: DeviceConnection, args = terminalProcessArgs): Promise<string> =>
  (await new DeviceCommandRunner(connection).run("ps", args, { timeoutMs: 6_000 })).stdout;

export class TerminalRuntime extends EventEmitter {
  private readonly sessions = new Map<string, LiveSession>();
  private readonly scripts: TerminalScripts;
  private readonly tracking = new Map<string, Promise<GitTrackingInstall>>();
  private readonly trackingAvailable = new Map<string, GitTrackingInstall>();

  prepareGitTracking(connection: DeviceConnection): Promise<GitTrackingInstall> {
    const key = JSON.stringify(connection);
    const current = this.tracking.get(key);
    if (current) return current;
    const install = installGitTracking(connection, this.usesPowerShell(connection)).then(result => {
      this.trackingAvailable.set(key, result);
      return result;
    }).catch(error => {
      this.tracking.delete(key);
      throw error;
    });
    this.tracking.set(key, install);
    return install;
  }

  constructor(
    private readonly runProbe = runLocalProbe,
    private readonly spawnPty: typeof pty.spawn = pty.spawn,
    private readonly inspectRemote = runRemoteProbe,
    planningSkill?: string,
    deployScripts?: DeployTerminalScripts,
    private readonly usesPowerShell: (connection: DeviceConnection) => boolean = connection => process.platform === "win32" && connection.transport === "local"
  ) {
    super();
    this.scripts = new TerminalScripts(planningSkill, deployScripts);
  }

  async prepareDevice(connection: DeviceConnection): Promise<void> {
    if (!await this.scripts.ensure(connection)) throw new Error("Install Python 3 on this device to prepare its terminal environment.");
  }

  async create(session: Session, workspace: Workspace, device: Device, connection: DeviceConnection, codexResumeId?: string, document?: SuperThreadMcpTerminal, launchCommand?: string, trackGit = false): Promise<number> {
    if (session.kind && session.kind !== "shell") throw new Error("Only shell terminal sessions are supported");
    if (this.sessions.has(session.id)) throw new Error("Terminal session is already running");
    const nativePowerShell = this.usesPowerShell(connection);
    const remote = device.type === "remote";
    const supervised = remote;
    let installation = trackGit ? this.trackingAvailable.get(JSON.stringify(connection)) : undefined;
    if (trackGit && !remote && !installation) {
      installation = await this.prepareGitTracking(connection).catch(() => undefined);
    }
    const trackingToken = installation && randomBytes(24).toString("hex");
    let trackingError = "Git commit tracking is unavailable on this device.";
    const gitEnvironment = installation && trackingToken ? await trackingEnvironment(
      installation, trackingToken, workspace.path, new DeviceCommandRunner(connection)
    ).catch((error: unknown) => {
      trackingError = error instanceof Error ? error.message : trackingError;
      return undefined;
    }) : undefined;
    const cwd = session.cwd || workspace.path;
    const token = !nativePowerShell && (device.codexRecordingEnabled || document) ? randomBytes(24).toString("hex") : undefined;
    const scriptsAvailable = supervised
      ? await this.scripts.ensure(connection)
      : token ? await this.scripts.ensure(connection).catch(() => false) : false;
    if (supervised && !scriptsAvailable) throw new Error("Remote terminal cleanup requires Python 3. Install python3 on this device and reconnect.");
    if (this.sessions.has(session.id)) throw new Error("Terminal session is already running");
    const record = !!device.codexRecordingEnabled;
    const startupCommand = launchCommand ?? (codexResumeId ? `codex resume ${quoteShellArgument(codexResumeId)}` : undefined);
    const shellArgs = loginShellArgs(startupCommand);
    const nonce = supervised ? randomBytes(24).toString("hex") : undefined;
    let program = process.env.SHELL || "/bin/zsh";
    let args = shellArgs;
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("SUPERTHREAD_") && key !== "BASH_FUNC_codex%%")) as Record<string, string>;
    const trackingConfigured = gitEnvironment && (remote || appendTrackingGitConfig(env, gitEnvironment));
    if (gitEnvironment && !trackingConfigured) trackingError = "Git commit tracking could not extend GIT_CONFIG_COUNT.";
    if (nativePowerShell) {
      program = windowsPowerShell;
      args = powerShellTerminalArgs(cwd, launchCommand);
    } else if (nonce) {
      program = "ssh";
      args = sshTerminalArgs(connection, `cd ${quoteShellArgument(cwd)} && ${remoteTerminalCommand(this.scripts.directory, nonce)}`);
    } else if (token && scriptsAvailable) {
      program = "python3";
      args = ["-I", join(os.homedir(), this.scripts.directory, "collector.py"), "bootstrap"];
      env.SUPERTHREAD_CODEX_BOOTSTRAP = JSON.stringify({ token, command: startupCommand, document, record });
    } else if (token) {
      program = "/bin/sh";
      args = ["-c", `echo '[SuperThread] Codex recording unavailable. Check Python 3 and write access to ~/.superthread.' >&2; exec "\${SHELL:-/bin/sh}" ${shellArgs.map(quoteShellArgument).join(" ")}`];
    }
    const instance = this.spawnPty(program, args, {
      name: "xterm-256color", cols: 100, rows: 30,
      cwd: remote ? os.homedir() : cwd,
      env: { ...env, ...(remote ? sshEnvironment(connection) : {}), TERM: "xterm-256color", COLORTERM: "truecolor" } as Record<string, string>
    });
    const live: LiveSession = {
      pty: instance, buffer: "", sequence: 0,
      activityStatus: supervised || nativePowerShell ? "unknown" : "idle", probing: false,
      deviceId: device.id, connection, supervised, nativePowerShell, shellPid: supervised ? undefined : instance.pid, cols: 100, rows: 30
    };
    this.sessions.set(session.id, live);
    const reportTracking = (event: Omit<GitTrackingEvent, "terminalId" | "workspaceId"> | GitTrackingEvent) =>
      this.emit("git-tracking", { ...event, terminalId: session.id, workspaceId: workspace.id });
    const commitDecoder = trackingToken && trackingConfigured ? new GitTrackingDecoder(trackingToken, reportTracking) : undefined;
    if (trackGit && !trackingConfigured) reportTracking({ error: trackingError });
    const decoder = token && record ? new CodexRecordingDecoder(token, (event) => {
      if (!live.closing && this.sessions.get(session.id) === live) this.emit("codex-recording", { ...event, terminalId: session.id });
    }) : undefined;
    const pidDecoder = nonce ? new TerminalPidDecoder(nonce, (pid) => {
      if (!live.remoteReady || live.shellPid || live.closing || this.sessions.get(session.id) !== live) return;
      live.shellPid = pid;
      instance.write(remoteTerminalControl("ping"));
      live.heartbeatTimer = setInterval(() => {
        if (this.sessions.get(session.id) === live && !live.closing) instance.write(remoteTerminalControl("ping"));
      }, REMOTE_HEARTBEAT_MS);
      live.heartbeatTimer.unref();
    }, () => {
      if (live.remoteReady || live.closing || this.sessions.get(session.id) !== live) return;
      live.remoteReady = true;
      instance.write(remoteTerminalStart(nonce, { cols: live.cols, rows: live.rows, record, token, document, resumeId: codexResumeId, command: launchCommand, gitEnvironment }));
    }) : undefined;
    instance.onData((data) => {
      data = pidDecoder ? pidDecoder.feed(data) : data;
      data = decoder ? decoder.feed(data) : data;
      data = commitDecoder ? commitDecoder.feed(data) : data;
      if (!data) return;
      live.buffer = (live.buffer + data).slice(-64_000);
      live.sequence += 1;
      this.emit("output", { sessionId: session.id, data, sequence: live.sequence } satisfies TerminalOutput);
    });
    instance.onExit(({ exitCode }) => {
      if (live.activityTimer) clearInterval(live.activityTimer);
      if (live.heartbeatTimer) clearInterval(live.heartbeatTimer);
      if (supervised && !live.remoteReady) this.scripts.forget(connection);
      if (this.sessions.get(session.id) !== live) return;
      this.sessions.delete(session.id);
      this.emit("exit", { sessionId: session.id, exitCode } satisfies TerminalExitEvent);
    });
    // SSH uses the supervised Linux shell PID.
    // Close/quit inspection is on demand.
    if (!supervised && !nativePowerShell) {
      const probe = (): void => { void this.probeActivity(session.id, live); };
      live.activityTimer = setInterval(probe, 1_000);
      live.activityTimer.unref();
      probe();
    }
    return instance.pid;
  }

  async inspectPrograms(ids?: string[]): Promise<TerminalProcessInspection[]> {
    return this.inspectProcessSnapshot(ids, terminalProcessArgs, terminalPrograms);
  }

  async inspectForegroundPrograms(ids?: string[]): Promise<TerminalProcessInspection[]> {
    return this.inspectProcessSnapshot(ids, terminalForegroundProcessArgs, terminalForegroundPrograms);
  }

  private async inspectProcessSnapshot(ids: string[] | undefined, args: string[], parse: (output: string, rootPid: number) => string[]): Promise<TerminalProcessInspection[]> {
    const selected = new Set(ids ?? this.sessions.keys());
    const snapshots = new Map<string, Promise<string>>();
    return (await Promise.all([...this.sessions].filter(([id]) => selected.has(id)).map(async ([sessionId, live]) => {
      let programs: string[] = [];
      let error: string | undefined;
      try {
        if (!live.shellPid) throw new Error("Terminal is still connecting; shell PID is not available");
        const key = live.nativePowerShell ? "powershell" : live.supervised ? `remote:${live.deviceId}` : "local";
        let snapshot = snapshots.get(key);
        if (!snapshot) {
          snapshot = live.nativePowerShell ? this.runProbe(windowsPowerShell, powerShellProcessArgs)
            : live.supervised ? this.inspectRemote(live.connection, args) : this.runProbe("ps", args);
          snapshots.set(key, snapshot);
        }
        programs = (live.nativePowerShell ? terminalPrograms : parse)(await snapshot, live.shellPid);
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause);
      }
      return this.sessions.get(sessionId) === live ? { sessionId, programs, error } : undefined;
    }))).filter((item) => item !== undefined);
  }

  private async probeActivity(sessionId: string, live: LiveSession): Promise<void> {
    if (live.probing || this.sessions.get(sessionId) !== live) return;
    live.probing = true;
    try {
      const output = await this.runProbe("ps", ["-o", "pgid=", "-o", "tpgid=", "-p", String(live.pty.pid)]);
      if (this.sessions.get(sessionId) !== live) return;
      const activityStatus = foregroundProcessIsBusy(output) ? "busy" : "idle";
      if (live.activityStatus === activityStatus) return;
      const resultReady = live.activityStatus === "busy" && activityStatus === "idle";
      live.activityStatus = activityStatus;
      this.emit("activity", { sessionId, activityStatus, resultReady } satisfies TerminalActivityEvent);
    } catch {
      // A failed local sample must not invent a completion or running warning.
    } finally {
      live.probing = false;
    }
  }

  attach(id: string): TerminalReplay {
    const live = this.sessions.get(id);
    return { data: live?.buffer ?? "", sequence: live?.sequence ?? 0 };
  }

  has(id: string): boolean { return this.sessions.has(id); }
  preparePluginPaste(id: string): ((data: string) => void) | undefined {
    return this.preparePaste(id);
  }

  preparePaste(id: string): ((data: string) => void) | undefined {
    const live = this.sessions.get(id);
    if (!live || live.closing || (live.supervised && !live.remoteReady)) return;
    return data => {
      if (this.sessions.get(id) !== live || live.closing) throw new Error("Terminal changed before pasting");
      this.write(id, data);
    };
  }

  write(id: string, data: string): void {
    const live = this.sessions.get(id);
    if (!live || live.closing) return;
    live.pty.write(live.remoteReady ? remoteTerminalInput(data) : data);
  }
  resize(id: string, cols: number, rows: number): void {
    const live = this.sessions.get(id);
    if (!live || live.closing) return;
    live.cols = cols; live.rows = rows;
    live.pty.resize(cols, rows);
    if (live.remoteReady) live.pty.write(remoteTerminalControl("resize", cols, rows));
  }
  kill(id: string): void {
    const live = this.sessions.get(id);
    if (!live || live.closing) return;
    live.closing = true;
    if (live.heartbeatTimer) clearInterval(live.heartbeatTimer);
    if (live.remoteReady) live.pty.write(remoteTerminalControl("close"));
    live.pty.kill();
  }
}
