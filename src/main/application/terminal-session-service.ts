import { randomUUID } from "node:crypto";
import type { GitTrackingEvent } from "../runtime/git-commit-tracking";
import { commitKey, type ThreadCommit } from "../../shared/thread-archive";
import { codexActivityDays } from "../../shared/weekly-review";
import { localTodoDate } from "../../shared/todos";
import { type ResumeCodexInput, resumeCodexSessionSchema, unlinkCodexSessionSchema } from "../../shared/contract";
import { taskSessionRecord, codexResumeUnavailable, sameCodexSession } from "../../shared/codex-session";
import type {
  AppSnapshot, BrowseDirectoryInput, CreateSessionInput, CreateSessionResult, Device, DeviceConnection, DirectoryListing,
  InspectTerminalActivityInput, RenameSessionInput, CodexSessionLinkInput, RunningCodexSession, Session,
  TerminalOutput, TerminalProcessInspection, TerminalReplay, Workspace
} from "../../shared/domain";
import type { CodexRecordingEvent } from "../runtime/codex-recording";
import type { SuperThreadMcp } from "../runtime/superthread-mcp";
import type { TerminalRuntime, TerminalActivityEvent, TerminalExitEvent } from "../runtime/terminal-runtime";
import { errorMessage, id, now, requireConnection, requireDevice, requireWorkspace, requireWorkThread, type RecordStore } from "./records";
import type { WorkThreadLifecycleService } from "./work-thread-lifecycle-service";
import { nextTabOrder } from "./workspace-tab-service";
import { quoteShellArgument } from "../runtime/login-shell";
import { powerShellCommand } from "../runtime/windows-powershell";

export interface AgentLaunch {
  id: string;
  pluginId: string;
  name: string;
  command: string;
  args: string[];
  check: string;
}

interface SessionEvents {
  output: TerminalOutput;
  activity: TerminalActivityEvent;
  exit: TerminalExitEvent;
  "codex-recording": CodexRecordingEvent;
  "git-tracking": GitTrackingEvent;
}

interface SessionRuntime extends Pick<TerminalRuntime,
  "has" | "create" | "kill" | "attach" | "write" | "resize" | "inspectPrograms" | "inspectForegroundPrograms"> {
  on<K extends keyof SessionEvents>(event: K, listener: (value: SessionEvents[K]) => void): void;
}

interface SessionDependencies {
  threads: Pick<WorkThreadLifecycleService, "withThreadStart" | "assertThreadActive" | "assertThreadNotFinishing">;
  mcp?: Pick<SuperThreadMcp, "registerTerminal" | "closeTerminal">;
  documentPort(device: Device): number | undefined;
  initializeDevice?(deviceId: string): Promise<void>;
  gitTrackingEnabled?: boolean;
  usesPowerShell?(connection: DeviceConnection): boolean;
  browseDirectory(input: BrowseDirectoryInput): Promise<DirectoryListing>;
  isDeletingWorkspace(workspaceId: string): boolean;
  output(event: TerminalOutput): void;
  changed(): void;
  resolveAgent?(id: string, deviceId: string): Promise<AgentLaunch | undefined>;
  checkAgent?(deviceId: string, command: string): Promise<void>;
}

export class TerminalSessionService {
  private readonly pendingSessionCreations = new Map<string, Promise<CreateSessionResult>>();
  private readonly pendingCodexResumes = new Map<string, Promise<CreateSessionResult>>();
  private readonly startingSessions = new Map<string, TerminalExitEvent | undefined>();
  private readonly closingSessionIds = new Set<string>();
  private readonly runningCodex = new Map<string, RunningCodexSession>();
  private readonly terminalPrograms = new Map<string, TerminalProcessInspection>();
  private readonly pendingActivityInspections = new Map<InspectTerminalActivityInput["scope"], { key: string; result: Promise<TerminalProcessInspection[]> }>();
  private agentResolver?: (id: string, deviceId: string) => Promise<AgentLaunch | undefined>;

