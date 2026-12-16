import { configureThreadSchema } from "../../shared/contract";
import { batchWorkspaceError, workspaceConfigurationError } from "../../shared/work-thread-creation";
import { threadCheckouts, type ConfigureThread, type ThreadEnvironment } from "../../shared/thread-environment";
import { predecessorCompleted, validatePredecessor, waitingThreads, type SetWorkThreadPlanInput, type WorkThreadPlan } from "../../shared/work-thread-plan";
import type { FinishWorkThreadInput, WorkThreadFinishInspection, WorkspaceDeleteInspection } from "../../shared/work-thread-finish";
import type { WorkspaceGitBaseline, WorkspaceChangeRecord, WorkspaceChangeInspection } from "../../shared/workspace-changes";
import { finishWorkThreadSchema, resumeCodexSessionSchema, setWorkspacePinnedSchema } from "../../shared/contract";
import { codexResumeUnavailable } from "../../shared/codex-session";
import { createWorkspaceMergeRequestSchema } from "../../shared/contract";
import type { CreateWorkspaceMergeRequestInput, WorkspaceMergeRequest, WorkspaceMergeRequestResult, WorkspaceMergeRequestOperation, GitMergeRequestPreparation } from "../../shared/merge-request";
import type { SaveGitHostingConnectionInput, BindGitHostingConnectionInput, GitHostingConnection } from "../../shared/git-hosting";
import { saveGitHostingConnectionSchema } from "../../shared/git-hosting";
import { GitHostingError, gitHostingFailure } from "../runtime/git-hosting-client";
import type { GitHostingService } from "./git-hosting-service";
import { MergeRequestRuntime } from "../runtime/merge-request-runtime";
import { WorkThreadCreationCoordinator } from "./work-thread-creation";
import { normalizeBrowserUrl } from "../../shared/browser-url";
import { WorkspaceFileRuntime } from "../runtime/workspace-file-runtime";
import { ExperimentResultsRuntime } from "../runtime/experiment-results-runtime";
import type { SendExperimentResultsToCodexInput } from "../../shared/experiment-results";
import type { SendFeishuDocumentToCodexInput } from "../../shared/workspace-markdown";
import type { FilePreviewTab, WorkspaceFileInput, WorkspaceFileLocation, NavigateFilePreviewInput } from "../../shared/domain";
import type { BrowserTab, CreateBrowserInput, NavigateBrowserInput, ReorderWorkspaceTabsInput } from "../../shared/domain";
import { EventEmitter } from "node:events";
import { hostname } from "node:os";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import type {
  CreateTodoInput, UpdateTodoInput, TodoTarget,
  AddProjectInput,
  AddRemoteDeviceInput,
  SetDeviceCodexRecordingInput,
  AppSnapshot,
  RunningCodexSession,
  TerminalProcessInspection, InspectTerminalActivityInput,
  AppSettings,
  BrowseDirectoryInput,
  CreateSessionResult,
  CreateSessionInput,
  ResumeCodexSessionInput,
  CreateWorkThreadInput,
  PendingWorkThreadInput,
  CreateWorkspaceInput,
  WorkspaceLinkInput,
  WorkspaceLinkCandidate,
  Device,
  DeviceConnection,
  DirectoryListing,
  SaveTerminalPresetInput,
  DeleteTerminalPresetInput,
  Project,
  ReorderSessionsInput,
  RenameSessionInput,
  RenameWorkspaceInput,
  RenameWorkThreadInput,
  Session,
  SessionActivityStatus,
  SetWorkThreadPinnedInput,
  SetWorkspacePinnedInput,
  ReorderWorkThreadsInput,
  SaveWorkThreadDocumentInput,
  SaveWorkThreadDocumentResult,
  SetupProjectInput,
  TerminalReplay,
  Todo,
  UpdateProjectInput,
  UpdateRemoteDeviceInput,
  WorkThread,
  Workspace
} from "../../shared/domain";
import { addProjectSchema, updateProjectSchema, appSettingsSchema, createWorkThreadSchema, createTodoSchema, updateTodoSchema, todoTargetSchema, setWorkThreadPlanSchema, pendingNoteSchema, pendingWorkThreadSchema } from "../../shared/contract";
import { createPlannedWorkThreadsSchema, type CreatedPlannedWorkThread } from "../../shared/contract";
import { settleWorkThreadTime } from "../../shared/work-thread-age";
import { projectCodeError } from "../../shared/project-code";
import { sortedWorkThreads } from "../../shared/work-thread-order";
import { JsonStore } from "../persistence/json-store";
import type { SshCredentialStore } from "../persistence/ssh-credential-store";
import { DeviceCommandRunner, type CommandRunner } from "../runtime/command-runner";
import { DirectoryRuntime } from "../runtime/directory-runtime";
import { GitRuntime, type RepositoryInfo, type WorkspaceDeleteRisk } from "../runtime/git-runtime";
export type { WorkspaceDeleteRisk } from "../runtime/git-runtime";
import { SshTunnelSupervisor } from "../runtime/ssh-tunnel-supervisor";
import type { SshTunnelConfig, SshTunnelRuntime } from "../../shared/domain";
import { tunnelConflicts } from "../../shared/ssh-tunnels";
import { TerminalRuntime, type TerminalActivityEvent, type TerminalExitEvent } from "../runtime/terminal-runtime";
import type { CodexRecordingEvent, CodexRecordingInstaller } from "../runtime/codex-recording";
import { CodexDocumentMcp, type CodexWorkThreadScope, type DocumentEdit } from "../runtime/codex-document-mcp";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "../../shared/app-settings";

const id = (prefix: string): string => `${prefix}_${randomUUID().slice(0, 8)}`;
const now = (): string => new Date().toISOString();
const canonicalName = (name: string): string => name.trim().toLowerCase();
function newTodo({ title, date }: Pick<Todo, "title" | "date">, timestamp: string): Todo {
  return { id: id("todo"), title, createdAt: timestamp, updatedAt: timestamp, ...(date === undefined ? {} : { date }) };
}

const unsafeProjectName = (name: string): string | null => {
  const trimmed = name.trim();
  if (!trimmed) return "Project name is required";
  if (trimmed.length > 80) return "Project name must be 80 characters or fewer";
  if (trimmed === "." || trimmed === ".." || /[\\/]/.test(trimmed)) return "Project name cannot contain path separators or reserved directory names";
  return null;
};
const repositoryNameFromUrl = (repositoryUrl: string): string => repositoryUrl.trim().split(/[/:]/).at(-1)?.replace(/\.git$/, "") || "repository";

export interface WorkspaceGitRuntime {
  inspect(repositoryPath: string): Promise<RepositoryInfo>;
  clone(repositoryUrl: string, parentDirectory: string): Promise<RepositoryInfo>;
  createWorktree(checkoutPath: string, projectCode: string, workspaceName: string, baseBranch: string): Promise<{ path: string; branch: string }>;
  listWorkspaceLinkCandidates(checkoutPath: string): Promise<WorkspaceLinkCandidate[]>;
  linkWorktreePaths(checkoutPath: string, workspacePath: string, paths: string[]): Promise<void>;
  captureWorkspaceBaseline?(workspacePath: string): Promise<WorkspaceGitBaseline>;
  inspectWorkspaceChanges?(workspacePath: string, baseBranch: string, baseline?: WorkspaceGitBaseline): Promise<WorkspaceChangeInspection>;
  inspectWorkspaceDeleteRisk(checkoutPath: string, workspacePath: string, branch: string, baseBranch: string, baseline?: WorkspaceGitBaseline): Promise<WorkspaceDeleteRisk>;
  deleteWorktree(checkoutPath: string, workspacePath: string, branch: string, force: boolean): Promise<void>;
  inspectWorktreeRemoval?(checkoutPath: string, workspacePath: string, branch: string): Promise<"intact" | "directory" | "missing">;
  resumeWorktreeDeletion?(checkoutPath: string, workspacePath: string, branch: string): Promise<void>;
}

export interface WorkspaceDirectoryRuntime {
  list(path?: string): Promise<DirectoryListing>;
}

export interface DeviceTunnelRuntime {
  statuses?(): SshTunnelRuntime[];
  onChanged?(listener: () => void): void;
  sync(connections: DeviceConnection[], managed?: ReadonlyMap<string, SshTunnelConfig>): void;
  reconnectAll(): void;
  setReconnectEnabled(enabled: boolean): void;
  stop(): void;
}

type GitRuntimeFactory = (device: Device, connection: DeviceConnection) => WorkspaceGitRuntime;
type DirectoryRuntimeFactory = (device: Device, connection: DeviceConnection) => WorkspaceDirectoryRuntime;
type CommandRunnerFactory = (connection: DeviceConnection) => CommandRunner;

export class WorkspaceService extends EventEmitter {
  readonly workThreadCreation = new WorkThreadCreationCoordinator(this, (state) => this.emit("work-thread-creation-changed", state));
  private readonly finishingThreadIds = new Set<string>();
  private readonly deletingWorkspaceIds = new Set<string>();
  private readonly changingThreadIds = new Set<string>();
  private readonly threadStarts = new Map<string, number>();
  private readonly pendingFileNavigations = new Map<string, symbol>();
  private readonly pendingSessionCreations = new Map<string, Promise<CreateSessionResult>>();
  private readonly pendingCodexResumes = new Map<string, Promise<CreateSessionResult>>();
  private deviceWrites: Promise<unknown> = Promise.resolve();
  private readonly pendingMergeRequests = new Map<string, Promise<WorkspaceMergeRequestResult>>();
  private readonly mergeRequestOperations = new Map<string, WorkspaceMergeRequestOperation>();
  private readonly startingSessionIds = new Set<string>();
  private readonly exitsDuringSessionStart = new Map<string, TerminalExitEvent>();
  private readonly closingSessionIds = new Set<string>();
  private windowOpen = true;
  private readonly recordingSetups = new Map<string, symbol>();
  private readonly runningCodex = new Map<string, RunningCodexSession>();
  private readonly terminalPrograms = new Map<string, TerminalProcessInspection>();
  private readonly codexDocuments?: CodexDocumentMcp;
  private readonly documentTunnels = new Map<string, SshTunnelConfig>();
  private readonly pendingActivityInspections = new Map<InspectTerminalActivityInput["scope"], { key: string; result: Promise<TerminalProcessInspection[]> }>();

  constructor(
    private readonly store: JsonStore,
    private readonly terminals = new TerminalRuntime(),
    private readonly gitRuntimeFactory: GitRuntimeFactory = (device, connection) => new GitRuntime(device, connection),
    private readonly directoryRuntimeFactory: DirectoryRuntimeFactory = (device, connection) => new DirectoryRuntime(device, connection),
    private readonly tunnels: DeviceTunnelRuntime = new SshTunnelSupervisor(),
    private readonly commandRunnerFactory: CommandRunnerFactory = (connection) => new DeviceCommandRunner(connection),
    private readonly recordingInstaller?: CodexRecordingInstaller,
    private readonly gitHosting?: GitHostingService,
    private readonly sshCredentials?: SshCredentialStore,
    enableCodexDocuments = false
  ) {
    super();
    if (enableCodexDocuments) this.codexDocuments = new CodexDocumentMcp({
      read: (threadId) => {
        const thread = this.workThread(this.store.snapshot(), threadId);
        return { name: thread.name, content: thread.document ?? "", revision: thread.documentRevision ?? 0 };
      },
      edit: (threadId, baseRevision, edit, authorized) => this.editDocument(threadId, baseRevision, edit, authorized),
      listWorkThreads: (afterId) => this.listOpenWorkThreads(afterId),
      createPlannedThreads: (scope, input, authorized) => this.createPlannedWorkThreads(scope, input, authorized)
    });
    tunnels.onChanged?.(() => this.emit("tunnels-changed"));
    terminals.on("output", (event) => this.emit("terminal-output", event));
    terminals.on("activity", (event: TerminalActivityEvent) => void this.markSessionActivity(event));
    terminals.on("exit", (event: TerminalExitEvent) => this.handleTerminalExit(event));
    terminals.on("codex-recording", (event: CodexRecordingEvent) => {
      void this.recordCodexSession(event).catch((error) => console.error("Unable to save Codex session record", error));
    });
  }

  async initialize(): Promise<void> {
    await this.store.load();
    await this.store.update((draft) => {
      for (const thread of draft.workThreads) {
        const progress = thread.provisioning;
        if (!progress || progress.error) continue;
        const workspace = draft.workspaces.find(w => w.id === progress.currentId);
        if (workspace?.status === "ready" && draft.sessions.some(s => s.workspaceId === workspace.id)) {
          thread.environment!.workspaces.shift();
          progress.completed++;
          delete progress.currentId;
        } else if (workspace?.status === "creating") {
          workspace.status = "error";
          workspace.error = "Creation interrupted. Check the worktree directory and branch before retrying.";
        }
        if (!thread.environment?.workspaces.length) delete thread.provisioning;
        else progress.error = "Setup interrupted. Review remaining workspaces before retrying.";
      }
      const local = draft.devices.find((device) => device.type === "local");
      if (!local) {
        const deviceId = "dev_local";
        draft.devices.push({ id: deviceId, name: hostname(), type: "local", status: "online", createdAt: now(), codexRecordingEnabled: true });
        draft.connections.push({ deviceId, transport: "local", config: {} });
      } else {
        local.status = "online";
      }
      for (const session of draft.sessions) {
        session.kind ??= "shell";
        session.order ??= draft.sessions.filter((item) => item.workspaceId === session.workspaceId).indexOf(session);
        if (session.status === "running") session.activityStatus ??= "idle";
        if (session.status === "running" && !this.terminals.has(session.id)) {
          session.pid = undefined;
          session.exitReason = "runtime-stopped";
        }
      }
    });
    await this.codexDocuments?.start().catch((error) => console.error("Could not start the WorkThread document service", error));
    this.syncTunnels();
    const local = this.snapshot().devices.find((device) => device.type === "local");
    if (local?.codexRecordingEnabled && !local.codexRecordingSetup && this.recordingInstaller) await this.setupCodexRecording(local.id);
    await this.restoreInterruptedSessions();
  }

  snapshot(): AppSnapshot {
    const snapshot = this.store.snapshot();
    const runningCodexSessions = [...this.runningCodex.values()].filter((item) =>
      this.terminals.has(item.terminalId) && snapshot.sessions.some((session) => session.id === item.terminalId && session.status === "running"))
      .map((item) => ({ ...item }));
    const terminalPrograms = [...this.terminalPrograms.values()].filter((item) =>
      this.terminals.has(item.sessionId) && snapshot.sessions.some((session) => session.id === item.sessionId && session.status === "running"))
      .map((item) => ({ ...item, programs: [...item.programs] }));
    return { ...snapshot, runningCodexSessions, terminalPrograms };
  }

  tunnelStatuses(): SshTunnelRuntime[] { return this.tunnels.statuses?.() ?? []; }

  private syncTunnels(): void {
    const { connections } = this.store.snapshot();
    const port = this.codexDocuments?.port;
    if (port) {
      const remoteIds = new Set(connections.filter((connection) => connection.transport === "ssh").map((connection) => connection.deviceId));
      for (const deviceId of this.documentTunnels.keys()) {
        if (!remoteIds.has(deviceId)) this.documentTunnels.delete(deviceId);
      }
      const occupied = new Set(connections.flatMap(({ config }) => (config.tunnels ?? [])
        .filter((tunnel) => tunnel.direction === "remote-to-local").map((tunnel) => tunnel.sourcePort)));
      for (const tunnel of this.documentTunnels.values()) occupied.add(tunnel.sourcePort);
      let nextPort = 47_000;
      for (const deviceId of remoteIds) {
        if (this.documentTunnels.has(deviceId)) continue;
        while (occupied.has(nextPort) && nextPort <= 65_535) nextPort++;
        if (nextPort > 65_535) break;
        this.documentTunnels.set(deviceId, { direction: "remote-to-local", sourcePort: nextPort, destinationHost: "127.0.0.1", destinationPort: port });
        occupied.add(nextPort);
      }
    }
    this.tunnels.sync(connections, this.documentTunnels);
  }

  private assertTunnelBindings(snapshot: AppSnapshot, connection: DeviceConnection): void {
    const connections = snapshot.connections.map((other) => {
      const managed = this.documentTunnels.get(other.deviceId);
      return managed ? { ...other, config: { ...other.config, tunnels: [...(other.config.tunnels ?? []), managed] } } : other;
    });
    const own = this.documentTunnels.get(connection.deviceId);
    if (own && connection.config.tunnels?.some((tunnel) => tunnel.direction === "remote-to-local" && tunnel.sourcePort === own.sourcePort)) {
      throw new Error(`Remote port ${own.sourcePort} is reserved for the Codex Document tunnel`);
    }
    const conflict = tunnelConflicts(connection, connections)[0];
    if (!conflict) return;
    const tunnel = connection.config.tunnels![conflict.index]!;
    const owner = snapshot.devices.find((device) => device.id === conflict.deviceId)?.name ?? conflict.deviceId;
    throw new Error(`${tunnel.direction === "local-to-remote" ? "Local" : "Remote"} port ${tunnel.sourcePort} already has a tunnel on ${owner}`);
  }

  private writeDevice<T>(operation: () => Promise<T>): Promise<T> {
    const write = this.deviceWrites.then(operation);
    this.deviceWrites = write.then(() => {}, () => {});
    return write;
  }

  addDevice(input: AddRemoteDeviceInput): Promise<string> { return this.writeDevice(() => this.addRemoteDevice(input)); }

  private async addRemoteDevice(input: AddRemoteDeviceInput): Promise<string> {
    const deviceId = id("dev");
    const config = await this.deviceAuthentication(input);
    try {
      await this.store.update((draft) => {
        draft.devices.push({ id: deviceId, name: input.name, type: "remote", status: "unknown", createdAt: now(), codexRecordingEnabled: input.codexRecordingEnabled ?? true });
        draft.connections.push({
          deviceId,
          transport: "ssh",
          config: {
            ...config,
            ...(input.tunnels?.length ? { tunnels: input.tunnels } : {})
          }
        });
        this.assertTunnelBindings(draft, draft.connections[draft.connections.length - 1]!);
      });
    } catch (error) { await this.sshCredentials?.remove(config.credentialId); throw error; }
    this.syncTunnels();
    if (input.codexRecordingEnabled !== false) await this.setupCodexRecording(deviceId);
    await this.pingDevices();
    return deviceId;
  }

  updateDevice(input: UpdateRemoteDeviceInput): Promise<void> { return this.writeDevice(() => this.updateRemoteDevice(input)); }

  private async updateRemoteDevice(input: UpdateRemoteDeviceInput): Promise<void> {
    const snapshot = this.snapshot();
    const device = this.device(snapshot, input.id);
    if (device.type === "local") throw new Error("The local device is managed by SuperThread");
    const currentConnection = this.connection(snapshot, input.id);
    const config = await this.deviceAuthentication(input, currentConnection.config);
    const tunnelConfig = input.tunnels ?? currentConnection.config.tunnels;
    try {
      await this.store.update((draft) => {
        const item = draft.devices.find((candidate) => candidate.id === input.id);
        const connection = draft.connections.find((candidate) => candidate.deviceId === input.id);
        const destinationChanged = connection && (connection.config.host !== input.host || connection.config.user !== input.user || connection.config.port !== input.port || connection.config.auth !== config.auth || connection.config.identityFile !== config.identityFile || connection.config.credentialId !== config.credentialId);
        if (item) Object.assign(item, { name: input.name, ...(input.codexRecordingEnabled !== undefined ? { codexRecordingEnabled: input.codexRecordingEnabled } : {}), ...(destinationChanged ? { status: "unknown" } : {}) });
        if (item && destinationChanged) delete item.codexRecordingSetup;
        if (connection) Object.assign(connection, {
          transport: "ssh",
          config: {
            ...config,
            ...(tunnelConfig !== undefined ? { tunnels: tunnelConfig } : {})
          }
        });
        if (connection) this.assertTunnelBindings(draft, connection);
      });
    } catch (error) {
      if (config.credentialId !== currentConnection.config.credentialId) await this.sshCredentials?.remove(config.credentialId);
      throw error;
    }
    if (config.credentialId !== currentConnection.config.credentialId) await this.sshCredentials?.remove(currentConnection.config.credentialId);
    this.syncTunnels();
    if (this.device(this.snapshot(), input.id).codexRecordingEnabled) await this.setupCodexRecording(input.id);
    this.changed();
  }

  async setDeviceCodexRecording(input: SetDeviceCodexRecordingInput): Promise<void> {
    this.recordingSetups.delete(input.deviceId);
    await this.store.update((draft) => {
      this.device(draft, input.deviceId).codexRecordingEnabled = input.enabled;
    });
    this.changed();
    if (input.enabled) await this.setupCodexRecording(input.deviceId);
  }

  private async deviceAuthentication(input: AddRemoteDeviceInput, current?: DeviceConnection["config"]): Promise<DeviceConnection["config"]> {
    if (this.sshCredentials) return this.sshCredentials.prepare(input, current);
    if (input.auth && input.auth !== "ssh-config") throw new Error("SSH credential storage is unavailable.");
    return { host: input.host, user: input.user, port: input.port, ...(input.auth ? { auth: input.auth } : {}) };
  }

  private async setupCodexRecording(deviceId: string): Promise<void> {
    if (!this.recordingInstaller) return;
    const snapshot = this.snapshot();
    const device = this.device(snapshot, deviceId);
    if (!device.codexRecordingEnabled) return;
    const connection = this.connection(snapshot, deviceId);
    const operation = Symbol();
    this.recordingSetups.set(deviceId, operation);
    let setup: NonNullable<Device["codexRecordingSetup"]>;
    try {
      const message = await this.recordingInstaller.install(connection);
      setup = { status: "installed", message };
    } catch (error) {
      setup = { status: "error", message: this.message(error) };
    }
    await this.store.update((draft) => {
      const current = draft.devices.find((item) => item.id === deviceId);
      if (current?.codexRecordingEnabled && this.recordingSetups.get(deviceId) === operation &&
        JSON.stringify(draft.connections.find((item) => item.deviceId === deviceId)) === JSON.stringify(connection)) {
        current.codexRecordingSetup = setup;
      }
    });
    if (this.recordingSetups.get(deviceId) === operation) this.recordingSetups.delete(deviceId);
    this.changed();
  }

  async recordCodexSession(event: CodexRecordingEvent): Promise<void> {
    const observedTitle = event.title?.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    const isSessionTitle = event.event === "SessionTitle";
    if (event.runId) {
      const key = JSON.stringify([event.terminalId, event.runId]);
      if (event.event === "LaunchEnd") {
        if (this.runningCodex.delete(key)) this.changed();
        return;
      }
      const snapshot = this.store.snapshot();
      const terminal = snapshot.sessions.find((item) => item.id === event.terminalId);
      const workspace = snapshot.workspaces.find((item) => item.id === terminal?.workspaceId);
      if (terminal && workspace && this.terminals.has(terminal.id) && snapshot.devices.some((item) => item.id === workspace.deviceId && item.codexRecordingEnabled)) {
        const previous = this.runningCodex.get(key);
        // A delayed prompt response from the old conversation cannot undo a fork/switch.
        if (event.event === "SessionStart" || !previous || previous.codexSessionId === event.id) {
          const saved = snapshot.workThreads.find((item) => item.id === workspace.workThreadId)?.codexSessions?.find((item) =>
            item.codexSessionId === event.id && item.deviceId === workspace.deviceId && item.projectId === workspace.projectId);
          const current = previous?.codexSessionId === event.id ? previous : undefined;
          const title = current?.title || saved?.title || (isSessionTitle ? undefined : observedTitle);
          const sessionTitle = isSessionTitle ? observedTitle ?? "" : current?.sessionTitle ?? saved?.sessionTitle;
          this.runningCodex.set(key, { runId: event.runId, terminalId: terminal.id, codexSessionId: event.id, cwd: event.cwd, title, sessionTitle, lastSeenAt: now() });
          this.changed();
        }
      }
    }
    if (event.event === "LaunchEnd") return;
    let recorded = false;
    await this.store.update((draft) => {
      const terminal = draft.sessions.find((item) => item.id === event.terminalId);
      const workspace = draft.workspaces.find((item) => item.id === terminal?.workspaceId);
      const thread = draft.workThreads.find((item) => item.id === workspace?.workThreadId);
      const device = draft.devices.find((item) => item.id === workspace?.deviceId);
      const project = draft.projects.find((item) => item.id === workspace?.projectId);
      if (!terminal || !workspace || !thread || !project || !device?.codexRecordingEnabled) return;
      const records = thread.codexSessions ??= [];
      const existing = records.find((item) => item.deviceId === device.id && item.codexSessionId === event.id && item.projectId === project.id);
      const timestamp = now();
      // Only the first submitted prompt supplies a display label; no transcript is imported.
      const title = isSessionTitle ? undefined : observedTitle;
      if (existing) {
        existing.lastSeenAt = timestamp;
        if (isSessionTitle) existing.sessionTitle = observedTitle ?? "";
        if (!existing.title && title) Object.assign(existing, { title, titleSource: "prompt" });
      } else {
        records.push({ codexSessionId: event.id, projectId: project.id, projectName: project.name, projectCode: project.code,
          deviceId: device.id, deviceName: device.name, workspaceId: workspace.id, workspaceName: workspace.name,
          terminalId: terminal.id, cwd: event.cwd, ...(title ? { title, titleSource: "prompt" as const } : {}),
          ...(isSessionTitle ? { sessionTitle: observedTitle ?? "" } : {}),
          firstSeenAt: timestamp, lastSeenAt: timestamp });
      }
      recorded = true;
    });
    if (recorded) this.changed();
  }

  deleteDevice(deviceId: string): Promise<void> { return this.writeDevice(() => this.deleteRemoteDevice(deviceId)); }

  private async deleteRemoteDevice(deviceId: string): Promise<void> {
    const snapshot = this.snapshot();
    const device = this.device(snapshot, deviceId);
    if (device.type === "local") throw new Error("The local device cannot be deleted");
    if (snapshot.checkouts.some((checkout) => checkout.deviceId === deviceId) || snapshot.workspaces.some((workspace) => workspace.deviceId === deviceId)) {
      throw new Error("Remove this device’s project checkouts and workspaces before deleting it");
    }
    await this.store.update((draft) => {
      draft.connections = draft.connections.filter((connection) => connection.deviceId !== deviceId);
      draft.devices = draft.devices.filter((item) => item.id !== deviceId);
    });
    this.syncTunnels();
    await this.sshCredentials?.remove(snapshot.connections.find((connection) => connection.deviceId === deviceId)?.config.credentialId);
    this.changed();
  }

  async pingDevices(): Promise<AppSnapshot> {
    const snapshot = this.snapshot();
    const statuses = await Promise.all(snapshot.devices.map(async (device) => {
      if (device.type === "local") return [device.id, "online"] as const;
      const connection = this.connection(snapshot, device.id);
      try {
        await new DeviceCommandRunner(connection).run("true", [], { timeoutMs: 8_000 });
        return [device.id, "online"] as const;
      } catch { return [device.id, "offline"] as const; }
    }));
    const statusMap = new Map(statuses);
    const result = await this.store.update((draft) => {
      for (const device of draft.devices) device.status = statusMap.get(device.id) ?? "unknown";
    });
    this.changed();
    return result;
  }

  async browseDirectory(input: BrowseDirectoryInput): Promise<DirectoryListing> {
    const snapshot = this.snapshot();
    const device = this.device(snapshot, input.deviceId);
    try {
      return await this.directory(snapshot, device).list(input.path);
    } catch (error) {
      throw new Error(`Unable to list directories on ${device.name}: ${this.message(error)}`);
    }
  }

  async saveTerminalPreset(input: SaveTerminalPresetInput): Promise<void> {
    const name = input.name.trim();
    const directory = await this.browseDirectory({ deviceId: input.deviceId, path: input.path });
    await this.store.update((draft) => {
      const device = this.device(draft, input.deviceId);
      const presets = device.terminalPresets ?? [];
      const existing = input.id ? presets.find((preset) => preset.id === input.id) : undefined;
      if (input.id && !existing) throw new Error("Custom terminal entry no longer exists on this device");
      if (presets.some((preset) => preset.id !== input.id && canonicalName(preset.name) === canonicalName(name))) {
        throw new Error(`A custom terminal named ${name} already exists on ${device.name}`);
      }
      if (existing) Object.assign(existing, { name, path: directory.path });
      else presets.push({ id: id("terminal"), name, path: directory.path });
      device.terminalPresets = presets;
    });
    this.changed();
  }