  constructor(
    private readonly store: RecordStore,
    private readonly terminals: SessionRuntime,
    private readonly deps: SessionDependencies
  ) {
    terminals.on("output", event => deps.output(event));
    terminals.on("activity", event => void this.markSessionActivity(event));
    terminals.on("exit", event => this.handleTerminalExit(event));
    terminals.on("codex-recording", event => {
      void this.recordCodexSession(event).catch((error) => console.error("Unable to save Codex session record", error));
    });
    terminals.on("git-tracking", event => {
      void this.recordGitTracking(event).catch(error => console.error("Unable to save Git commit tracking record", error));
    });
    this.agentResolver = deps.resolveAgent;
  }

  private async recordGitTracking(event: GitTrackingEvent): Promise<void> {
    await this.store.update(draft => {
      const workspace = draft.workspaces.find(item => item.id === event.workspaceId && item.kind === "main");
      const thread = draft.workThreads.find(item => item.id === workspace?.workThreadId);
      const device = draft.devices.find(item => item.id === workspace?.deviceId);
      const project = draft.projects.find(item => item.id === workspace?.projectId);
      if (!workspace || !thread || !device || !project || thread.status === "finished") return;
      if (!this.startingSessions.has(event.terminalId) &&
          !draft.sessions.some(session => session.id === event.terminalId && session.workspaceId === workspace.id)) return;
      const timestamp = now();
      const gaps = thread.commitTrackingGaps ??= [];
      const openGap = gaps.find(gap => gap.deviceId === device.id && !gap.endedAt);
      if ("error" in event) {
        if (!openGap) gaps.push({ deviceId: device.id, deviceName: device.name, startedAt: timestamp });
        return;
      }
      if (openGap) openGap.endedAt = timestamp;
      const commits = thread.mainCommits ??= [];
      const commit: ThreadCommit = {
        ...event.commit, branch: event.branch, projectId: project.id, projectName: project.name,
        workspaceId: workspace.id, workspaceName: workspace.name, deviceId: device.id
      };
      if (event.replaces && event.replaces !== commit.hash) {
        const index = commits.findIndex(item => item.projectId === project.id && item.hash === event.replaces);
        if (index >= 0) {
          const [replaced] = commits.splice(index, 1);
          const key = commitKey(replaced!);
          const superseded = thread.supersededMainCommitKeys ??= [];
          if (!superseded.includes(key)) superseded.push(key);
        } else if (!commits.some(item => commitKey(item) === commitKey(commit))) return;
      }
      if (!commits.some(item => commitKey(item) === commitKey(commit))) commits.push(commit);
    });
    this.deps.changed();
  }

  setAgentResolver(resolve: (id: string, deviceId: string) => Promise<AgentLaunch | undefined>): void { this.agentResolver = resolve; }

  reconcile(draft: AppSnapshot): void {
    const positions = new Map<string, number>();
    for (const session of draft.sessions) {
      session.kind ??= "shell";
      const position = positions.get(session.workspaceId) ?? 0;
      session.order ??= position;
      positions.set(session.workspaceId, position + 1);
      if (session.status === "running") session.activityStatus ??= "idle";
      if (session.status === "running" && !this.terminals.has(session.id)) {
        session.pid = undefined;
        session.exitReason = "runtime-stopped";
      }
    }
  }

  runtimeState(sessions: readonly Session[]): Pick<AppSnapshot, "runningCodexSessions" | "terminalPrograms"> {
    const running = new Set(sessions.filter(session => session.status === "running").map(session => session.id));
    const live = (id: string) => running.has(id) && this.terminals.has(id);
    return {
      runningCodexSessions: [...this.runningCodex.values()].filter(item => live(item.terminalId))
        .map(item => ({ ...item })),
      terminalPrograms: [...this.terminalPrograms.values()].filter(item => live(item.sessionId))
        .map(item => ({ ...item, programs: [...item.programs] }))
    };
  }

  stopWorkspaceTerminals(workspaceId: string): void {
    for (const session of this.store.snapshot().sessions) {
      if (session.workspaceId === workspaceId && (session.status === "running" || this.terminals.has(session.id))) {
        this.killTerminal(session.id);
      }
    }
  }

  clearCodexDevice(deviceId: string) {
    const snapshot = this.store.snapshot();
    const workspaces = new Set(snapshot.workspaces.filter(w => w.deviceId === deviceId).map(w => w.id));
    const ids = new Set(snapshot.sessions.filter(s => workspaces.has(s.workspaceId)).map(s => s.id));
    for (const [key, item] of this.runningCodex) if (ids.has(item.terminalId)) this.runningCodex.delete(key);
    this.deps.changed();
  }