  async deleteTerminalPreset(input: DeleteTerminalPresetInput): Promise<void> {
    await this.store.update((draft) => {
      const device = this.device(draft, input.deviceId);
      device.terminalPresets = device.terminalPresets?.filter((preset) => preset.id !== input.id);
    });
    this.changed();
  }

  async addProject(input: AddProjectInput): Promise<{ projectId: string; checkoutId: string }> {
    input = addProjectSchema.parse(input);
    const snapshot = this.snapshot();
    this.assertProjectCodeAvailable(snapshot, input.projectCode);
    const requestedName = input.projectName?.trim();
    if (input.mode === "import") {
      const device = this.device(snapshot, input.deviceId);
      const info = await this.git(snapshot, device).inspect(input.path);
      return this.recordProjectAndCheckout(info, device.id, input.projectCode, requestedName);
    }
    const device = this.device(snapshot, input.deviceId);
    const unsafe = unsafeProjectName(requestedName || repositoryNameFromUrl(input.repositoryUrl));
    if (unsafe) throw new Error(unsafe);
    const info = await this.git(snapshot, device).clone(input.repositoryUrl, input.parentDirectory);
    return this.recordProjectAndCheckout(info, device.id, input.projectCode, requestedName);
  }

  async updateProject(input: UpdateProjectInput): Promise<void> {
    input = updateProjectSchema.parse(input);
    const { name, code } = input;
    await this.store.update((draft) => {
      const item = this.project(draft, input.id);
      this.assertProjectCodeAvailable(draft, code, item.id);
      Object.assign(item, { name, code, updatedAt: now() });
    });
    this.changed();
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.store.update((draft) => {
      this.project(draft, projectId);
      if (draft.workspaces.some((workspace) => workspace.projectId === projectId)) {
        throw new Error("Remove this project’s workspaces before deleting it");
      }
      const checkoutIds = new Set(draft.checkouts.filter(c => c.projectId === projectId).map(c => c.id));
      for (const thread of draft.workThreads) {
        if (thread.environment?.workspaces.some(entry => entry.configuration.projectId === projectId)) {
          throw new Error(`Remove the planned workspace in “${thread.name}” before deleting this project.`);
        }
        if (thread.environment) thread.environment.checkoutIds = thread.environment.checkoutIds.filter(id => !checkoutIds.has(id));
      }
      draft.checkouts = draft.checkouts.filter((checkout) => checkout.projectId !== projectId);
      draft.projects = draft.projects.filter((project) => project.id !== projectId);
      for (const thread of draft.workThreads) {
        if (thread.projectIds) thread.projectIds = thread.projectIds.filter((id) => id !== projectId);
      }
    });
    this.changed();
  }

  async setupProject(input: SetupProjectInput): Promise<void> {
    const snapshot = this.snapshot();
    const project = this.project(snapshot, input.projectId);
    const device = this.device(snapshot, input.deviceId);
    if (snapshot.checkouts.some((item) => item.projectId === project.id && item.deviceId === device.id)) {
      throw new Error(`${project.name} is already set up on ${device.name}`);
    }
    const runtime = this.git(snapshot, device);
    if (input.mode === "clone" && !project.repositoryUrl) throw new Error("This project has no Git remote. Import an existing directory instead.");
    const info = input.mode === "import"
      ? await runtime.inspect(input.path)
      : await runtime.clone(project.repositoryUrl!, input.parentDirectory);
    await this.store.update((draft) => {
      this.project(draft, project.id);
      this.device(draft, device.id);
      if (draft.checkouts.some((item) => item.projectId === project.id && item.deviceId === device.id)) {
        throw new Error(`${project.name} is already set up on ${device.name}`);
      }
      this.assertProjectPathAvailable(draft, device.id, info.root);
      draft.checkouts.push({ id: id("checkout"), projectId: project.id, deviceId: device.id, path: info.root, isGit: info.defaultBranch !== undefined, defaultBranch: info.defaultBranch, createdAt: now() });
    });
    this.changed();
  }

  async saveSettings(input: AppSettings): Promise<void> {
    const settings = appSettingsSchema.parse(input);
    await this.store.update((draft) => { draft.settings = settings; });
    this.changed();
  }

  private validateEnvironment(draft: AppSnapshot, threadId: string, environment: ThreadEnvironment): ThreadEnvironment {
    const ids = new Set(environment.checkoutIds);
    for (const checkoutId of ids) {
      if (!draft.checkouts.some(c => c.id === checkoutId)) throw new Error("A selected checkout no longer exists.");
    }
    const duplicate = batchWorkspaceError(environment);
    if (duplicate) throw new Error(duplicate);
    for (const { configuration } of environment.workspaces) {
      const issue = workspaceConfigurationError(draft, configuration, { workThreadId: threadId });
      if (issue) throw new Error(issue);
      ids.add(draft.checkouts.find(c => c.projectId === configuration.projectId && c.deviceId === configuration.deviceId)!.id);
    }
    return { checkoutIds: [...ids], workspaces: environment.workspaces };
  }

  async configureThread(raw: ConfigureThread): Promise<void> {
    const input = configureThreadSchema.parse(raw);
    await this.store.update(draft => {
      this.assertThreadNotFinishing(input.id);
      const thread = this.workThread(draft, input.id);
      const progress = thread.provisioning;
      if (thread.status === "finished" || (progress && !progress.error)) throw new Error("Configuration is locked.");
      if (input.general) {
        this.assertThreadNotCreating(thread.id);
        const { name, plan } = input.general;
        if (draft.workThreads.some(t => t.id !== thread.id && canonicalName(t.name) === canonicalName(name))) {
          throw new Error("A work thread with this name already exists.");
        }
        if (plan !== undefined) this.applyStartPlan(draft, thread, plan);
        thread.name = name;
      }
      if (input.action === "discard") {
        if (!progress?.error) throw new Error("No paused setup to discard.");
        thread.environment!.workspaces = [];
        delete thread.provisioning;
      } else {
        if (progress?.currentId && draft.workspaces.some(w => w.id === progress.currentId)) {
          throw new Error("Remove the incomplete workspace before retrying.");
        }
        const environment = input.environment ?? thread.environment;
        if (!environment) throw new Error("Missing configuration.");
        if (input.action === "retry") {
          if (thread.status !== "active" || !progress?.error || !environment.workspaces.length) throw new Error("No remaining setup to retry.");
          thread.provisioning = { completed: progress.completed };
        } else if (progress || (thread.status !== "planned" && environment.workspaces.length)) {
          throw new Error("Only Planned work threads can schedule workspaces.");
        }
        thread.environment = this.validateEnvironment(draft, input.id, environment);
      }
      thread.updatedAt = now();
    });
    this.changed();
    if (input.action === "retry") this.launchProvisioning(input.id);
  }

  private readonly provisioningRuns = new Set<string>();

  private launchProvisioning(threadId: string): void {
    if (this.provisioningRuns.has(threadId)) return;
    this.provisioningRuns.add(threadId);
    void this.provision(threadId).catch(error => {
      console.error("Failed to persist workspace setup progress", error);
    }).finally(() => this.provisioningRuns.delete(threadId));
  }

  private async provision(threadId: string): Promise<void> {
    try {
      while (true) {
        // Reserve the identity before touching Git so recovery can match partial work.
        const workspaceId = id("ws");
        const snapshot = await this.store.update(draft => {
          const thread = this.workThread(draft, threadId);
          this.validateEnvironment(draft, threadId, thread.environment!);
          thread.provisioning!.currentId = workspaceId;
        });
        const entry = this.workThread(snapshot, threadId).environment!.workspaces[0]!;
        const { configuration } = entry;
        const connection = this.connection(snapshot, configuration.deviceId);
        if (configuration.kind === "main" && connection.transport !== "local") {
          // Spawning the SSH client alone cannot establish that the directory is reachable.
          const checkout = snapshot.checkouts.find(c => c.projectId === configuration.projectId && c.deviceId === configuration.deviceId)!;
          await this.commandRunnerFactory(connection).run("pwd", [], { cwd: checkout.path, timeoutMs: 15_000 });
        }
        await this.createWorkspace({ ...configuration, workThreadId: threadId }, workspaceId);
        const saved = await this.store.update(draft => {
          const thread = this.workThread(draft, threadId);
          thread.environment!.workspaces.shift();
          thread.provisioning!.completed++;
          delete thread.provisioning!.currentId;
          if (!thread.environment!.workspaces.length) delete thread.provisioning;
        });
        this.changed();
        if (!this.workThread(saved, threadId).provisioning) return;
      }
    } catch (error) {
      await this.store.update(draft => {
        const thread = this.workThread(draft, threadId);
        if (thread.provisioning) thread.provisioning.error = this.message(error) || "Workspace setup failed.";
      });
      this.changed();
    }
  }

  async createWorkThread(input: CreateWorkThreadInput, threadId = id("thread")): Promise<string> {
    input = createWorkThreadSchema.parse(input);
    const targetId = input.insertBefore?.id;
    if (targetId) {
      if (this.changingThreadIds.has(targetId)) throw new Error("Wait for the work thread state change to finish.");
      this.changingThreadIds.add(targetId);
    }
    try {
      const timestamp = now();
      await this.store.update((draft) => { this.appendWorkThread(draft, input, threadId, timestamp); });
    } finally {
      if (targetId) this.changingThreadIds.delete(targetId);
    }
    this.changed();
    return threadId;
  }

  listOpenWorkThreads(afterId = ""): WorkThread[] {
    return this.store.snapshot().workThreads
      .filter((thread) => thread.status !== "finished" && thread.id > afterId)
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }

  async createPlannedWorkThreads(scope: CodexWorkThreadScope, raw: unknown, authorized: () => boolean): Promise<CreatedPlannedWorkThread[]> {
    const { threads } = createPlannedWorkThreadsSchema.parse(raw);
    const created: CreatedPlannedWorkThread[] = [];
    await this.store.update((draft) => {
      if (!authorized()) throw new Error("WorkThread access expired.");
      const ids = new Map<string, string>();
      let checkoutIds: string[];
      if ("workThreadId" in scope) {
        const source = this.workThread(draft, scope.workThreadId);
        ids.set("current", source.id);
        checkoutIds = threadCheckouts(draft, source);
      } else {
        const workspace = this.workspace(draft, scope.workspaceId);
        if (workspace.workThreadId) throw new Error("This Workspace context changed. Open a new Terminal.");
        checkoutIds = [workspace.checkoutId];
      }
      const environment = checkoutIds.length ? { checkoutIds, workspaces: [] } : undefined;
      const timestamp = now();

      // Unordered threads currently follow all explicit positions. Keep that order
      // when appending a batch with a shared creation timestamp.
      let lastOrder = draft.workThreads.reduce((last, thread) => Math.max(last, thread.sidebarOrder ?? -1), -1);
      const unorderedThreads = draft.workThreads.filter((thread) => thread.sidebarOrder === undefined)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      for (const thread of unorderedThreads) thread.sidebarOrder = ++lastOrder;

      for (const entry of threads) {
        const threadId = `thread_${randomUUID()}`;
        try {
          const predecessorId = entry.predecessor ? ids.get(entry.predecessor) : null;
          if (predecessorId === undefined) throw new Error("This Workspace has no current Work Thread. Omit the predecessor or reference an earlier batch key.");
          const plan = predecessorId ? { predecessorId, mode: entry.activation ?? "manual" } : null;
          const input = { name: entry.name, content: entry.content, plan, environment };
          const thread = this.appendWorkThread(draft, input, threadId, timestamp, ++lastOrder);
          thread.todos = entry.todos.map((todo) => newTodo(todo, timestamp));
          created.push({ key: entry.key, id: threadId, name: thread.name, status: "planned",
            predecessorId, activation: plan?.mode ?? null, todoCount: thread.todos.length });
          ids.set(entry.key, threadId);
        } catch (error) {
          throw new Error(`Work thread "${entry.key}": ${this.message(error)}`);
        }
      }
    });
    this.changed();
    return created;
  }

  private appendWorkThread(draft: AppSnapshot, input: CreateWorkThreadInput, threadId: string, timestamp: string, sidebarOrder?: number): WorkThread {
    const name = input.name.trim();
    if (draft.workThreads.some((item) => canonicalName(item.name) === canonicalName(name))) {
      throw new Error(`A work thread named ${name} already exists`);
    }
    if (input.plan) this.checkPlan(draft, threadId, input.plan);
    let plan = input.plan;
    if (input.insertBefore) {
      const target = this.workThread(draft, input.insertBefore.id);
      this.assertThreadNotFinishing(target.id);
      this.assertThreadNotCreating(target.id);
      this.assertThreadNotStarting(target.id);
      if (target.status !== input.insertBefore.expectedStatus) {
        throw new Error("The target thread changed. Reopen the plan.");
      }
      if (target.plan) this.assertThreadNotFinishing(target.plan.predecessorId);
      plan = target.plan ?? null;
      if (target.status === "active") {
        for (const w of draft.workspaces.filter(w => w.workThreadId === target.id)) {
          if (w.status === "creating" || this.deletingWorkspaceIds.has(w.id)) throw new Error("Wait for workspace changes.");
          this.assertWorkspaceNotPublishing(w);
        }
        settleWorkThreadTime(target, timestamp);
        target.status = "pending";
        target.lastPending = { startedAt: timestamp, note: "" };
      }
      target.plan = { predecessorId: threadId, mode: input.insertBefore.mode };
      target.updatedAt = timestamp;
    }
    const thread: WorkThread = {
      id: threadId,
      name,
      status: input.plan === undefined ? "active" : "planned",
      elapsedMs: 0,
      ...(plan === undefined ? { activeSince: timestamp } : plan ? { plan } : {}),
      ...(input.environment ? { environment: this.validateEnvironment(draft, threadId, input.environment) } : {}),
      pinned: false,
      sidebarOrder: sidebarOrder ?? (draft.workThreads.some((thread) => thread.sidebarOrder !== undefined)
        ? Math.max(...draft.workThreads.map((thread) => thread.sidebarOrder ?? -1)) + 1
        : undefined),
      document: input.content ?? "",
      documentUpdatedAt: input.content ? timestamp : undefined,
      todos: [],
      createdAt: timestamp,
      updatedAt: timestamp
    };
    draft.workThreads.push(thread);
    return thread;
  }