  async recordCodexSession(event: CodexRecordingEvent): Promise<void> {
    const observedTitle = event.title?.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    const isSessionTitle = event.event === "SessionTitle";
    if (event.runId) {
      const key = JSON.stringify([event.terminalId, event.runId]);
      if (event.event === "LaunchEnd") {
        if (this.runningCodex.delete(key)) this.deps.changed();
        return;
      }
      const snapshot = this.store.snapshot();
      const terminal = snapshot.sessions.find((item) => item.id === event.terminalId);
      const workspace = snapshot.workspaces.find((item) => item.id === terminal?.workspaceId);
      if (terminal && workspace && this.terminals.has(terminal.id) && snapshot.devices.some((item) => item.id === workspace.deviceId && item.codexRecordingEnabled)) {
        const previous = this.runningCodex.get(key);
        if (event.event === "Activity") {
          if (previous?.codexSessionId !== event.id || !event.activity) return;
          const { state } = event.activity;
          // A finished turn does not establish whether the input is ready. Wait for Codex's idle status.
          if (state === "completed" || state === "interrupted") return;
          if (state === "idle" && !previous.idleVersion) {
            previous.idleVersion = randomUUID();
            this.deps.changed();
          } else if (state !== "idle" && previous.idleVersion) {
            delete previous.idleVersion;
            this.deps.changed();
          }
          return;
        }
        // A delayed prompt response from the old conversation cannot undo a fork/switch.
        if (event.event === "SessionStart" || !previous || previous.codexSessionId === event.id) {
          const identity = { codexSessionId: event.id, deviceId: workspace.deviceId, projectId: workspace.projectId };
          const saved = snapshot.workThreads.find((item) => item.id === workspace.workThreadId)?.codexSessions?.find((item) => sameCodexSession(item, identity));
          const current = previous?.codexSessionId === event.id ? previous : undefined;
          const title = current?.title || saved?.title || (isSessionTitle ? undefined : observedTitle);
          const sessionTitle = isSessionTitle ? observedTitle ?? "" : current?.sessionTitle ?? saved?.sessionTitle;
          this.runningCodex.set(key, { idleVersion: event.event === "SessionStart" ? undefined : current?.idleVersion, runId: event.runId, terminalId: terminal.id, codexSessionId: event.id, cwd: event.cwd, title, sessionTitle, lastSeenAt: now() });
          this.deps.changed();
        }
      }
    }
    if (event.event === "LaunchEnd" || event.event === "Activity") return;
    let recorded = false;
    await this.store.update((draft) => {
      const terminal = draft.sessions.find((item) => item.id === event.terminalId);
      const workspace = draft.workspaces.find((item) => item.id === terminal?.workspaceId);
      const thread = draft.workThreads.find((item) => item.id === workspace?.workThreadId);
      const device = draft.devices.find((item) => item.id === workspace?.deviceId);
      const project = draft.projects.find((item) => item.id === workspace?.projectId);
      if (!terminal || !workspace || !thread || !project || !device?.codexRecordingEnabled) return;
      const identity = { codexSessionId: event.id, deviceId: device.id, projectId: project.id };
      if (thread.unlinkedCodexSessions?.some((item) => sameCodexSession(item, identity))) return;
      const records = thread.codexSessions ??= [];
      const existing = records.find((item) => sameCodexSession(item, identity));
      const timestamp = now();
      const activityDay = localTodoDate(new Date(timestamp));
      // Only the first submitted prompt supplies a display label; no transcript is imported.
      const title = isSessionTitle ? undefined : observedTitle;
      if (existing) {
        const days = codexActivityDays(existing);
        existing.activityDays = days.includes(activityDay) ? days : [...days, activityDay];
        existing.lastSeenAt = timestamp;
        if (isSessionTitle) existing.sessionTitle = observedTitle ?? "";
        if (!existing.title && title) Object.assign(existing, { title, titleSource: "prompt" });
      } else {
        records.push({ ...identity, projectName: project.name, projectCode: project.code,
          deviceName: device.name, workspaceId: workspace.id, workspaceName: workspace.name,
          terminalId: terminal.id, cwd: event.cwd, ...(title ? { title, titleSource: "prompt" as const } : {}),
          ...(isSessionTitle ? { sessionTitle: observedTitle ?? "" } : {}),
          firstSeenAt: timestamp, lastSeenAt: timestamp, activityDays: [activityDay] });
      }
      recorded = true;
    });
    if (recorded) this.deps.changed();
  }

  async unlinkCodexSession(raw: CodexSessionLinkInput): Promise<void> {
    const { workThreadId, ...identity } = unlinkCodexSessionSchema.parse(raw);
    let removed = false;
    await this.store.update((draft) => {
      const thread = requireWorkThread(draft, workThreadId);
      const records = thread.codexSessions;
      if (!records?.some((item) => sameCodexSession(item, identity))) return;
      thread.codexSessions = records.filter((item) => !sameCodexSession(item, identity));
      // Later hook events can keep reporting a session after its link is removed.
      (thread.unlinkedCodexSessions ??= []).push(identity);
      removed = true;
    });
    if (removed) this.deps.changed();
  }

  createSession(input: CreateSessionInput): Promise<CreateSessionResult> {
    const key = JSON.stringify([input.workspaceId, input.kind ?? "shell", input.name?.trim() ?? "", input.terminalPresetId]);
    const pending = this.pendingSessionCreations.get(key);
    if (pending) return pending;
    const creation = this.deps.threads.withThreadStart(requireWorkspace(this.store.snapshot(), input.workspaceId).workThreadId, () => this.createSessionOnce(input)).finally(() => {
      if (this.pendingSessionCreations.get(key) === creation) this.pendingSessionCreations.delete(key);
    });
    this.pendingSessionCreations.set(key, creation);
    return creation;
  }

  private resumeRecord(snapshot: AppSnapshot, input: ResumeCodexInput) {
    if (!input.task) return snapshot.workThreads.find(t => t.id === input.workThreadId)?.codexSessions?.find(r => sameCodexSession(r, input));
    const { runId, workspaceId } = input.task;
    const run = snapshot.taskBoards?.find(b => b.workThreadId === input.workThreadId)?.runs
      .find(r => r.id === runId && r.workThreadId === input.workThreadId && r.taskId);
    const record = run && taskSessionRecord(snapshot, run, workspaceId);
    return record && record.workspaceId === workspaceId && sameCodexSession(record, input) ? record : undefined;
  }

  resumeCodexSession(raw: ResumeCodexInput): Promise<CreateSessionResult> {
    const input = resumeCodexSessionSchema.parse(raw);
    const key = JSON.stringify([input.workThreadId, input.projectId, input.deviceId, input.codexSessionId, input.task?.workspaceId]);
    const pending = this.pendingCodexResumes.get(key);
    if (pending) return pending;
    const creation = this.deps.threads.withThreadStart(input.workThreadId, () => this.resumeCodexSessionOnce(input)).finally(() => {
      if (this.pendingCodexResumes.get(key) === creation) this.pendingCodexResumes.delete(key);
    });
    this.pendingCodexResumes.set(key, creation);
    return creation;
  }

  private async resumeCodexSessionOnce(input: ResumeCodexInput): Promise<CreateSessionResult> {
    const snapshot = this.store.snapshot();
    const record = this.resumeRecord(snapshot, input);
    if (!record) throw new Error("Codex session record not found in this Work Thread.");
    const unavailable = this.resumeUnavailable(snapshot, input.workThreadId, record);
    if (unavailable) throw new Error(unavailable);
    this.deps.threads.assertThreadNotFinishing(input.workThreadId);
    if (this.deps.isDeletingWorkspace(record.workspaceId)) throw new Error("Workspace deletion is already in progress.");
    if (this.deps.initializeDevice) await this.deps.initializeDevice(record.deviceId);
    const { path: cwd } = await this.deps.browseDirectory({ deviceId: record.deviceId, path: record.cwd });
    return this.createSessionOnce({ workspaceId: record.workspaceId, name: `Codex · ${record.codexSessionId.slice(0, 8)}` }, { input, cwd });
  }