  async renameWorkThread(input: RenameWorkThreadInput): Promise<void> {
    const name = input.name.trim();
    if (!name) throw new Error("Work thread name is required");
    if (name.length > 80) throw new Error("Work thread name must be 80 characters or fewer");
    const snapshot = this.snapshot();
    const thread = this.workThread(snapshot, input.id);
    if (thread.name === name) return;
    await this.store.update((draft) => {
      const item = this.workThread(draft, input.id);
      if (draft.workThreads.some((other) => other.id !== item.id && canonicalName(other.name) === canonicalName(name))) {
        throw new Error(`A work thread named ${name} already exists`);
      }
      item.name = name;
      item.updatedAt = now();
    });
    this.changed();
  }

  saveWorkThreadDocument(input: SaveWorkThreadDocumentInput): Promise<SaveWorkThreadDocumentResult> {
    return this.editDocument(input.id, input.baseRevision, { kind: "overwrite", content: input.content });
  }

  private async editDocument(id: string, baseRevision: number, edit: DocumentEdit, authorized?: () => boolean): Promise<SaveWorkThreadDocumentResult> {
    let status: SaveWorkThreadDocumentResult["status"] = "saved";
    let changed = false;
    const snapshot = await this.store.update((draft) => {
      if (authorized && !authorized()) throw new Error("Document access expired.");
      const thread = this.workThread(draft, id);
      const current = thread.document ?? "";
      const revision = thread.documentRevision ?? 0;
      if (baseRevision !== revision) { status = "conflict"; return; }
      let content: string;
      if (edit.kind === "overwrite") content = edit.content;
      else if (edit.kind === "append") {
        const separator = !current || current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
        content = current + separator + edit.markdown;
      } else {
        const start = current.indexOf(edit.original);
        if (start === -1 || current.indexOf(edit.original, start + 1) !== -1) throw new Error("The original text must match exactly once.");
        content = current.slice(0, start) + edit.markdown + current.slice(start + edit.original.length);
      }
      if (content.length > MAX_WORK_THREAD_DOCUMENT_LENGTH) throw new Error("Document is too large.");
      if (current === content) return;
      thread.document = content;
      thread.documentRevision = revision + 1;
      thread.documentUpdatedAt = now();
      thread.updatedAt = thread.documentUpdatedAt;
      changed = true;
    });
    if (changed) this.changed();
    const thread = this.workThread(snapshot, id);
    return { status, content: thread.document ?? "", revision: thread.documentRevision ?? 0 };
  }

  async createTodo(input: CreateTodoInput): Promise<void> {
    const parsed = createTodoSchema.parse(input);
    await this.store.update((draft) => {
      const thread = parsed.workThreadId === undefined ? undefined : this.workThread(draft, parsed.workThreadId);
      const timestamp = now();
      const todo = newTodo(parsed, timestamp);
      if (thread) {
        if (thread.status === "finished") throw new Error("Reopen this finished work thread before adding a TODO.");
        (thread.todos ??= []).push(todo);
        thread.updatedAt = timestamp;
      } else draft.standaloneTodos.push(todo);
    });
    this.changed();
  }

  async updateTodo(input: UpdateTodoInput): Promise<void> {
    const parsed = updateTodoSchema.parse(input);
    await this.store.update((draft) => {
      const thread = parsed.workThreadId === undefined ? undefined : this.workThread(draft, parsed.workThreadId);
      const todo = (thread ? thread.todos : draft.standaloneTodos)?.find((item) => item.id === parsed.id);
      if (!todo) throw new Error("TODO not found");
      if (parsed.title !== undefined) todo.title = parsed.title;
      if (parsed.date === null) delete todo.date;
      else if (parsed.date !== undefined) todo.date = parsed.date;
      const timestamp = now();
      if (parsed.completed === true) todo.completedAt ??= timestamp;
      if (parsed.completed === false) delete todo.completedAt;
      todo.updatedAt = timestamp;
      if (thread) thread.updatedAt = timestamp;
    });
    this.changed();
  }

  async deleteTodo(input: TodoTarget): Promise<void> {
    const parsed = todoTargetSchema.parse(input);
    await this.store.update((draft) => {
      const thread = parsed.workThreadId === undefined ? undefined : this.workThread(draft, parsed.workThreadId);
      const todos = thread ? thread.todos : draft.standaloneTodos;
      if (!todos?.some((item) => item.id === parsed.id)) throw new Error("TODO not found");
      if (thread) {
        thread.todos = todos.filter((item) => item.id !== parsed.id);
        thread.updatedAt = now();
      } else draft.standaloneTodos = draft.standaloneTodos.filter((item) => item.id !== parsed.id);
    });
    this.changed();
  }

  async reorderWorkThreads(input: ReorderWorkThreadsInput): Promise<void> {
    // Resolve the move inside the serialized write, so concurrent edits cannot lose threads.
    await this.store.update((draft) => {
      const thread = this.workThread(draft, input.id);
      const target = this.workThread(draft, input.targetId);
      if (thread.status !== "active" || target.status !== "active") throw new Error("Only active work threads can be reordered");
      if (thread.pinned !== target.pinned) throw new Error("Reorder work threads within the same pinned group");
      if (thread.id === target.id) return;
      const ordered = sortedWorkThreads(draft.workThreads).filter((item) => item.id !== thread.id);
      const targetIndex = ordered.findIndex((item) => item.id === target.id);
      ordered.splice(targetIndex + (input.placement === "after" ? 1 : 0), 0, thread);
      ordered.forEach((item, index) => { item.sidebarOrder = index; });
    });
    this.changed();
  }

  async setWorkThreadPinned(input: SetWorkThreadPinnedInput): Promise<void> {
    const workThread = this.workThread(this.snapshot(), input.id);
    if (workThread.pinned === input.pinned) return;
    await this.store.update((draft) => {
      const item = draft.workThreads.find((candidate) => candidate.id === input.id);
      if (item) {
        item.pinned = input.pinned;
        item.updatedAt = now();
      }
    });
    this.changed();
  }

  private assertFinishable(thread: WorkThread): void {
    if (thread.status === "finished") throw new Error("This work thread is already finished.");
    if (thread.status === "planned") throw new Error("Start this planned work thread before finishing it.");
    if (thread.plan) this.assertThreadNotFinishing(thread.plan.predecessorId);
  }

  async inspectWorkThreadFinish(workThreadId: string): Promise<WorkThreadFinishInspection> {
    this.assertThreadNotFinishing(workThreadId);
    this.assertThreadNotCreating(workThreadId);
    const snapshot = this.snapshot();
    this.assertFinishable(this.workThread(snapshot, workThreadId));
    const workspaces: WorkspaceDeleteInspection[] = [];
    for (const workspace of snapshot.workspaces.filter((item) => item.workThreadId === workThreadId)) {
      workspaces.push(await this.inspectWorkspaceDelete(snapshot, workspace));
    }
    return { threadId: workThreadId, workspaces };
  }

  async finishWorkThread(raw: FinishWorkThreadInput): Promise<void> {
    const input = finishWorkThreadSchema.parse(raw);
    this.assertThreadNotFinishing(input.id);
    this.assertThreadNotCreating(input.id);
    this.assertThreadNotStarting(input.id);
    if (this.changingThreadIds.has(input.id)) throw new Error("Wait for the work thread state change to finish.");
    const starts: string[] = [];
    this.finishingThreadIds.add(input.id);
    let deleted = 0;
    let deletingName: string | undefined;
    try {
      const snapshot = this.snapshot();
      this.assertFinishable(this.workThread(snapshot, input.id));
      const successors = waitingThreads(snapshot.workThreads, input.id);
      for (const next of successors) this.assertThreadNotFinishing(next.id);
      const selected = new Set(input.startThreadIds);
      if ([...selected].some((id) => !successors.some((next) => next.id === id && next.plan?.mode === "manual"))) {
        throw new Error("The next work threads changed. Review them before finishing.");
      }
      const workspaces = snapshot.workspaces.filter((item) => item.workThreadId === input.id);
      const confirmedIds = new Set(input.workspaceIds);
      if (workspaces.length !== confirmedIds.size || workspaces.some((item) => !confirmedIds.has(item.id))) throw new Error("Workspaces changed. Refresh the checks and confirm the current list before finishing.");
      // Check the entire group before deleting anything, then recheck each workspace at deletion.
      for (const workspace of workspaces) {
        if (this.deletingWorkspaceIds.has(workspace.id)) throw new Error(`Deletion of ${workspace.name} is already in progress.`);
        this.assertWorkspaceNotPublishing(workspace);
        const inspection = await this.inspectWorkspaceDelete(snapshot, workspace);
        if (inspection.error) throw new Error(`${workspace.name}: ${inspection.error}`);
        if (inspection.risks.length && !input.forceWorkspaceIds.includes(workspace.id)) throw new Error(`Workspace delete blocked: ${workspace.name}: ${inspection.risks.join("; ")}. Refresh the checks and explicitly approve force deletion.`);
      }
      for (const workspace of workspaces) {
        deletingName = workspace.name;
        await this.deleteWorkspaceOnce(workspace.id, input.forceWorkspaceIds.includes(workspace.id));
        deleted += 1;
      }
      deletingName = undefined;
      await this.store.update((draft) => {
        if (draft.workspaces.some((item) => item.workThreadId === input.id)) throw new Error("Workspaces remain. Finish again after reviewing the current list.");
        const thread = this.workThread(draft, input.id);
        const timestamp = now();
        settleWorkThreadTime(thread, timestamp);
        if (thread.lastPending && !thread.lastPending.endedAt) thread.lastPending.endedAt = timestamp;
        delete thread.plan;
        Object.assign(thread, { status: "finished", finishedAt: timestamp, finishedAtEstimated: undefined, updatedAt: timestamp,
          completion: { outcome: input.outcome, note: input.note, finishedAt: timestamp } });
        // Commit completion and direct starts together, only after all cleanup succeeded.
        if (input.outcome === "completed") {
          for (const next of waitingThreads(draft.workThreads, thread.id)) {
            if (next.plan?.mode === "automatic" || selected.has(next.id)) {
              this.beginActiveInterval(next, timestamp);
              if (next.provisioning) starts.push(next.id);
            }
          }
        }
      });
      this.changed();
      for (const id of starts) this.launchProvisioning(id);
    } catch (error) {
      throw new Error(`${deletingName ? `${deletingName}: ` : ""}${this.message(error)}\n${deleted} workspace(s) deleted. The work thread was not finished; review the remaining workspaces and retry.`);
    } finally {
      this.finishingThreadIds.delete(input.id);
    }
  }

  private async inspectWorkspaceDelete(snapshot: AppSnapshot, workspace: Workspace): Promise<WorkspaceDeleteInspection> {
    const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
    const keepsDirectory = (workspace.status === "error" && !workspace.path) || workspace.kind === "main" || Boolean(checkout && posix.resolve(workspace.path) === posix.resolve(checkout.path));
    const inspection: WorkspaceDeleteInspection = {
      workspaceId: workspace.id, name: workspace.name,
      projectName: snapshot.projects.find((item) => item.id === workspace.projectId)?.name ?? "Unknown project",
      deviceName: snapshot.devices.find((item) => item.id === workspace.deviceId)?.name ?? "Unknown device",
      path: workspace.path, branch: workspace.branch, keepsDirectory,
      runningSessionCount: snapshot.sessions.filter((item) => item.workspaceId === workspace.id && item.status === "running").length,
      risks: [], checkedAt: now()
    };
    try {
      if (workspace.status === "creating" || this.workThreadCreation.isCreatingWorkspace(workspace.id)) throw new Error("Wait for workspace creation to finish.");
      if (!keepsDirectory) {
        if (!checkout) throw new Error("Base checkout no longer exists");
        const runtime = this.git(snapshot, this.device(snapshot, workspace.deviceId));
        const previous = workspace.deletion ?? snapshot.workThreads.find((thread) => thread.id === workspace.workThreadId)?.workspaceChanges?.find((record) => record.workspaceId === workspace.id);
        if (previous && (previous.outcome === "pending" || previous.outcome === "failed") && previous.workspaceId === workspace.id && !previous.keepsDirectory && previous.path === workspace.path && previous.branch === workspace.branch && runtime.inspectWorktreeRemoval && runtime.resumeWorktreeDeletion) {
          const state = await runtime.inspectWorktreeRemoval(checkout.path, workspace.path, workspace.branch);
          if (state !== "intact") {
            inspection.recovery = state;
            inspection.changes = previous.changes;
            inspection.checkedAt = previous.checkedAt;
            inspection.risks = [...previous.risks.filter((risk) => !risk.startsWith("Continue previous deletion:")), state === "directory"
              ? "Continue previous deletion: Git information is incomplete. Delete the remaining directory and branch using the saved summary; remaining files cannot be checked for new changes. If permission is denied, remove the directory on its device, then refresh and retry."
              : "Continue previous deletion: the directory is already absent. Keep the saved summary and finish removing any remaining worktree registration, branch and workspace records."];
            return inspection;
          }
        }
        const risk = await runtime.inspectWorkspaceDeleteRisk(checkout.path, workspace.path, workspace.branch, workspace.baseBranch, workspace.gitBaseline);
        inspection.risks = this.workspaceDeleteRisks(risk);
        inspection.changes = risk.changes;
      } else if (checkout?.isGit !== false && workspace.path) {
        const runtime = this.git(snapshot, this.device(snapshot, workspace.deviceId));
        inspection.changes = await runtime.inspectWorkspaceChanges?.(workspace.path, workspace.baseBranch || "HEAD", workspace.gitBaseline);
      }
    } catch (error) { inspection.error = this.message(error); }
    return inspection;
  }

  async pendingWorkThread(raw: PendingWorkThreadInput): Promise<void> {
    const input = pendingWorkThreadSchema.parse(raw);
    this.assertThreadNotCreating(input.id);
    this.assertThreadNotFinishing(input.id);
    this.assertThreadNotStarting(input.id);
    if (this.changingThreadIds.has(input.id)) throw new Error("Wait for the work thread state change to finish.");
    this.changingThreadIds.add(input.id);
    try {
      await this.store.update((draft) => {
        this.assertThreadNotCreating(input.id);
        this.assertThreadNotFinishing(input.id);
        this.assertThreadNotStarting(input.id);
        const thread = this.workThread(draft, input.id);
        if (thread.status === "pending") return;
        if (thread.status === "planned") throw new Error("Start this planned work thread before marking it Pending.");
        if (thread.status !== "active") throw new Error("Reopen this finished work thread before marking it Pending.");
        if (input.plan) {
          this.checkPlan(draft, thread.id, input.plan);
          thread.plan = input.plan;
        }
        for (const workspace of draft.workspaces.filter((item) => item.workThreadId === input.id)) {
          if (workspace.status === "creating" || this.deletingWorkspaceIds.has(workspace.id)) throw new Error("Wait for workspace creation or deletion to finish.");
          this.assertWorkspaceNotPublishing(workspace);
        }
        const timestamp = now();
        settleWorkThreadTime(thread, timestamp);
        thread.status = "pending";
        thread.lastPending = { startedAt: timestamp, note: input.note };
        thread.updatedAt = timestamp;
      });
      this.changed();
    } finally { this.changingThreadIds.delete(input.id); }
  }

  async updateWorkThreadPendingNote(raw: Omit<PendingWorkThreadInput, "plan">): Promise<void> {
    const input = pendingNoteSchema.parse(raw);
    await this.store.update((draft) => {
      this.assertThreadNotFinishing(input.id);
      const thread = this.workThread(draft, input.id);
      if (thread.status !== "pending" || !thread.lastPending) throw new Error("This work thread is no longer pending.");
      thread.lastPending.note = input.note;
      thread.updatedAt = now();
    });
    this.changed();
  }

  private checkPlan(snapshot: AppSnapshot, id: string, plan: WorkThreadPlan): void {
    this.assertThreadNotFinishing(plan.predecessorId);
    validatePredecessor(snapshot.workThreads, id, plan.predecessorId);
    if (this.workThread(snapshot, plan.predecessorId).status === "finished") {
      throw new Error("The previous work thread has finished. Choose an unfinished thread or remove the dependency.");
    }
  }

  private applyStartPlan(draft: AppSnapshot, thread: WorkThread, plan: WorkThreadPlan | null): void {
    if (thread.status !== "planned" && thread.status !== "pending") throw new Error("Only Planned and Pending work threads can change their start plan.");
    if (thread.plan) this.assertThreadNotFinishing(thread.plan.predecessorId);
    if (plan) {
      if (thread.plan?.predecessorId !== plan.predecessorId || thread.plan.mode !== plan.mode) {
        this.checkPlan(draft, thread.id, plan);
      }
      thread.plan = plan;
    } else delete thread.plan;
  }

  async setWorkThreadPlan(raw: SetWorkThreadPlanInput): Promise<void> {
    const input = setWorkThreadPlanSchema.parse(raw);
    await this.store.update((draft) => {
      this.assertThreadNotFinishing(input.id);
      const thread = this.workThread(draft, input.id);
      this.applyStartPlan(draft, thread, input.plan);
      if (input.note !== undefined) {
        if (thread.status !== "pending" || !thread.lastPending) throw new Error("Only Pending threads can have a pending note.");
        thread.lastPending.note = input.note;
      }
      thread.updatedAt = now();
    });
    this.changed();
  }

  async startWorkThread(workThreadId: string): Promise<void> {
    await this.activateWorkThread(workThreadId, "planned");
  }

  async continueWorkThread(workThreadId: string): Promise<void> {
    await this.activateWorkThread(workThreadId, "pending");
  }

  async reopenWorkThread(workThreadId: string): Promise<void> {
    await this.activateWorkThread(workThreadId, "finished");
  }

  private async activateWorkThread(workThreadId: string, from: "planned" | "pending" | "finished"): Promise<void> {
    const saved = await this.store.update((draft) => {
      this.assertThreadNotCreating(workThreadId);
      this.assertThreadNotFinishing(workThreadId);
      const thread = this.workThread(draft, workThreadId);
      if (thread.status === "active") return;
      if (thread.status !== from) {
        const action = { planned: "Start", pending: "Continue", finished: "Reopen" }[thread.status];
        throw new Error(`${action} this ${thread.status} work thread.`);
      }
      if (thread.plan && !predecessorCompleted(this.workThread(draft, thread.plan.predecessorId))) {
        throw new Error("Wait for the previous work thread to complete or edit the start plan.");
      }
      this.beginActiveInterval(thread, now());
    });
    if (this.workThread(saved, workThreadId).provisioning) this.launchProvisioning(workThreadId);
    this.changed();
  }

  private beginActiveInterval(thread: WorkThread, timestamp: string): void {
    if (thread.lastPending && !thread.lastPending.endedAt) thread.lastPending.endedAt = timestamp;
    if (thread.status === "planned" && thread.environment?.workspaces.length) thread.provisioning = { completed: 0 };
    thread.status = "active";
    thread.activeSince = timestamp;
    thread.elapsedMs ??= 0;
    // Consume the plan once. Reopening a predecessor never restarts active work.
    delete thread.plan;
    delete thread.finishedAt;
    delete thread.finishedAtEstimated;
    thread.updatedAt = timestamp;
  }

  async deleteWorkThread(workThreadId: string): Promise<void> {
    await this.store.update((draft) => {
      this.assertThreadNotFinishing(workThreadId);
      this.assertThreadNotCreating(workThreadId);
      const thread = this.workThread(draft, workThreadId);
      if (thread.plan) this.assertThreadNotFinishing(thread.plan.predecessorId);
      const dependent = waitingThreads(draft.workThreads, workThreadId)[0];
      if (dependent) throw new Error(`Edit the start plan for “${dependent.name}” before deleting its previous work thread.`);
      if (draft.workspaces.some((workspace) => workspace.workThreadId === workThreadId)) {
        throw new Error("Remove every workspace from this work thread before deleting it");
      }
      draft.workThreads = draft.workThreads.filter((item) => item.id !== workThreadId);
    });
    this.changed();
  }

  async listWorkspaceLinkCandidates(input: WorkspaceLinkInput): Promise<WorkspaceLinkCandidate[]> {
    const snapshot = this.snapshot();
    const device = this.device(snapshot, input.deviceId);
    this.project(snapshot, input.projectId);
    const checkout = snapshot.checkouts.find((item) => item.projectId === input.projectId && item.deviceId === input.deviceId);
    if (!checkout) throw new Error("Project is not set up on the selected device");
    if (checkout.isGit === false) throw new Error("Linking worktree files requires a Git repository");
    return this.git(snapshot, device).listWorkspaceLinkCandidates(checkout.path);
  }

  createWorkspace(input: CreateWorkspaceInput, workspaceId = id("ws")): Promise<string> {
    return this.withThreadStart(input.workThreadId, () => this.createWorkspaceOnce(input, workspaceId));
  }

  private async createWorkspaceOnce(input: CreateWorkspaceInput, workspaceId: string): Promise<string> {
    const timestamp = now();
    const snapshot = await this.store.update((draft) => {
      if (input.workThreadId) this.assertThreadNotFinishing(input.workThreadId);
      const thread = input.workThreadId === undefined ? undefined : this.workThread(draft, input.workThreadId);
      if (thread) this.assertThreadActive(draft, thread.id);
      const device = this.device(draft, input.deviceId);
      const project = this.project(draft, input.projectId);
      const checkout = draft.checkouts.find((item) => item.projectId === project.id && item.deviceId === device.id);
      if (!checkout) throw new Error("Project is not set up on the selected device");
      if (input.kind === "worktree" && checkout.isGit === false) throw new Error("Isolated worktrees require a Git repository. Use the project directory directly.");
      if (input.kind === "main") {
        const existing = draft.workspaces.find((item) => item.projectId === project.id && item.deviceId === device.id && item.kind === "main" && item.workThreadId === input.workThreadId);
        if (existing) {
          const owner = draft.workThreads.find((item) => item.id === existing.workThreadId);
          const context = owner ? ` in “${owner.name}”` : "";
          throw new Error(`The main workspace for ${project.name} on ${device.name} is already used by “${existing.name}”${context}`);
        }
      }
      if (draft.workspaces.some((item) => item.deviceId === device.id && item.name === input.name)) {
        throw new Error(`A workspace named ${input.name} already exists on ${device.name}`);
      }
      const checkoutBranch = checkout.isGit === false ? "" : checkout.defaultBranch ?? project.defaultBranch ?? "";
      draft.workspaces.push({
        id: workspaceId, name: input.name, ...(thread ? { workThreadId: thread.id } : {}),
        projectId: project.id, deviceId: device.id, checkoutId: checkout.id, kind: input.kind,
        path: input.kind === "main" ? checkout.path : "",
        branch: input.kind === "main" ? checkoutBranch : `work/${input.name}`,
        baseBranch: input.kind === "main" ? checkoutBranch : input.baseBranch,
        status: input.kind === "main" ? "ready" : "creating", createdAt: timestamp, updatedAt: timestamp
      });
      if (thread) thread.updatedAt = timestamp;
    });
    this.changed();
    if (input.kind === "main") {
      try {
        const checkout = snapshot.checkouts.find((item) => item.id === this.workspace(snapshot, workspaceId).checkoutId)!;
        if (checkout.isGit !== false) await this.captureWorkspaceBaseline(workspaceId, checkout.path);
        await this.createInitialWorkspaceSession(workspaceId);
      } catch (error) {
        await this.removeWorkspaceMetadata(workspaceId);
        throw error;
      }
      return workspaceId;
    }
    const pending = this.workspace(snapshot, workspaceId);
    const checkout = snapshot.checkouts.find((item) => item.id === pending.checkoutId)!;
    const project = this.project(snapshot, pending.projectId);
    const runtime = this.git(snapshot, this.device(snapshot, pending.deviceId));
    let created: { path: string; branch: string };
    try {
      created = await runtime.createWorktree(checkout.path, project.code, input.name, input.baseBranch);
    } catch (error) {
      await this.removeWorkspaceMetadata(workspaceId);
      throw error;
    }
    try {
      await this.captureWorkspaceBaseline(workspaceId, created.path);
      await runtime.linkWorktreePaths(checkout.path, created.path, input.linkPaths ?? []);
      await this.store.update((draft) => {
        const workspace = draft.workspaces.find((item) => item.id === workspaceId);
        if (workspace) Object.assign(workspace, created, { status: "ready", updatedAt: now(), error: undefined });
      });
      await this.createInitialWorkspaceSession(workspaceId);
    } catch (error) {
      try {
        await runtime.deleteWorktree(checkout.path, created.path, created.branch, true);
        await this.removeWorkspaceMetadata(workspaceId);
      } catch (rollbackError) {
        await this.store.update((draft) => {
          const workspace = draft.workspaces.find((item) => item.id === workspaceId);
          if (workspace) Object.assign(workspace, created, {
            status: "error",
            error: `${this.message(error)}. Automatic worktree rollback failed: ${this.message(rollbackError)}`,
            updatedAt: now()
          });
        });
        this.changed();
      }
      throw error;
    }
    return workspaceId;
  }

  private async createInitialWorkspaceSession(workspaceId: string): Promise<void> {
    const { session } = await this.createSession({ workspaceId, name: "Terminal 1" });
    const initialized = this.snapshot().sessions.find((item) => item.id === session.id);
    if (initialized?.status !== "running") throw new Error(initialized?.restoreError ?? "The default terminal exited during workspace initialization.");
  }