  private async createSessionOnce(input: CreateSessionInput, codexResume?: { input: ResumeCodexInput; cwd: string }): Promise<CreateSessionResult> {
    if (input.kind && input.kind !== "shell") throw new Error("Only shell terminal sessions are supported");
    const snapshot = this.store.snapshot();
    const workspace = requireWorkspace(snapshot, input.workspaceId);
    if (codexResume) {
      const record = this.resumeRecord(snapshot, codexResume.input);
      if (!record || record.workspaceId !== workspace.id) throw new Error("Codex session record is no longer available.");
      const unavailable = this.resumeUnavailable(snapshot, codexResume.input.workThreadId, record);
      if (unavailable) throw new Error(unavailable);
      if (this.deps.isDeletingWorkspace(workspace.id)) throw new Error("Workspace deletion is already in progress.");
    }
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    if (workspace.workThreadId) this.deps.threads.assertThreadActive(snapshot, workspace.workThreadId);
    const device = requireDevice(snapshot, workspace.deviceId);
    const connection = requireConnection(snapshot, device.id);
    const preset = input.terminalPresetId ? device.terminalPresets?.find((item) => item.id === input.terminalPresetId) : undefined;
    if (input.terminalPresetId && !preset) throw new Error("Custom terminal entry does not exist on this workspace’s device");
    if (preset && input.kind && input.kind !== "shell") throw new Error("Custom terminals must use a shell");
    const agent = input.agentId ? await this.agentResolver?.(input.agentId, device.id) : undefined;
    if (input.agentId && !agent) throw new Error("Agent is unavailable or disabled");
    if (agent && this.deps.checkAgent) await this.deps.checkAgent(device.id, agent.check);
    if (this.deps.initializeDevice) await this.deps.initializeDevice(device.id);
    const cwd = codexResume?.cwd ?? (preset ? (await this.deps.browseDirectory({ deviceId: device.id, path: preset.path })).path : workspace.path);
    const kind = "shell";
    const timestamp = now();
    const sessionId = id("session");
    const session: Session = {
      id: sessionId,
      workspaceId: workspace.id,
      name: preset?.name || agent?.name || input.name || this.nextSessionName(snapshot, workspace.id),
      status: "running",
      kind,
      order: nextTabOrder(snapshot, workspace.id),
      shell: this.shellName(connection),
      cwd,
      activityStatus: device.type === "remote" || this.deps.usesPowerShell?.(connection) ? "unknown" : "idle",
      ...(agent ? { agentId: agent.id, agentPluginId: agent.pluginId } : {}),
      createdAt: timestamp
    };
    const launchCommand = agent && this.agentCommand(agent, connection);
    await this.startTerminal(session, workspace, device, connection, (draft, pid) => {
      if (workspace.workThreadId) this.deps.threads.assertThreadActive(draft, workspace.workThreadId);
      requireWorkspace(draft, workspace.id);
      if (codexResume) {
        if (codexResume.input.task && !this.resumeRecord(draft, codexResume.input))
          throw Error("Task session is no longer available.");
        const thread = draft.workThreads.find((item) => item.id === codexResume.input.workThreadId);
        if (thread?.status !== "active") throw new Error("Continue or reopen this Work Thread before resuming a Codex session.");
        if (this.deps.isDeletingWorkspace(workspace.id)) throw new Error("Workspace deletion is already in progress.");
      }
      session.pid = pid;
      if (!preset?.name && !input.name) session.name = this.nextSessionName(draft, workspace.id);
      session.order = nextTabOrder(draft, workspace.id);
      draft.sessions.push({ ...session });
    }, codexResume?.input.codexSessionId, launchCommand);
    this.deps.changed();
    return { session };
  }

  resumeSession(sessionId: string): Promise<void> {
    const snapshot = this.store.snapshot();
    const session = snapshot.sessions.find((item) => item.id === sessionId);
    if (!session) return Promise.reject(new Error("Terminal session not found"));
    return this.deps.threads.withThreadStart(requireWorkspace(snapshot, session.workspaceId).workThreadId, () => this.resumeSessionOnce(sessionId));
  }

  private async resumeSessionOnce(sessionId: string): Promise<void> {
    const snapshot = this.store.snapshot();
    const session = snapshot.sessions.find((item) => item.id === sessionId);
    if (!session) throw new Error("Terminal session not found");
    if (session.status !== "exited" && session.status !== "restore-failed") throw new Error("Only an exited or failed terminal session can be resumed");
    if (this.terminals.has(session.id)) throw new Error("Terminal session is already running");
    const workspace = requireWorkspace(snapshot, session.workspaceId);
    if (workspace.workThreadId) this.deps.threads.assertThreadNotFinishing(workspace.workThreadId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    const device = requireDevice(snapshot, workspace.deviceId);
    const connection = requireConnection(snapshot, device.id);
    try {
      if (this.deps.initializeDevice) await this.deps.initializeDevice(device.id);
      await this.restoreSession(session, workspace, device, connection);
    } catch (error) {
      await this.markRestoreFailed(session.id, error);
      throw error;
    }
    this.deps.changed();
  }

  // Startup recovers existing sessions even on pending threads. A manual resume starts new work.
  async restoreInterruptedSessions(workspaceId?: string): Promise<void> {
    for (const { id } of this.store.snapshot().sessions.filter(item => item.exitReason === "runtime-stopped")) {
      const snapshot = this.store.snapshot();
      const session = snapshot.sessions.find(item => item.id === id);
      if (session?.status !== "running" || session.exitReason !== "runtime-stopped" || this.terminals.has(id)) continue;
      try {
        const workspace = requireWorkspace(snapshot, session.workspaceId);
        if (workspaceId && workspace.id !== workspaceId) continue;
        if (workspace.status !== "ready") throw new Error("Workspace is not ready");
        const device = requireDevice(snapshot, workspace.deviceId);
        if (!workspaceId && this.deps.gitTrackingEnabled && device.type === "remote" && workspace.kind === "main" &&
            workspace.workThreadId && snapshot.checkouts.find(checkout => checkout.id === workspace.checkoutId)?.isGit !== false) continue;
        await this.restoreSession(session, workspace, device, requireConnection(snapshot, device.id));
      } catch (error) {
        await this.markRestoreFailed(id, error);
        continue;
      }
      this.deps.changed();
    }
  }

  private async restoreSession(session: Session, workspace: Workspace, device: Device, connection: DeviceConnection): Promise<void> {
    const restored: Session = {
      ...session,
      cwd: session.cwd || workspace.path,
      shell: this.shellName(connection),
      activityStatus: device.type === "remote" || this.deps.usesPowerShell?.(connection) ? "unknown" : session.resultUnread ? "waiting-input" : "idle"
    };
    const restoredAgent = restored.agentId && this.agentResolver ? await this.agentResolver(restored.agentId, device.id) : undefined;
    if (restored.agentId && !restoredAgent) throw new Error("Agent is unavailable or disabled");
    if (restoredAgent && this.deps.checkAgent) await this.deps.checkAgent(device.id, restoredAgent.check);
    const launchCommand = restoredAgent ? this.agentCommand(restoredAgent, connection) : undefined;
    await this.startTerminal(restored, workspace, device, connection, (draft, pid) => {
      const current = draft.sessions.find(item => item.id === session.id);
      if (!current) throw new Error("Terminal session not found");
      Object.assign(current, {
        status: "running", pid, cwd: restored.cwd, shell: restored.shell, activityStatus: restored.activityStatus,
        restoredAt: now(), restoreError: undefined, exitReason: undefined, exitCode: undefined
      });
      delete current.exitedAt;
    }, undefined, launchCommand);
  }

  private agentCommand(agent: AgentLaunch, connection: DeviceConnection): string {
    return this.deps.usesPowerShell?.(connection) ? powerShellCommand(agent.command, ...agent.args)
      : [agent.command, ...agent.args].map(quoteShellArgument).join(" ");
  }

  private shellName(connection: DeviceConnection): string {
    if (connection.transport === "ssh") return "ssh";
    if (this.deps.usesPowerShell?.(connection)) return "powershell.exe";
    return process.platform === "win32" ? "powershell.exe" : process.env.SHELL || "/bin/zsh";
  }

  private resumeUnavailable(snapshot: AppSnapshot, workThreadId: string, record: import("../../shared/domain").CodexSessionRecord): string | undefined {
    const connection = snapshot.connections.find(item => item.deviceId === record.deviceId);
    return codexResumeUnavailable(snapshot, workThreadId, record, !!connection && this.deps.usesPowerShell?.(connection));
  }

  private async markRestoreFailed(sessionId: string, error: unknown): Promise<void> {
    await this.store.update(draft => {
      const current = draft.sessions.find(item => item.id === sessionId);
      if (!current) return;
      Object.assign(current, {
        status: "restore-failed", pid: undefined, activityStatus: undefined,
        exitReason: "restore-failed", restoreError: errorMessage(error), exitedAt: now()
      });
    });
    this.deps.changed();
  }

  attachSession(id: string): TerminalReplay { return this.terminals.attach(id); }
  writeSession(id: string, data: string): void { this.terminals.write(id, data); }
  resizeSession(id: string, cols: number, rows: number): void { this.terminals.resize(id, cols, rows); }

  async inspectTerminalPrograms(ids?: string[]): Promise<{ running: string[]; unchecked: string[] }> {
    const inspections = await this.terminals.inspectPrograms(ids);
    const snapshot = this.store.snapshot();
    const result = { running: [] as string[], unchecked: [] as string[] };
    for (const inspection of inspections) {
      const session = snapshot.sessions.find((item) => item.id === inspection.sessionId);
      if (!session || !this.terminals.has(session.id)) continue;
      const workspace = snapshot.workspaces.find((item) => item.id === session.workspaceId);
      const prefix = ids?.length === 1 ? "" : `${workspace?.name ?? "Unknown workspace"} / ${session.name} — `;
      const titles = [...this.runningCodex.values()]
        .filter(item => item.terminalId === session.id)
        .map(item => item.sessionTitle || item.title).filter(Boolean);
      const summary = titles.length ? `Codex · ${titles.join(", ")}` : inspection.programs.join(", ");
      if (inspection.programs.length) result.running.push(prefix + summary);
      if (inspection.error) result.unchecked.push(prefix + inspection.error);
    }
    return result;
  }

  inspectTerminalActivity(input: InspectTerminalActivityInput): Promise<TerminalProcessInspection[]> {
    const snapshot = this.store.snapshot();
    const sessions = snapshot.sessions.filter((session) => {
      const workspace = snapshot.workspaces.find((item) => item.id === session.workspaceId);
      return session.status === "running" && this.terminals.has(session.id)
        && snapshot.devices.some((device) => device.id === workspace?.deviceId && device.type === input.scope);
    });
    const key = JSON.stringify(sessions.map((session) => [session.id, session.pid]).sort());
    const pending = this.pendingActivityInspections.get(input.scope);
    if (pending) {
      // A terminal created/restarted during an SSH check still needs its own sample.
      return pending.key === key ? pending.result : pending.result.then(() => this.inspectTerminalActivity(input));
    }
    const ids = sessions.map((session) => session.id);
    const inspection = this.inspectAndRememberTerminalActivity(ids).finally(() => this.pendingActivityInspections.delete(input.scope));
    this.pendingActivityInspections.set(input.scope, { key, result: inspection });
    return inspection;
  }

  private async inspectAndRememberTerminalActivity(ids: string[]): Promise<TerminalProcessInspection[]> {
    // Activity means the shell is occupied; quit separately includes background/stopped jobs.
    const inspections = await this.terminals.inspectForegroundPrograms(ids);
    let changed = false;
    const live = inspections.filter((item) => this.terminals.has(item.sessionId));
    for (const item of live) {
      const previous = this.terminalPrograms.get(item.sessionId);
      const next = item.programs.length || item.error ? item : undefined;
      if (JSON.stringify(previous) === JSON.stringify(next)) continue;
      if (next) this.terminalPrograms.set(item.sessionId, { ...next, programs: [...next.programs] });
      else this.terminalPrograms.delete(item.sessionId);
      changed = true;
    }
    if (changed) this.deps.changed();
    return live;
  }

  private async startTerminal(
    session: Session, workspace: Workspace, device: Device, connection: DeviceConnection,
    persist: (draft: AppSnapshot, pid: number) => void, codexResumeId?: string, launchCommand?: string
  ): Promise<void> {
    const port = this.deps.usesPowerShell?.(connection) ? undefined : this.deps.documentPort(device);
    const scope = workspace.workThreadId ? { workThreadId: workspace.workThreadId } : { workspaceId: workspace.id };
    const document = port ? this.deps.mcp?.registerTerminal(session.id, port, scope) : undefined;
    // A shell can exit before its PID is committed. Buffer that exit until the record is visible.
    this.startingSessions.set(session.id, undefined);
    let spawned = false;
    let earlyExit: TerminalExitEvent | undefined;
    try {
      const trackGit = this.deps.gitTrackingEnabled && workspace.kind === "main" && Boolean(workspace.workThreadId) &&
        this.store.snapshot().checkouts.find(checkout => checkout.id === workspace.checkoutId)?.isGit !== false;
      const pid = await this.terminals.create(session, workspace, device, connection, codexResumeId, document, launchCommand, trackGit);
      spawned = true;
      await this.store.update(draft => persist(draft, pid));
      earlyExit = this.startingSessions.get(session.id);
    } catch (error) {
      this.deps.mcp?.closeTerminal(session.id);
      if (spawned) this.terminals.kill(session.id);
      throw error;
    } finally {
      this.startingSessions.delete(session.id);
    }
    if (earlyExit) await this.markSessionExited(session.id, earlyExit.exitCode);
  }

  private killTerminal(id: string): void {
    this.deps.mcp?.closeTerminal(id);
    this.terminals.kill(id);
  }

  async killSession(id: string, _force = false): Promise<void> {
    const snapshot = this.store.snapshot();
    const session = snapshot.sessions.find((item) => item.id === id);
    if (!session) return;
    const running = this.terminals.has(id);
    this.closingSessionIds.add(id);
    try {
      await this.store.update((draft) => {
        draft.sessions = draft.sessions.filter((item) => item.id !== id);
      });
      this.deps.changed();
      if (running) this.killTerminal(id);
    } finally {
      this.closingSessionIds.delete(id);
    }
  }

  async markSessionViewed(sessionId: string): Promise<void> {
    await this.store.update((draft) => {
      const session = draft.sessions.find((item) => item.id === sessionId);
      if (session) {
        session.resultUnread = false;
        if (session.activityStatus === "waiting-input") session.activityStatus = "idle";
      }
    });
    this.deps.changed();
  }

  async renameSession(input: RenameSessionInput): Promise<void> {
    const name = input.name.trim();
    const snapshot = this.store.snapshot();
    const current = snapshot.sessions.find((item) => item.id === input.id);
    if (!current) throw new Error("Terminal session not found");
    await this.store.update((draft) => {
      const session = draft.sessions.find((item) => item.id === input.id);
      if (!session) throw new Error("Terminal session not found");
      session.name = name;
    });
    this.deps.changed();
  }

  private nextSessionName(snapshot: AppSnapshot, workspaceId: string): string {
    const sessions = snapshot.sessions.filter((item) => item.workspaceId === workspaceId);
    const names = new Set(sessions.map((item) => item.name));
    let number = sessions.length + 1;
    while (names.has(`Terminal ${number}`)) number += 1;
    return `Terminal ${number}`;
  }

  private async markSessionActivity(event: TerminalActivityEvent): Promise<void> {
    if (this.closingSessionIds.has(event.sessionId)) return;
    await this.store.update((draft) => {
      const session = draft.sessions.find((item) => item.id === event.sessionId);
      if (session?.status !== "running") return;
      if (event.activityStatus === "busy") {
        session.activityStatus = "busy";
        session.resultUnread = false;
      } else if (event.resultReady) {
        session.resultUnread = true;
        session.activityStatus = "waiting-input";
      } else {
        session.activityStatus = session.resultUnread ? "waiting-input" : "idle";
      }
    });
    this.deps.changed();
  }

  private handleTerminalExit(event: TerminalExitEvent): void {
    this.deps.mcp?.closeTerminal(event.sessionId);
    this.terminalPrograms.delete(event.sessionId);
    for (const [key, item] of this.runningCodex) {
      if (item.terminalId === event.sessionId) this.runningCodex.delete(key);
    }
    if (this.startingSessions.has(event.sessionId)) {
      this.startingSessions.set(event.sessionId, event);
      return;
    }
    void this.markSessionExited(event.sessionId, event.exitCode);
  }

  private async markSessionExited(sessionId: string, exitCode?: number): Promise<void> {
    if (this.closingSessionIds.has(sessionId)) return;
    await this.store.update((draft) => {
      const session = draft.sessions.find((item) => item.id === sessionId);
      if (session?.status === "running") Object.assign(session, {
        status: "exited",
        exitedAt: now(),
        pid: undefined,
        activityStatus: undefined,
        exitReason: "process-exit",
        exitCode,
        resultUnread: exitCode === 0
      });
    });
    this.deps.changed();
  }
}