  private async captureWorkspaceBaseline(workspaceId: string, path: string): Promise<void> {
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, workspaceId);
    const runtime = this.git(snapshot, this.device(snapshot, workspace.deviceId));
    if (!runtime.captureWorkspaceBaseline) return;
    let baseline: WorkspaceGitBaseline;
    try { baseline = await runtime.captureWorkspaceBaseline(path); }
    catch { baseline = { source: "unknown", capturedAt: now(), warning: "Could not capture the starting versions" }; }
    await this.store.update((draft) => { this.workspace(draft, workspaceId).gitBaseline ??= baseline; });
  }

  /**
   * Renames a workspace for display only. The worktree path and `work/*` branch
   * name were fixed at creation, so renaming keeps every runtime identity intact.
   */
  async renameWorkspace(input: RenameWorkspaceInput): Promise<void> {
    const name = input.name.trim();
    if (!name) throw new Error("Workspace name is required");
    await this.store.update((draft) => {
      const workspace = this.workspace(draft, input.id);
      if (name === workspace.name) return;
      if (draft.workspaces.some((item) => item.id !== workspace.id && item.deviceId === workspace.deviceId && item.name === name)) {
        throw new Error(`A workspace named ${name} already exists on ${this.device(draft, workspace.deviceId).name}`);
      }
      Object.assign(workspace, { name, updatedAt: now() });
    });
    this.changed();
  }

  async setWorkspacePinned(raw: SetWorkspacePinnedInput): Promise<void> {
    const input = setWorkspacePinnedSchema.parse(raw);
    await this.store.update((draft) => {
      const workspace = this.workspace(draft, input.id);
      if (workspace.workThreadId !== undefined) throw new Error("Pin the work thread containing this workspace instead.");
      if (Boolean(workspace.pinned) === input.pinned) return;
      workspace.pinned = input.pinned;
      workspace.updatedAt = now();
    });
    this.changed();
  }

  async inspectWorkspaceDeletion(workspaceId: string): Promise<WorkspaceDeleteInspection> {
    const snapshot = this.snapshot();
    return this.inspectWorkspaceDelete(snapshot, this.workspace(snapshot, workspaceId));
  }

  async deleteWorkspace(workspaceId: string, force = false): Promise<WorkspaceChangeRecord> {
    const workspace = this.workspace(this.snapshot(), workspaceId);
    if (workspace.workThreadId) this.assertThreadNotFinishing(workspace.workThreadId);
    if (this.deletingWorkspaceIds.has(workspaceId)) throw new Error("Workspace deletion is already in progress.");
    this.deletingWorkspaceIds.add(workspaceId);
    try { return await this.deleteWorkspaceOnce(workspaceId, force); }
    finally { this.deletingWorkspaceIds.delete(workspaceId); }
  }

  private async deleteWorkspaceOnce(workspaceId: string, force: boolean): Promise<WorkspaceChangeRecord> {
    if (this.snapshot().workThreads.some(t => t.provisioning?.currentId === workspaceId && !t.provisioning.error)) throw new Error("Wait for workspace setup.");
    if (this.workThreadCreation.isCreatingWorkspace(workspaceId)) throw new Error("Wait for work thread creation to finish before deleting this workspace.");
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, workspaceId);
    this.assertWorkspaceNotPublishing(workspace);
    const inspection = await this.inspectWorkspaceDelete(snapshot, workspace);
    if (inspection.error) throw new Error(inspection.error);
    if (!force && inspection.risks.length) throw new Error(`Workspace delete blocked: ${inspection.risks.join("; ")}. Confirm force delete to remove the worktree and branch.`);
    const record: WorkspaceChangeRecord = { ...inspection, checkedAt: inspection.checkedAt!, outcome: "pending", updatedAt: now() };
    // Persist the evidence before Git removes the directories and their per-worktree submodule objects.
    await this.storeChangeRecord(workspace.workThreadId, record);
    try {
      for (const session of this.snapshot().sessions.filter((item) => item.workspaceId === workspaceId && (item.status === "running" || this.terminals.has(item.id)))) {
        this.killTerminal(session.id);
      }
      if (!inspection.keepsDirectory) {
        const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId)!;
        // Git requires --force for initialized submodules even when the fresh inspection found no deletion risks.
        const gitForce = force || Boolean(inspection.changes?.submodules.some((submodule) => submodule.initialized));
        const runtime = this.git(snapshot, this.device(snapshot, workspace.deviceId));
        if (inspection.recovery) await runtime.resumeWorktreeDeletion!(checkout.path, workspace.path, workspace.branch);
        else await runtime.deleteWorktree(checkout.path, workspace.path, workspace.branch, gitForce);
      }
      const completed: WorkspaceChangeRecord = { ...record, outcome: "deleted", updatedAt: now() };
      await this.removeWorkspaceMetadata(workspaceId, true, completed);
      return completed;
    } catch (error) {
      await this.storeChangeRecord(workspace.workThreadId, { ...record, outcome: "failed", error: this.message(error), updatedAt: now() });
      throw error;
    }
  }

  private async storeChangeRecord(workThreadId: string | undefined, record: WorkspaceChangeRecord): Promise<void> {
    await this.store.update((draft) => {
      const workspace = draft.workspaces.find((item) => item.id === record.workspaceId);
      if (workspace) workspace.deletion = structuredClone(record);
      if (!workThreadId) return;
      const thread = this.workThread(draft, workThreadId);
      const records = thread.workspaceChanges ??= [];
      const index = records.findIndex((item) => item.workspaceId === record.workspaceId);
      if (index < 0) records.push(structuredClone(record));
      else records[index] = structuredClone(record);
    });
    this.changed();
  }

  private async removeWorkspaceMetadata(workspaceId: string, retainProject = false, record?: WorkspaceChangeRecord): Promise<void> {
    await this.store.update((draft) => {
      const workspace = draft.workspaces.find((item) => item.id === workspaceId);
      draft.browserTabs = draft.browserTabs.filter((item) => item.workspaceId !== workspaceId);
      draft.filePreviewTabs = draft.filePreviewTabs.filter((item) => item.workspaceId !== workspaceId);
      draft.sessions = draft.sessions.filter((item) => item.workspaceId !== workspaceId);
      draft.workspaces = draft.workspaces.filter((item) => item.id !== workspaceId);
      const thread = draft.workThreads.find((item) => item.id === workspace?.workThreadId);
      if (thread) {
        if (retainProject && workspace) thread.projectIds = [...new Set([...(thread.projectIds ?? []), workspace.projectId])];
        if (record) {
          thread.workspaceChanges = [...(thread.workspaceChanges ?? []).filter((item) => item.workspaceId !== record.workspaceId), structuredClone(record)];
        }
        thread.updatedAt = now();
      }
    });
    this.changed();
  }

  workspaceFiles(workspaceId: string): WorkspaceFileRuntime {
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, workspaceId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    return new WorkspaceFileRuntime(workspace.path, this.connection(snapshot, workspace.deviceId));
  }

  async listExperimentResults(deviceId: string) {
    const snapshot = this.snapshot();
    const device = this.device(snapshot, deviceId);
    if (device.type !== "remote") throw new Error("Select a remote SSH device to read experiment results.");
    return new ExperimentResultsRuntime(this.connection(snapshot, device.id)).list();
  }

  async sendExperimentResultsToCodex(input: SendExperimentResultsToCodexInput): Promise<{ recordCount: number; contextPath: string }> {
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, input.workspaceId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    const sourceDevice = this.device(snapshot, input.sourceDeviceId);
    if (sourceDevice.type !== "remote") throw new Error("Select a remote SSH device to read experiment results.");
    const session = snapshot.sessions.find((item) => item.id === input.terminalId && item.workspaceId === workspace.id && item.status === "running");
    if (!session || !this.terminals.has(session.id)) throw new Error("Select a running terminal in this workspace.");
    const source = new ExperimentResultsRuntime(this.connection(snapshot, sourceDevice.id));
    const selected = await source.select(input.selections);
    const target = new ExperimentResultsRuntime(this.connection(snapshot, workspace.deviceId));
    const staged = await target.stage(selected.records, selected.databasePath);
    const latest = this.snapshot();
    const stillRunning = latest.sessions.some((item) => item.id === session.id && item.workspaceId === workspace.id && item.status === "running") && this.terminals.has(session.id);
    if (!stillRunning) throw new Error("The selected terminal ended before the results could be sent. Refresh and retry.");
    const task = input.request.replace(/[\r\n\t]+/g, " ").trim();
    const prompt = `${task}\n${JSON.stringify(staged.contextPath)}\r`;
    this.terminals.write(session.id, prompt);
    return { recordCount: staged.recordCount, contextPath: staged.contextPath };
  }

  async sendFeishuDocumentToCodex(input: SendFeishuDocumentToCodexInput): Promise<{ contextPath: string }> {
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, input.workspaceId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    const session = snapshot.sessions.find((item) => item.id === input.terminalId && item.workspaceId === workspace.id && item.status === "running");
    if (!session || !this.terminals.has(session.id)) throw new Error("Select a running terminal in this workspace.");
    const inspected = await this.inspectTerminalActivity({ scope: this.device(snapshot, workspace.deviceId).type === "local" ? "local" : "remote" });
    const detectedCodex = inspected.some((item) => item.sessionId === session.id && item.programs.some((program) => /(^|\/)codex(?:\s|$)/i.test(program)));
    if (!detectedCodex) throw new Error("所选终端没有运行 Codex。请先在该终端运行 codex，等它显示输入提示后再试。");
    const target = new ExperimentResultsRuntime(this.connection(snapshot, workspace.deviceId));
    const staged = await target.stageFeishuDocuments(input.documents.map((document) => ({
      title: document.title, url: document.url, document_id: document.documentId,
      ...(document.revisionId !== undefined ? { revision_id: document.revisionId } : {}),
      content: document.content
    })));
    const latest = this.snapshot();
    const stillRunning = latest.sessions.some((item) => item.id === session.id && item.workspaceId === workspace.id && item.status === "running") && this.terminals.has(session.id);
    if (!stillRunning) throw new Error("The selected terminal ended before the document could be sent. Refresh and retry.");
    const task = input.request.replace(/[\r\n\t]+/g, " ").trim();
    this.terminals.write(session.id, `${task}\n${JSON.stringify(staged.contextPath)}\r`);
    return staged;
  }

  browseWorkspaceFiles(input: WorkspaceFileInput, signal?: AbortSignal): Promise<WorkspaceFileLocation> {
    return this.workspaceFiles(input.workspaceId).inspect(input.path, signal);
  }

  async openFilePreview(input: WorkspaceFileInput): Promise<FilePreviewTab> {
    const file = await this.browseWorkspaceFiles(input);
    if (file.kind !== "file" || !file.fileType) throw new Error("Select a PDF, HTML, or Markdown file");
    let tab!: FilePreviewTab;
    await this.store.update((draft) => {
      const workspace = this.workspace(draft, input.workspaceId);
      if (workspace.status !== "ready") throw new Error("Workspace is not ready");
      if (workspace.workThreadId) this.assertThreadActive(draft, workspace.workThreadId);
      const existing = draft.filePreviewTabs.find((item) => item.workspaceId === input.workspaceId && item.path === file.path);
      if (existing) { tab = existing; return; }
      const timestamp = now();
      tab = { id: id("preview"), workspaceId: input.workspaceId, path: file.path, fileType: file.fileType!, order: this.nextSessionOrder(draft, input.workspaceId), createdAt: timestamp, updatedAt: timestamp };
      draft.filePreviewTabs.push(tab);
    });
    this.changed();
    return tab;
  }

  async closeFilePreview(id: string): Promise<void> {
    this.pendingFileNavigations.delete(id);
    await this.store.update((draft) => {
      if (!draft.filePreviewTabs.some((tab) => tab.id === id)) throw new Error("File preview no longer exists");
      draft.filePreviewTabs = draft.filePreviewTabs.filter((tab) => tab.id !== id);
    });
    this.changed();
  }

  async navigateFilePreview(input: NavigateFilePreviewInput): Promise<FilePreviewTab> {
    const request = Symbol();
    this.pendingFileNavigations.set(input.id, request);
    try {
      const current = this.snapshot().filePreviewTabs.find((tab) => tab.id === input.id);
      if (!current) throw new Error("File preview no longer exists");
      const file = await this.browseWorkspaceFiles({ workspaceId: current.workspaceId, path: input.path });
      if (file.kind !== "file" || !file.fileType) throw new Error("Select a PDF, HTML, or Markdown file");
      let selected!: FilePreviewTab;
      await this.store.update((draft) => {
        if (this.pendingFileNavigations.get(input.id) !== request) throw new Error("File navigation was superseded or cancelled");
        const tab = draft.filePreviewTabs.find((tab) => tab.id === input.id);
        if (!tab) throw new Error("File preview no longer exists");
        if (this.workspace(draft, tab.workspaceId).status !== "ready") throw new Error("Workspace is not ready");
        const existing = draft.filePreviewTabs.find((other) => other.id !== tab.id && other.workspaceId === tab.workspaceId && other.path === file.path);
        if (existing) { selected = existing; return; }
        tab.path = file.path;
        tab.fileType = file.fileType!;
        tab.updatedAt = now();
        selected = tab;
      });
      this.changed();
      return selected;
    } finally {
      if (this.pendingFileNavigations.get(input.id) === request) this.pendingFileNavigations.delete(input.id);
    }
  }

  async createBrowser(input: CreateBrowserInput): Promise<BrowserTab> {
    const url = input.url ? normalizeBrowserUrl(input.url) : "";
    let tab!: BrowserTab;
    await this.store.update((draft) => {
      const workspace = this.workspace(draft, input.workspaceId);
      if (workspace.status !== "ready") throw new Error("Workspace is not ready");
      if (workspace.workThreadId) this.assertThreadActive(draft, workspace.workThreadId);
      const timestamp = now();
      tab = { id: id("browser"), workspaceId: input.workspaceId, url, title: "Browser", order: this.nextSessionOrder(draft, input.workspaceId), createdAt: timestamp, updatedAt: timestamp };
      draft.browserTabs.push(tab);
    });
    this.changed();
    return tab;
  }

  async navigateBrowser(input: NavigateBrowserInput): Promise<void> {
    const url = normalizeBrowserUrl(input.url);
    await this.store.update((draft) => {
      const tab = draft.browserTabs.find((tab) => tab.id === input.id);
      if (!tab) throw new Error("Browser tab no longer exists");
      tab.url = url;
      tab.updatedAt = now();
    });
    this.changed();
  }

  async updateBrowserPage(id: string, page: { url?: string; title?: string }): Promise<void> {
    const url = page.url ? normalizeBrowserUrl(page.url) : undefined;
    await this.store.update((draft) => {
      const tab = draft.browserTabs.find((tab) => tab.id === id);
      if (!tab) return; // An in-flight navigation may finish after closing the tab.
      if (url) tab.url = url;
      if (page.title !== undefined) tab.title = page.title.slice(0, 512) || "Browser";
      tab.updatedAt = now();
    });
    this.changed();
  }

  async closeBrowser(id: string): Promise<void> {
    await this.store.update((draft) => {
      if (!draft.browserTabs.some((tab) => tab.id === id)) throw new Error("Browser tab no longer exists");
      draft.browserTabs = draft.browserTabs.filter((tab) => tab.id !== id);
    });
    this.changed();
  }

  async reorderWorkspaceTabs(input: ReorderWorkspaceTabsInput): Promise<void> {
    await this.store.update((draft) => {
      this.workspace(draft, input.workspaceId);
      const tabs = [...draft.sessions, ...draft.browserTabs, ...draft.filePreviewTabs].filter((tab) => tab.workspaceId === input.workspaceId);
      if (new Set(input.tabIds).size !== input.tabIds.length || input.tabIds.length !== tabs.length || input.tabIds.some((id) => !tabs.some((tab) => tab.id === id))) throw new Error("Tab order must include every tab in this workspace exactly once");
      const orders = new Map(input.tabIds.map((id, index) => [id, index]));
      tabs.forEach((tab) => { tab.order = orders.get(tab.id)!; });
    });
    this.changed();
  }

  createSession(input: CreateSessionInput): Promise<CreateSessionResult> {
    const key = JSON.stringify([input.workspaceId, input.kind ?? "shell", input.name?.trim() ?? "", input.terminalPresetId]);
    const pending = this.pendingSessionCreations.get(key);
    if (pending) return pending;
    const creation = this.withThreadStart(this.workspace(this.snapshot(), input.workspaceId).workThreadId, () => this.createSessionOnce(input)).finally(() => {
      if (this.pendingSessionCreations.get(key) === creation) this.pendingSessionCreations.delete(key);
    });
    this.pendingSessionCreations.set(key, creation);
    return creation;
  }

  resumeCodexSession(raw: ResumeCodexSessionInput): Promise<CreateSessionResult> {
    const input = resumeCodexSessionSchema.parse(raw);
    const key = JSON.stringify([input.workThreadId, input.projectId, input.deviceId, input.codexSessionId]);
    const pending = this.pendingCodexResumes.get(key);
    if (pending) return pending;
    const creation = this.withThreadStart(input.workThreadId, () => this.resumeCodexSessionOnce(input)).finally(() => {
      if (this.pendingCodexResumes.get(key) === creation) this.pendingCodexResumes.delete(key);
    });
    this.pendingCodexResumes.set(key, creation);
    return creation;
  }

  private async resumeCodexSessionOnce(input: ResumeCodexSessionInput): Promise<CreateSessionResult> {
    const snapshot = this.snapshot();
    const record = snapshot.workThreads.find((item) => item.id === input.workThreadId)?.codexSessions?.find((item) =>
      item.projectId === input.projectId && item.deviceId === input.deviceId && item.codexSessionId === input.codexSessionId);
    if (!record) throw new Error("Codex session record not found in this Work Thread.");
    const unavailable = codexResumeUnavailable(snapshot, input.workThreadId, record);
    if (unavailable) throw new Error(unavailable);
    this.assertThreadNotFinishing(input.workThreadId);
    if (this.deletingWorkspaceIds.has(record.workspaceId)) throw new Error("Workspace deletion is already in progress.");
    const { path: cwd } = await this.browseDirectory({ deviceId: record.deviceId, path: record.cwd });
    return this.createSessionOnce({ workspaceId: record.workspaceId, name: `Codex · ${record.codexSessionId.slice(0, 8)}` }, { input, cwd });
  }

  private async createSessionOnce(input: CreateSessionInput, codexResume?: { input: ResumeCodexSessionInput; cwd: string }): Promise<CreateSessionResult> {
    if (input.kind && input.kind !== "shell") throw new Error("Only shell terminal sessions are supported");
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, input.workspaceId);
    if (codexResume) {
      const record = snapshot.workThreads.find((item) => item.id === codexResume.input.workThreadId)?.codexSessions?.find((item) =>
        item.projectId === codexResume.input.projectId && item.deviceId === codexResume.input.deviceId && item.codexSessionId === codexResume.input.codexSessionId);
      if (!record || record.workspaceId !== workspace.id) throw new Error("Codex session record is no longer available.");
      const unavailable = codexResumeUnavailable(snapshot, codexResume.input.workThreadId, record);
      if (unavailable) throw new Error(unavailable);
      if (this.deletingWorkspaceIds.has(workspace.id)) throw new Error("Workspace deletion is already in progress.");
    }
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    if (workspace.workThreadId) this.assertThreadActive(snapshot, workspace.workThreadId);
    const device = this.device(snapshot, workspace.deviceId);
    const connection = this.connection(snapshot, device.id);
    const preset = input.terminalPresetId ? device.terminalPresets?.find((item) => item.id === input.terminalPresetId) : undefined;
    if (input.terminalPresetId && !preset) throw new Error("Custom terminal entry does not exist on this workspace’s device");
    if (preset && input.kind && input.kind !== "shell") throw new Error("Custom terminals must use a shell");
    const cwd = codexResume?.cwd ?? (preset ? (await this.browseDirectory({ deviceId: device.id, path: preset.path })).path : workspace.path);
    const kind = "shell";
    const timestamp = now();
    const sessionId = id("session");
    const session: Session = {
      id: sessionId,
      workspaceId: workspace.id,
      name: preset?.name || input.name || this.nextSessionName(snapshot, workspace.id),
      status: "running",
      kind,
      order: this.nextSessionOrder(snapshot, workspace.id),
      shell: device.type === "remote" ? "ssh" : process.env.SHELL || "/bin/zsh",
      cwd,
      activityStatus: device.type === "remote" ? "unknown" : "idle",
      createdAt: timestamp
    };
    this.startingSessionIds.add(session.id);
    let pid: number;
    try {
      pid = this.spawnTerminal(session, workspace, device, connection, codexResume?.input.codexSessionId);
    } catch (error) {
      this.startingSessionIds.delete(session.id);
      this.exitsDuringSessionStart.delete(session.id);
      throw error;
    }
    let created: Session | undefined;
    try {
      await this.store.update((draft) => {
        if (workspace.workThreadId) this.assertThreadActive(draft, workspace.workThreadId);
        this.workspace(draft, workspace.id);
        if (codexResume) {
          const thread = draft.workThreads.find((item) => item.id === codexResume.input.workThreadId);
          if (thread?.status !== "active") throw new Error("Continue or reopen this Work Thread before resuming a Codex session.");
          if (this.deletingWorkspaceIds.has(workspace.id)) throw new Error("Workspace deletion is already in progress.");
        }
        created = { ...session, pid };
        if (!preset?.name && !input.name) created.name = this.nextSessionName(draft, workspace.id);
        created.order = this.nextSessionOrder(draft, workspace.id);
        draft.sessions.push(created);
      });
    } catch (error) {
      this.startingSessionIds.delete(session.id);
      this.exitsDuringSessionStart.delete(session.id);
      this.killTerminal(session.id);
      throw error;
    }
    await this.finishSessionStart(session.id);
    this.changed();
    return { session: created ?? { ...session, pid } };
  }

  async inspectWorkspaceMergeRequest(workspaceId: string): Promise<WorkspaceMergeRequest> {
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, workspaceId);
    if (workspace.status !== "ready") return { state: "unavailable", reason: "Workspace is not ready." };
    const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
    if (!checkout || checkout.isGit === false) return { state: "unavailable", reason: "This workspace is not a Git repository." };
    try {
      const preparation = await new MergeRequestRuntime(this.commandRunnerFactory(this.connection(snapshot, workspace.deviceId))).prepare(workspace);
      if ("state" in preparation) return preparation;
      return this.gitHosting ? await this.gitHosting.inspect(workspace.deviceId, preparation) : { state: "needs-connection", preparation };
    } catch { return { state: "error", failure: { code: "git", message: "Could not inspect this workspace's Git state. Check its device connection and repository, then refresh." } }; }
  }

  gitHostingConnections(): Promise<GitHostingConnection[]> { return this.hosting().list(); }
  async saveGitHostingConnection(raw: SaveGitHostingConnectionInput): Promise<GitHostingConnection> {
    const input = saveGitHostingConnectionSchema.parse(raw);
    const workspace = input.workspaceId ? this.workspace(this.snapshot(), input.workspaceId) : undefined;
    const preparation = workspace ? await this.prepareWorkspaceMergeRequest(workspace) : undefined;
    const connection = await this.hosting().save(input, workspace && preparation ? { deviceId: workspace.deviceId, preparation } : undefined);
    this.emit("git-hosting-changed");
    return connection;
  }
  async verifyGitHostingConnection(id: string): Promise<void> { await this.hosting().verify(id); this.emit("git-hosting-changed"); }
  async removeGitHostingConnection(id: string): Promise<void> { await this.hosting().remove(id); this.emit("git-hosting-changed"); }
  async bindGitHostingConnection(input: BindGitHostingConnectionInput): Promise<void> {
    const workspace = this.workspace(this.snapshot(), input.workspaceId);
    await this.hosting().bind(input, workspace.deviceId, await this.prepareWorkspaceMergeRequest(workspace));
    this.emit("git-hosting-changed");
  }
  private hosting(): GitHostingService {
    if (!this.gitHosting) throw new Error("Code hosting connections are unavailable. Restart the application and retry.");
    return this.gitHosting;
  }
  private async prepareWorkspaceMergeRequest(workspace: Workspace): Promise<GitMergeRequestPreparation> {
    if (workspace.status !== "ready") throw new Error("Workspace is not ready.");
    const result = await new MergeRequestRuntime(this.commandRunnerFactory(this.connection(this.snapshot(), workspace.deviceId))).prepare(workspace);
    if ("state" in result) throw new Error(result.reason);
    return result;
  }
  workspaceMergeRequestOperation(workspaceId: string): WorkspaceMergeRequestOperation | null {
    this.workspace(this.snapshot(), workspaceId);
    const operation = this.mergeRequestOperations.get(workspaceId);
    return operation ? structuredClone(operation) : null;
  }
  private publishMergeRequest(operation: WorkspaceMergeRequestOperation): void {
    this.mergeRequestOperations.set(operation.workspaceId, structuredClone(operation));
    this.emit("workspace-merge-request-changed", structuredClone(operation));
  }

  createWorkspaceMergeRequest(raw: CreateWorkspaceMergeRequestInput): Promise<WorkspaceMergeRequestResult> {
    const input = createWorkspaceMergeRequestSchema.parse(raw);
    const snapshot = this.snapshot();
    const workspace = this.workspace(snapshot, input.workspaceId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    if (workspace.workThreadId) this.assertThreadActive(snapshot, workspace.workThreadId);
    if (this.deletingWorkspaceIds.has(workspace.id)) throw new Error("Workspace deletion is already in progress.");
    const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
    if (!checkout || checkout.isGit === false) throw new Error("This workspace is not a Git repository.");
    const key = this.workspacePublishKey(workspace);
    const pending = this.pendingMergeRequests.get(key);
    if (pending) return pending;
    const creating = this.createMergeRequestOnce(workspace, input).finally(() => this.pendingMergeRequests.delete(key));
    this.pendingMergeRequests.set(key, creating);
    return creating;
  }

  private async createMergeRequestOnce(workspace: Workspace, input: CreateWorkspaceMergeRequestInput): Promise<WorkspaceMergeRequestResult> {
    const operation: WorkspaceMergeRequestOperation = { workspaceId: workspace.id, context: input.context, stage: "checking", title: input.title, description: input.description, pushed: false };
    this.publishMergeRequest(operation);
    try {
      const inspection = await this.inspectWorkspaceMergeRequest(workspace.id);
      if (inspection.state === "existing") {
        const result = { url: inspection.url, created: false };
        this.publishMergeRequest({ ...operation, stage: "succeeded", result });
        return result;
      }
      if (inspection.state !== "available") {
        if (inspection.state === "unavailable") throw new GitHostingError("validation", inspection.reason);
        throw new GitHostingError(inspection.failure?.code ?? "authentication", inspection.failure?.message ?? "Connect this code hosting platform before creating an MR.");
      }
      const context = inspection.context;
      for (const key of ["branch", "targetBranch", "remoteUrl", "headCommit", "connectionId", "connectionVersion", "repository", "provider"] as const) {
        if (context[key] !== input.context[key]) throw new GitHostingError("validation", "The workspace or connection changed. Refresh and review before creating the MR.");
      }
      if (inspection.mergedRequestUrl && inspection.mergedRequestUrl !== input.confirmedMergedRequestUrl) {
        throw new GitHostingError("validation", "Review the merged request for this branch and confirm before creating a new one.");
      }
      const client = await this.hosting().client(context.connectionId);
      const repository = await client.repository(context.repository);
      operation.stage = "pushing"; this.publishMergeRequest(operation);
      await new MergeRequestRuntime(this.commandRunnerFactory(this.connection(this.snapshot(), workspace.deviceId))).push(workspace, context);
      operation.pushed = true; operation.stage = "creating"; this.publishMergeRequest(operation);
      let result: WorkspaceMergeRequestResult;
      try { result = { url: await client.create(repository, context.branch, context.targetBranch, input.title, input.description), created: true }; }
      catch (error) {
        const requests = await client.findBranchRequests(repository, context.branch).catch(() => undefined);
        if (!requests?.existingUrl) throw error;
        result = { url: requests.existingUrl, created: false };
      }
      this.publishMergeRequest({ ...operation, stage: "succeeded", result });
      return result;
    } catch (error) {
      const failure = gitHostingFailure(error);
      this.publishMergeRequest({ ...operation, stage: "failed", failure });
      throw new Error(`${operation.pushed ? "Branch pushed, but MR creation failed. " : ""}${failure.message}`);
    }
  }

  private workspacePublishKey(workspace: Workspace): string {
    return `${workspace.deviceId}\0${workspace.path}`;
  }

  private assertWorkspaceNotPublishing(workspace: Workspace): void {
    if (this.pendingMergeRequests.has(this.workspacePublishKey(workspace))) throw new Error("Wait for push and MR creation to finish before deleting this workspace.");
  }

  resumeSession(sessionId: string): Promise<void> {
    const snapshot = this.snapshot();
    const session = snapshot.sessions.find((item) => item.id === sessionId);
    if (!session) return Promise.reject(new Error("Terminal session not found"));
    return this.withThreadStart(this.workspace(snapshot, session.workspaceId).workThreadId, () => this.resumeSessionOnce(sessionId));
  }

  private async resumeSessionOnce(sessionId: string): Promise<void> {
    const snapshot = this.snapshot();
    const session = snapshot.sessions.find((item) => item.id === sessionId);
    if (!session) throw new Error("Terminal session not found");
    if (session.status !== "exited" && session.status !== "restore-failed") throw new Error("Only an exited or failed terminal session can be resumed");
    if (this.terminals.has(session.id)) throw new Error("Terminal session is already running");
    const workspace = this.workspace(snapshot, session.workspaceId);
    if (workspace.workThreadId) this.assertThreadNotFinishing(workspace.workThreadId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    const device = this.device(snapshot, workspace.deviceId);
    const connection = this.connection(snapshot, device.id);
    const restored = {
      ...session,
      cwd: session.cwd || workspace.path,
      activityStatus: (device.type === "remote" ? "unknown" : session.resultUnread ? "waiting-input" : "idle") as SessionActivityStatus
    };
    let pid: number;
    this.startingSessionIds.add(session.id);
    try {
      pid = this.spawnTerminal(restored, workspace, device, connection);
    } catch (error) {
      this.startingSessionIds.delete(session.id);
      this.exitsDuringSessionStart.delete(session.id);
      await this.store.update((draft) => {
        const current = draft.sessions.find((item) => item.id === sessionId);
        if (!current) throw new Error("Terminal session not found");
        Object.assign(current, {
          status: "restore-failed",
          pid: undefined,
          activityStatus: undefined,
          exitReason: "restore-failed",
          restoreError: this.message(error),
          exitedAt: now()
        });
      });
      this.changed();
      throw error;
    }
    await this.store.update((draft) => {
      const current = draft.sessions.find((item) => item.id === sessionId);
      if (!current) throw new Error("Terminal session not found");
      Object.assign(current, {
        status: "running",
        pid,
        cwd: restored.cwd,
        activityStatus: restored.activityStatus,
        restoredAt: now(),
        restoreError: undefined,
        exitReason: undefined,
        exitCode: undefined
      });
      delete current.exitedAt;
    });
    await this.finishSessionStart(session.id);
    this.changed();
  }

  attachSession(id: string): TerminalReplay { return this.terminals.attach(id); }
  writeSession(id: string, data: string): void { this.terminals.write(id, data); }
  resizeSession(id: string, cols: number, rows: number): void { this.terminals.resize(id, cols, rows); }
  setWindowOpen(open: boolean): void {
    this.windowOpen = open;
    this.tunnels.setReconnectEnabled(open);
  }

  reconnectTunnels(): void {
    if (this.windowOpen) this.tunnels.reconnectAll();
  }
  async inspectTerminalPrograms(ids?: string[]): Promise<{ running: string[]; unchecked: string[] }> {
    const inspections = await this.terminals.inspectPrograms(ids);
    const snapshot = this.snapshot();
    const result = { running: [] as string[], unchecked: [] as string[] };
    for (const inspection of inspections) {
      const session = snapshot.sessions.find((item) => item.id === inspection.sessionId);
      if (!session || !this.terminals.has(session.id)) continue;
      const workspace = snapshot.workspaces.find((item) => item.id === session.workspaceId);
      const label = `${workspace?.name ?? "Unknown workspace"} / ${session.name}`;
      if (inspection.programs.length) result.running.push(`${label} — ${inspection.programs.join(", ")}`);
      if (inspection.error) result.unchecked.push(`${label} — ${inspection.error}`);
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
    if (changed) this.changed();
    return live;
  }
  private spawnTerminal(session: Session, workspace: Workspace, device: Device, connection: DeviceConnection, codexResumeId?: string): number {
    const port = device.type === "remote" ? this.documentTunnels.get(device.id)?.sourcePort : this.codexDocuments?.port;
    const scope = workspace.workThreadId ? { workThreadId: workspace.workThreadId } : { workspaceId: workspace.id };
    const document = port ? this.codexDocuments?.registerTerminal(session.id, port, scope) : undefined;
    try {
      return this.terminals.create(session, workspace, device, connection, codexResumeId, document);
    } catch (error) {
      this.codexDocuments?.closeTerminal(session.id);
      throw error;
    }
  }

  private killTerminal(id: string): void {
    this.codexDocuments?.closeTerminal(id);
    this.terminals.kill(id);
  }

  shutdown(): void {
    this.tunnels.stop();
    this.codexDocuments?.stop();
  }
  async killSession(id: string, _force = false): Promise<void> {
    const snapshot = this.snapshot();
    const session = snapshot.sessions.find((item) => item.id === id);
    if (!session) return;
    const running = this.terminals.has(id);
    this.closingSessionIds.add(id);
    try {
      await this.store.update((draft) => {
        draft.sessions = draft.sessions.filter((item) => item.id !== id);
      });
      this.changed();
      if (running) this.killTerminal(id);
    } finally {
      this.closingSessionIds.delete(id);
    }
  }

  async reorderSessions(input: ReorderSessionsInput): Promise<void> {
    const snapshot = this.snapshot();
    this.workspace(snapshot, input.workspaceId);
    const expected = new Set(snapshot.sessions.filter((item) => item.workspaceId === input.workspaceId).map((item) => item.id));
    if (input.sessionIds.some((sessionId) => !expected.has(sessionId))) throw new Error("Session order contains a terminal outside this workspace");
    await this.store.update((draft) => {
      const order = new Map(input.sessionIds.map((sessionId, index) => [sessionId, index]));
      const remaining = draft.sessions.filter((item) => item.workspaceId === input.workspaceId && !order.has(item.id)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      for (const session of draft.sessions.filter((item) => item.workspaceId === input.workspaceId)) {
        session.order = order.get(session.id) ?? input.sessionIds.length + remaining.findIndex((item) => item.id === session.id);
      }
    });
    this.changed();
  }

  async markSessionViewed(sessionId: string): Promise<void> {
    await this.store.update((draft) => {
      const session = draft.sessions.find((item) => item.id === sessionId);
      if (session) {
        session.resultUnread = false;
        if (session.activityStatus === "waiting-input") session.activityStatus = "idle";
      }
    });
    this.changed();
  }

  async renameSession(input: RenameSessionInput): Promise<void> {
    const name = input.name.trim();
    const snapshot = this.snapshot();
    const current = snapshot.sessions.find((item) => item.id === input.id);
    if (!current) throw new Error("Terminal session not found");
    await this.store.update((draft) => {
      const session = draft.sessions.find((item) => item.id === input.id);
      if (!session) throw new Error("Terminal session not found");
      session.name = name;
    });
    this.changed();
  }

  private async recordProjectAndCheckout(info: RepositoryInfo, deviceId: string, projectCode: string, requestedName?: string): Promise<{ projectId: string; checkoutId: string }> {
    const projectId = id("proj");
    const checkoutId = id("checkout");
    const projectName = requestedName?.trim() || info.name;
    const unsafe = unsafeProjectName(projectName);
    if (unsafe) throw new Error(unsafe);
    await this.store.update((draft) => {
      this.device(draft, deviceId);
      this.assertProjectPathAvailable(draft, deviceId, info.root);
      this.assertProjectCodeAvailable(draft, projectCode);
      const project: Project = { id: projectId, code: projectCode, name: projectName, repositoryUrl: info.remote, defaultBranch: info.defaultBranch, createdAt: now(), updatedAt: now() };
      draft.projects.push(project);
      draft.checkouts.push({ id: checkoutId, projectId: project.id, deviceId, path: info.root, isGit: info.defaultBranch !== undefined, defaultBranch: info.defaultBranch, createdAt: now() });
    });
    this.changed();
    return { projectId, checkoutId };
  }

  private assertProjectPathAvailable(snapshot: AppSnapshot, deviceId: string, path: string): void {
    if (snapshot.checkouts.some((checkout) => checkout.deviceId === deviceId && posix.resolve(checkout.path) === posix.resolve(path))) {
      throw new Error(`A project at ${path} already exists on this device`);
    }
  }

  private assertProjectCodeAvailable(snapshot: AppSnapshot, code: string, excludeId?: string): void {
    const error = projectCodeError(code, snapshot.projects, excludeId);
    if (error) throw new Error(error);
  }

  private workspaceDeleteRisks(risk: WorkspaceDeleteRisk): string[] {
    const risks: string[] = [];
    if (risk.hasUncommittedChanges) risks.push("uncommitted changes");
    if (risk.hasUntrackedFiles) risks.push("untracked files");
    if (risk.unmergedCommitCount > 0) risks.push(`${risk.unmergedCommitCount} commit${risk.unmergedCommitCount === 1 ? "" : "s"} not merged into the base branch`);
    for (const submodule of risk.submodules ?? []) {
      if (submodule.initialized === false && !submodule.warning) continue;
      if (!submodule.warning && !submodule.hasUncommittedChanges && !submodule.hasUntrackedFiles
        && (submodule.activity === "unchanged" || submodule.unmergedCommitCount === 0)) continue;
      const details = ["will be deleted"];
      if (submodule.hasUncommittedChanges) details.push("uncommitted changes");
      if (submodule.hasUntrackedFiles) details.push("untracked files");
      if (submodule.unmergedCommitCount > 0) details.push(`${submodule.unmergedCommitCount} commit(s) not merged into the submodule version recorded by the base branch`);
      if (submodule.warning) details.push(submodule.warning);
      risks.push(`Submodule “${submodule.path}”: ${details.join("; ")}`);
    }
    return risks;
  }

  private async restoreInterruptedSessions(): Promise<void> {
    const snapshot = this.snapshot();
    for (const session of snapshot.sessions.filter((item) => item.status === "running" && !this.terminals.has(item.id) && item.exitReason === "runtime-stopped")) {
      await this.restoreInterruptedSession(session.id);
    }
  }

  private async restoreInterruptedSession(sessionId: string): Promise<void> {
    const snapshot = this.snapshot();
    const session = snapshot.sessions.find((item) => item.id === sessionId);
    if (!session) return;
    try {
      const workspace = this.workspace(snapshot, session.workspaceId);
      if (workspace.status !== "ready") throw new Error("Workspace is not ready");
      const device = this.device(snapshot, workspace.deviceId);
      const connection = this.connection(snapshot, device.id);
      const restored = { ...session, cwd: session.cwd || workspace.path, activityStatus: device.type === "remote" ? "unknown" as const : session.resultUnread ? "waiting-input" as const : "idle" as const };
      this.startingSessionIds.add(session.id);
      let pid: number;
      try {
        pid = this.spawnTerminal(restored, workspace, device, connection);
      } catch (error) {
        this.startingSessionIds.delete(session.id);
        this.exitsDuringSessionStart.delete(session.id);
        throw error;
      }
      await this.store.update((draft) => {
        const current = draft.sessions.find((item) => item.id === sessionId);
        if (!current) return;
        Object.assign(current, {
          status: "running",
          pid,
          cwd: restored.cwd,
          activityStatus: restored.activityStatus,
          restoredAt: now(),
          restoreError: undefined,
          exitReason: undefined,
          exitCode: undefined
        });
        delete current.exitedAt;
      });
      await this.finishSessionStart(session.id);
    } catch (error) {
      await this.store.update((draft) => {
        const current = draft.sessions.find((item) => item.id === sessionId);
        if (!current) return;
        Object.assign(current, {
          status: "restore-failed",
          pid: undefined,
          activityStatus: undefined,
          exitReason: "restore-failed",
          restoreError: this.message(error),
          exitedAt: now()
        });
      });
    }
    this.changed();
  }

  private nextSessionName(snapshot: AppSnapshot, workspaceId: string): string {
    const sessions = snapshot.sessions.filter((item) => item.workspaceId === workspaceId);
    const names = new Set(sessions.map((item) => item.name));
    let number = sessions.length + 1;
    while (names.has(`Terminal ${number}`)) number += 1;
    return `Terminal ${number}`;
  }

  private nextSessionOrder(snapshot: AppSnapshot, workspaceId: string): number {
    const orders = [...snapshot.sessions, ...snapshot.browserTabs, ...snapshot.filePreviewTabs].filter((item) => item.workspaceId === workspaceId).map((item) => item.order ?? 0);
    return orders.length ? Math.max(...orders) + 1 : 0;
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
    this.changed();
  }

  private handleTerminalExit(event: TerminalExitEvent): void {
    this.codexDocuments?.closeTerminal(event.sessionId);
    this.terminalPrograms.delete(event.sessionId);
    for (const [key, item] of this.runningCodex) {
      if (item.terminalId === event.sessionId) this.runningCodex.delete(key);
    }
    if (this.startingSessionIds.has(event.sessionId)) {
      this.exitsDuringSessionStart.set(event.sessionId, event);
      return;
    }
    void this.markSessionExited(event.sessionId, event.exitCode);
  }

  private async finishSessionStart(sessionId: string): Promise<void> {
    this.startingSessionIds.delete(sessionId);
    const earlyExit = this.exitsDuringSessionStart.get(sessionId);
    if (!earlyExit) return;
    this.exitsDuringSessionStart.delete(sessionId);
    await this.markSessionExited(sessionId, earlyExit.exitCode);
  }

  private async markSessionExited(sessionId: string, exitCode?: number): Promise<void> {
    if (this.closingSessionIds.has(sessionId)) return;
    await this.store.update((draft) => {
      const session = draft.sessions.find((item) => item.id === sessionId);
      if (session) Object.assign(session, {
        status: "exited",
        exitedAt: now(),
        pid: undefined,
        activityStatus: undefined,
        exitReason: "process-exit",
        exitCode,
        resultUnread: exitCode === 0
      });
    });
    this.changed();
  }

  private git(snapshot: AppSnapshot, device: Device): WorkspaceGitRuntime { return this.gitRuntimeFactory(device, this.connection(snapshot, device.id)); }
  private directory(snapshot: AppSnapshot, device: Device): WorkspaceDirectoryRuntime {
    return this.directoryRuntimeFactory(device, this.connection(snapshot, device.id));
  }
  private project(snapshot: AppSnapshot, projectId: string): Project {
    const value = snapshot.projects.find((item) => item.id === projectId);
    if (!value) throw new Error("Project not found");
    return value;
  }
  private device(snapshot: AppSnapshot, deviceId: string): Device {
    const value = snapshot.devices.find((item) => item.id === deviceId);
    if (!value) throw new Error("Device not found");
    return value;
  }
  private connection(snapshot: AppSnapshot, deviceId: string): DeviceConnection {
    const value = snapshot.connections.find((item) => item.deviceId === deviceId);
    if (!value) throw new Error("Device connection is not configured");
    return value;
  }
  private workThread(snapshot: AppSnapshot, workThreadId: string): WorkThread {
    const value = snapshot.workThreads.find((item) => item.id === workThreadId);
    if (!value) throw new Error("Work thread not found");
    return value;
  }
  private workspace(snapshot: AppSnapshot, workspaceId: string): Workspace {
    const value = snapshot.workspaces.find((item) => item.id === workspaceId);
    if (!value) throw new Error("Workspace not found");
    return value;
  }
  private assertThreadActive(snapshot: AppSnapshot, threadId: string): void {
    this.assertThreadNotFinishing(threadId);
    if (this.changingThreadIds.has(threadId)) throw new Error("Wait for the work thread state change to finish.");
    const thread = this.workThread(snapshot, threadId);
    if (thread.status === "planned") throw new Error("Start this planned work thread before starting new work.");
    if (thread.status !== "active") throw new Error(thread.status === "pending" ? "Continue this pending work thread before starting new work." : "Reopen this finished work thread before starting new work.");
  }

  private assertThreadNotStarting(threadId: string): void {
    if (this.threadStarts.get(threadId)) throw new Error("Wait for workspace or terminal initialization to finish.");
  }

  private async withThreadStart<T>(threadId: string | undefined, operation: () => Promise<T>): Promise<T> {
    if (!threadId) return operation();
    this.assertThreadActive(this.snapshot(), threadId);
    this.threadStarts.set(threadId, (this.threadStarts.get(threadId) ?? 0) + 1);
    try { return await operation(); }
    finally {
      const remaining = (this.threadStarts.get(threadId) ?? 1) - 1;
      if (remaining) this.threadStarts.set(threadId, remaining);
      else this.threadStarts.delete(threadId);
    }
  }

  private assertThreadNotFinishing(threadId: string): void {
    if (this.finishingThreadIds.has(threadId)) throw new Error("Work thread finish is in progress. Wait for it to complete.");
  }

  private assertThreadNotCreating(threadId: string): void {
    if (this.store.snapshot().workThreads.find(t => t.id === threadId)?.provisioning) throw new Error("Complete or discard remaining workspace setup first.");
    if (this.workThreadCreation.isCreatingThread(threadId)) throw new Error("Wait for workspace creation to finish before changing this work thread.");
  }

  private changed(): void { this.emit("changed"); }
  private message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
}
