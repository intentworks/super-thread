import type { WeeklyCommitsInput } from "../../shared/contract";
import { localCalendarWeek, type WeeklyCommitHistory } from "../../shared/weekly-review";
import { archivedWeekCommits, appendArchive, archiveMarkdown } from "./thread-archive";
import { activeOnWeek, trackingGapInWeek, type ThreadCommit, type WeeklyArchive } from "../../shared/thread-archive";
import { customAgentOwner, type AgentSettingsInput } from "../../shared/plugins/agent-settings";
import { DeviceService, type DeviceTunnelRuntime, type WorkspaceDirectoryRuntime } from "./device-service";
export type { DeviceTunnelRuntime, WorkspaceDirectoryRuntime } from "./device-service";
import { TerminalSessionService, type AgentLaunch } from "./terminal-session-service";
import { WorkThreadLifecycleService } from "./work-thread-lifecycle-service";
import { ProjectService } from "./project-service";
import { ThreadContentService } from "./thread-content-service";
import { removeWorkspaceTabs, WorkspaceTabService } from "./workspace-tab-service";
import { WorkspacePublishingService } from "./workspace-publishing-service";
import { errorMessage, id, now, requireConnection, requireDevice, requireProject, requireWorkspace, requireWorkThread } from "./records";
import { projectBaseBranchSchema, appSettingsSchema, setWorkspacePinnedSchema, type AgentThreadChange } from "../../shared/contract";
import type { ConfigureThread } from "../../shared/thread-environment";
import type { SetWorkThreadPlanInput } from "../../shared/work-thread-plan";
import type { FinishWorkThreadInput, ReportFinishProgress, WorkspaceCleanupStep, WorkspaceDeleteInspection } from "../../shared/work-thread-finish";
import type { RepositoryCommits, WorkspaceGitBaseline, WorkspaceChangeRecord, WorkspaceChangeInspection, WorkspaceDeletionRecovery } from "../../shared/workspace-changes";
import type { CreateWorkspaceMergeRequestInput } from "../../shared/merge-request";
import type { SaveGitHostingConnectionInput, BindGitHostingConnectionInput } from "../../shared/git-hosting";
import type { GitHostingService } from "./git-hosting-service";
import { MergeRequestRuntime } from "../runtime/merge-request-runtime";
import { WorkThreadCreationCoordinator } from "./work-thread-creation";
import { WorkspaceFileRuntime } from "../runtime/workspace-file-runtime";
import type { BrowseWorkspaceFilesInput, WorkspaceFileLocation } from "../../shared/domain";
import type { CreateBrowserInput, NavigateBrowserInput, ReorderWorkspaceTabsInput } from "../../shared/domain";
import { EventEmitter } from "node:events";
import { posix } from "node:path";
import type {
  CreateTodoInput, UpdateTodoInput, TodoTarget,
  AddProjectInput,
  AddRemoteDeviceInput, GitTrackingSetupAction,
  SetDeviceCodexRecordingInput,
  AppSnapshot,
  InspectTerminalActivityInput,
  AppSettings,
  BrowseDirectoryInput,
  CreateSessionInput,
  CodexSessionLinkInput,
  CreateWorkThreadInput,
  PendingWorkThreadInput,
  CreateWorkspaceInput,
  WorkspaceLinkInput,
  WorkspaceLinkCandidate,
  Device,
  DeviceConnection,
  SaveTerminalPresetInput,
  DeleteTerminalPresetInput,
  ReorderSessionsInput,
  RenameSessionInput,
  RenameWorkspaceInput,
  RenameWorkThreadInput,
  SetWorkThreadPinnedInput,
  SetWorkThreadColorInput,
  SetWorkThreadAutonomyInput,
  SetWorkspacePinnedInput,
  ReorderWorkThreadsInput,
  SaveWorkThreadDocumentInput,
  SetupProjectInput,
  UpdateProjectInput,
  UpdateRemoteDeviceInput,
  Workspace
} from "../../shared/domain";
import { JsonStore } from "../persistence/json-store";
import type { SshCredentialStore } from "../persistence/ssh-credential-store";
import { DeviceCommandRunner, type CommandRunner } from "../runtime/command-runner";
import { DirectoryRuntime } from "../runtime/directory-runtime";
import { GitRuntime, type RepositoryInfo, type WorkspaceDeleteRisk, type WorktreeRemovalState } from "../runtime/git-runtime";
export type { WorkspaceDeleteRisk } from "../runtime/git-runtime";
import { SshTunnelSupervisor } from "../runtime/ssh-tunnel-supervisor";
import { TerminalRuntime } from "../runtime/terminal-runtime";
import type { CodexDeviceInstaller, CodexRecordingEvent } from "../runtime/codex-recording";
import { SuperThreadMcp, type CodexWorkThreadScope } from "../runtime/superthread-mcp";
import type { WindowsTerminalService } from "./windows-terminal-service";

function changesTarget(snapshot: AppSnapshot, workspace: Workspace) {
  const configured = snapshot.projects.find(project => project.id === workspace.projectId)?.baseBranch;
  const original = workspace.baseBranch || "HEAD";
  const base = projectBaseBranchSchema.parse(configured ?? "") || original;
  const override = base !== original;
  const baseline = !override ? workspace.gitBaseline :
    workspace.changesBaseline?.baseBranch === base ? workspace.changesBaseline.baseline : undefined;
  return { base, baseline, override };
}

export interface WorkspaceGitRuntime {
  inspect(repositoryPath: string): Promise<RepositoryInfo>;
  clone(repositoryUrl: string, parentDirectory: string): Promise<RepositoryInfo>;
  createWorktree(checkoutPath: string, projectCode: string, workspaceName: string, baseBranch: string): Promise<{ path: string; branch: string }>;
  listWorkspaceLinkCandidates(checkoutPath: string): Promise<WorkspaceLinkCandidate[]>;
  linkWorktreePaths(checkoutPath: string, workspacePath: string, paths: string[]): Promise<void>;
  hasGitMetadata?(path: string): Promise<boolean>;
  captureWorkspaceBaseline?(workspacePath: string): Promise<WorkspaceGitBaseline>;
  weeklyCommits?(path: string, start: number, end: number, baseBranch?: string, baseline?: WorkspaceGitBaseline): Promise<WeeklyCommitHistory>;
  inspectBranchCommits?(path: string, base: string, refresh: boolean, previous?: string, baseline?: WorkspaceGitBaseline): Promise<RepositoryCommits | null>;
  inspectWorkspaceChanges?(workspacePath: string, baseBranch: string, baseline?: WorkspaceGitBaseline): Promise<WorkspaceChangeInspection>;
  inspectWorkspaceDeleteRisk(checkoutPath: string, workspacePath: string, branch: string, baseBranch: string, baseline?: WorkspaceGitBaseline): Promise<WorkspaceDeleteRisk>;
  deleteWorktree(checkoutPath: string, workspacePath: string, branch: string, force: boolean): Promise<void>;
  inspectWorktreeRemoval?(checkoutPath: string, workspacePath: string, branch: string): Promise<WorktreeRemovalState>;
  countMissingWorktreeUnmergedCommits?(checkoutPath: string, branch: string, baseBranch: string): Promise<number>;
  resumeWorktreeDeletion?(checkoutPath: string, workspacePath: string, branch: string, expectedRecovery?: WorkspaceDeletionRecovery): Promise<void>;
}

type GitRuntimeFactory = (device: Device, connection: DeviceConnection) => WorkspaceGitRuntime;
type DirectoryRuntimeFactory = (device: Device, connection: DeviceConnection) => WorkspaceDirectoryRuntime;
type CommandRunnerFactory = (connection: DeviceConnection) => CommandRunner;

export class WorkspaceService extends EventEmitter {
  private readonly projects: ProjectService;
  private readonly content: ThreadContentService;
  private readonly tabs: WorkspaceTabService;
  private readonly publishing: WorkspacePublishingService;
  readonly workThreadCreation = new WorkThreadCreationCoordinator(this, (state) => this.emit("work-thread-creation-changed", state));
  private readonly deletingWorkspaceIds = new Set<string>();
  setMemoryReader(reader: {lookup(...args: Parameters<import("./assistant").Assistant["lookup"]>): unknown}) {
    if (this.superThreadMcp) this.superThreadMcp.memory = (thread, sessions, input) => {
      const { workspaces, sessions: records } = this.store.snapshot();
      const projects = sessions.map(id => {
        const session = records.find(s => s.id === id);
        return workspaces.find(w => w.id === session?.workspaceId && w.workThreadId === thread)?.projectId;
      });
      if (!projects.length || projects.includes(undefined)) return [];
      return reader.lookup(thread, new Set(projects).size === 1 ? projects[0] : undefined, input);
    };
  }
  private readonly superThreadMcp?: SuperThreadMcp;
  private mcpStartup?: Promise<void>;
  private readonly devices: DeviceService;
  private readonly sessions: TerminalSessionService;
  private readonly threads: WorkThreadLifecycleService;
  private readonly weeklyRollovers = new Map<string, Promise<void>>();

  constructor(
    private readonly store: JsonStore,
    terminals = new TerminalRuntime(),
    private readonly gitRuntimeFactory: GitRuntimeFactory = (device, connection) => new GitRuntime(device, connection),
    directoryRuntimeFactory: DirectoryRuntimeFactory = (device, connection) => new DirectoryRuntime(device, connection),
    tunnels: DeviceTunnelRuntime = new SshTunnelSupervisor(),
    commandRunnerFactory: CommandRunnerFactory = (connection) => new DeviceCommandRunner(connection),
    codexInstaller?: CodexDeviceInstaller,
    gitHosting?: GitHostingService,
    sshCredentials?: SshCredentialStore,
    enableSuperThreadMcp = false,
    private readonly windowsTerminal?: WindowsTerminalService
  ) {
    super();
    const changed = () => this.changed();
    const isDeletingWorkspace = (workspaceId: string) => this.deletingWorkspaceIds.has(workspaceId);
    this.threads = new WorkThreadLifecycleService(store, {
      isDeletingWorkspace,
      isCreatingThread: id => this.workThreadCreation.isCreatingThread(id),
      assertWorkspaceNotPublishing: workspace => this.publishing.assertWorkspaceNotPublishing(workspace),
      inspectWorkspaceDelete: (snapshot, workspace) => this.inspectWorkspaceDelete(snapshot, workspace),
      deleteWorkspaceForFinish: async (id, force, report) => { await this.deleteWorkspaceOnce(id, force, report); },
      createWorkspace: (input, id) => this.createWorkspace(input, id),
      runner: commandRunnerFactory, changed
    });
    const assertThreadActive = (snapshot: AppSnapshot, threadId: string) => this.threads.assertThreadActive(snapshot, threadId);
    this.projects = new ProjectService(store, gitRuntimeFactory, changed);
    this.content = new ThreadContentService(store, changed);
    this.tabs = new WorkspaceTabService(store, assertThreadActive, changed);
    this.publishing = new WorkspacePublishingService({
      snapshot: () => store.snapshot(),
      runtime: connection => new MergeRequestRuntime(commandRunnerFactory(connection)),
      hosting: gitHosting,
      assertCanPublish: (snapshot, workspace) => {
        if (workspace.workThreadId) assertThreadActive(snapshot, workspace.workThreadId);
        if (this.deletingWorkspaceIds.has(workspace.id)) throw new Error("Workspace deletion is already in progress.");
      },
      hostingChanged: () => this.emit("git-hosting-changed"),
      operationChanged: operation => this.emit("workspace-merge-request-changed", operation)
    });
    if (enableSuperThreadMcp) this.superThreadMcp = new SuperThreadMcp({
      read: threadId => this.content.readDocument(threadId),
      edit: (threadId, baseRevision, edit, authorized) => this.content.editDocument(threadId, baseRevision, edit, authorized),
      listWorkThreads: (afterId) => this.listOpenWorkThreads(afterId),
      createPlannedThreads: (scope, input, authorized) => this.createPlannedWorkThreads(scope, input, authorized)
    });
    this.devices = new DeviceService(store, {
      tunnels, directory: directoryRuntimeFactory, runner: commandRunnerFactory,
      codexInstaller, credentials: sshCredentials, documentPort: () => this.superThreadMcp?.port,
      prepareWindowsTerminal: windowsTerminal && (() => windowsTerminal.prepare()),
      usesPowerShell: windowsTerminal?.usesPowerShell,
      prepareGitTracking: this.superThreadMcp ? connection => terminals.prepareGitTracking(connection) : undefined,
      prepareTerminal: this.superThreadMcp ? connection => terminals.prepareDevice(connection) : undefined,
      startMcp: this.superThreadMcp ? () => this.startSuperThreadMcp() : undefined,
      tunnelsChanged: () => this.emit("tunnels-changed"), changed
    });
    this.sessions = new TerminalSessionService(store, terminals, {
      threads: this.threads, mcp: this.superThreadMcp, isDeletingWorkspace,
      documentPort: device => this.devices.documentPort(device),
      usesPowerShell: windowsTerminal?.usesPowerShell,
      gitTrackingEnabled: Boolean(this.superThreadMcp),
      initializeDevice: this.superThreadMcp ? deviceId => this.devices.initializeDevice(deviceId) : undefined,
      browseDirectory: input => this.devices.browseDirectory(input),
      checkAgent: async (deviceId, command) => { await this.devices.runCommand(deviceId, command); },
      output: event => this.emit("terminal-output", event), changed
    });
  }

  async initialize(): Promise<void> {
    await this.store.load();
    await this.store.update((draft) => {
      this.threads.reconcile(draft);
      this.devices.reconcile(draft);
      this.sessions.reconcile(draft);
    });
    await this.startSuperThreadMcp().catch((error) => console.error("Could not start SuperThread MCP", error));
    if (!this.windowsTerminal) await this.startDevices();
  }

  initializeWindowsDevice(): Promise<void> {
    if (!this.windowsTerminal) return Promise.reject(new Error("Windows setup unavailable"));
    const local = this.store.snapshot().devices.find(device => device.type === "local")!;
    return this.windowsTerminal.start(() => this.devices.initializeDevice(local.id).then(() => this.startDevices()));
  }

  private async startDevices() {
    await this.devices.start();
    await this.sessions.restoreInterruptedSessions();
  }

  setAgentResolver(resolve: (id: string, deviceId: string) => Promise<AgentLaunch | undefined>): void {
    this.sessions.setAgentResolver(resolve);
  }

  async removeCustomAgent(deviceId: string, agentId: string): Promise<void> {
    await this.store.update(draft => {
      const device = requireDevice(draft, deviceId);
      device.agentSettings = device.agentSettings?.filter(item => item.agentId !== agentId || item.pluginId !== customAgentOwner);
    });
  }

  async saveAgent(deviceId: string, settings: AgentSettingsInput): Promise<void> {
    await this.store.update(draft => {
      const device = requireDevice(draft, deviceId);
      if (settings.name && device.agentSettings?.some(item => item.agentId !== settings.agentId &&
        item.name?.toLowerCase() === settings.name?.toLowerCase())) throw new Error("This Agent name is already in use.");
      device.agentSettings = [...(device.agentSettings ?? []).filter(item =>
        item.agentId !== settings.agentId || item.pluginId !== settings.pluginId), settings];
    });
  }

  runDeviceCommand(deviceId: string, command: string, progress?: import("../runtime/command-runner").CommandProgress): Promise<string> {
    return this.devices.runCommand(deviceId, command, progress);
  }

  private startSuperThreadMcp(): Promise<void> {
    if (!this.superThreadMcp) return Promise.resolve();
    return this.mcpStartup ??= this.superThreadMcp.start().catch(error => {
      this.mcpStartup = undefined;
      throw error;
    });
  }

  shutdown(): void {
    this.devices.shutdown();
    this.superThreadMcp?.stop();
  }

  snapshot(): AppSnapshot {
    const snapshot = this.store.snapshot();
    const workThreads = snapshot.workThreads.map(({ weeklyArchives, ...thread }) => ({
      ...thread, ...(weeklyArchives?.length ? { archivedWeeks: weeklyArchives.map(archive => archive.week) } : {})
    }));
    return { ...snapshot, workThreads, ...this.sessions.runtimeState(snapshot.sessions), deviceInitializations: this.devices.initializationStates(snapshot) };
  }

  async initializeDevice(deviceId: string, action?: GitTrackingSetupAction): Promise<void> {
    await this.devices.initializeDevice(deviceId, action);
    if (action !== "skip") return;
    await this.store.update(draft => {
      const device = requireDevice(draft, deviceId);
      for (const thread of draft.workThreads) {
        if (!draft.workspaces.some(workspace => workspace.workThreadId === thread.id && workspace.deviceId === deviceId &&
            workspace.kind === "main" && draft.checkouts.find(checkout => checkout.id === workspace.checkoutId)?.isGit !== false)) continue;
        const gaps = thread.commitTrackingGaps ??= [];
        if (!gaps.some(gap => gap.deviceId === deviceId && !gap.endedAt)) {
          gaps.push({ deviceId, deviceName: device.name, startedAt: now() });
        }
      }
    });
    this.changed();
  }

  async initializeWorkspaceDevice(workspaceId: string, action?: GitTrackingSetupAction): Promise<void> {
    const workspace = requireWorkspace(this.store.snapshot(), workspaceId);
    if (workspace.status !== "ready" || workspace.deletion || this.deletingWorkspaceIds.has(workspaceId)) {
      throw new Error("Workspace is unavailable");
    }
    await this.initializeDevice(workspace.deviceId, action);
    await this.sessions.restoreInterruptedSessions(workspaceId);
  }

  // Preserve the IPC and native runtime entry points while each service owns its business rules.
  addProject(input: AddProjectInput) { return this.projects.addProject(input); }
  updateProject(input: UpdateProjectInput) { return this.projects.updateProject(input); }
  deleteProject(projectId: string) { return this.projects.deleteProject(projectId); }
  setupProject(input: SetupProjectInput) { return this.projects.setupProject(input); }

  rememberSelection(input: import("../../shared/contract").RememberSelection) {
    const { id, workspaceId, baseRevision, kind, text } = input;
    const source = requireWorkspace(this.store.snapshot(), workspaceId);
    const name = source.name.replace(/[\r\n]/g, " ").replace(/[\\\x60*_[\]<>]/g, "\\$&");
    const markdown = "### " + kind + "\n\n" + text.trim() + "\n\n_From " + name + " · " + now() + "_";
    return this.content.editDocument(id, baseRevision, { kind:"append", markdown }, () => {
      this.threads.assertThreadNotFinishing(id);
      const latest = this.store.snapshot();
      const thread = requireWorkThread(latest, id);
      const workspace = requireWorkspace(latest, workspaceId);
      return thread.status !== "finished" && workspace.workThreadId === id && workspace.name === source.name &&
        workspace.status === "ready" && !workspace.deletion;
    });
  }

  saveWorkThreadDocument(input: SaveWorkThreadDocumentInput) { return this.content.saveWorkThreadDocument(input); }
  createTodo(input: CreateTodoInput) { return this.content.createTodo(input); }
  updateTodo(input: UpdateTodoInput) { return this.content.updateTodo(input); }
  deleteTodo(input: TodoTarget) { return this.content.deleteTodo(input); }

  assertCanOpenWorkspaceTab(snapshot: AppSnapshot, workspaceId: string) {
    this.tabs.assertCanOpen(snapshot, workspaceId);
    if (requireWorkspace(snapshot, workspaceId).deletion || this.deletingWorkspaceIds.has(workspaceId)) {
      throw new Error("Workspace is unavailable");
    }
  }
  createBrowser(input: CreateBrowserInput) { return this.tabs.createBrowser(input); }
  navigateBrowser(input: NavigateBrowserInput) { return this.tabs.navigateBrowser(input); }
  updateBrowserPage(id: string, page: { url?: string; title?: string }) { return this.tabs.updateBrowserPage(id, page); }
  closeBrowser(id: string) { return this.tabs.closeBrowser(id); }
  openPluginTab(workspaceId: string, pluginId: string) { return this.tabs.openPluginTab(workspaceId, pluginId); }
  closePluginTabs(input: { tabId: string } | { pluginId: string }) { return this.tabs.closePluginTabs(input); }
  reorderWorkspaceTabs(input: ReorderWorkspaceTabsInput) { return this.tabs.reorderWorkspaceTabs(input); }
  reorderSessions(input: ReorderSessionsInput) { return this.tabs.reorderSessions(input); }

  inspectWorkspaceMergeRequest(workspaceId: string) { return this.publishing.inspectWorkspaceMergeRequest(workspaceId); }
  gitHostingConnections() { return this.publishing.gitHostingConnections(); }
  saveGitHostingConnection(raw: SaveGitHostingConnectionInput) { return this.publishing.saveGitHostingConnection(raw); }
  verifyGitHostingConnection(id: string) { return this.publishing.verifyGitHostingConnection(id); }
  removeGitHostingConnection(id: string) { return this.publishing.removeGitHostingConnection(id); }
  bindGitHostingConnection(input: BindGitHostingConnectionInput) { return this.publishing.bindGitHostingConnection(input); }
  workspaceMergeRequestOperation(workspaceId: string) { return this.publishing.workspaceMergeRequestOperation(workspaceId); }
  createWorkspaceMergeRequest(raw: CreateWorkspaceMergeRequestInput) { return this.publishing.createWorkspaceMergeRequest(raw); }

  tunnelStatuses() { return this.devices.tunnelStatuses(); }
  addDevice(input: AddRemoteDeviceInput) { return this.devices.addDevice(input); }
  updateDevice(input: UpdateRemoteDeviceInput) { return this.devices.updateDevice(input); }
  async setDeviceCodexRecording(input: SetDeviceCodexRecordingInput) {
    const result = await this.devices.setDeviceCodexRecording(input);
    if (!input.enabled) this.sessions.clearCodexDevice(input.deviceId);
    return result;
  }
  deleteDevice(deviceId: string) { return this.devices.deleteDevice(deviceId); }
  pingDevices() { return this.devices.pingDevices(); }
  browseDirectory(input: BrowseDirectoryInput) { return this.devices.browseDirectory(input); }
  saveTerminalPreset(input: SaveTerminalPresetInput) { return this.devices.saveTerminalPreset(input); }
  deleteTerminalPreset(input: DeleteTerminalPresetInput) { return this.devices.deleteTerminalPreset(input); }
  setWindowOpen(open: boolean) { return this.devices.setWindowOpen(open); }
  suspendTunnels() { return this.devices.suspendTunnels(); }
  reconnectTunnels() { return this.devices.reconnectTunnels(); }

  recordCodexSession(event: CodexRecordingEvent) { return this.sessions.recordCodexSession(event); }
  createSession(input: CreateSessionInput) { return this.sessions.createSession(input); }
  resumeCodexSession(input: import("../../shared/contract").ResumeCodexInput) { return this.sessions.resumeCodexSession(input); }
  unlinkCodexSession(input: CodexSessionLinkInput) { return this.sessions.unlinkCodexSession(input); }
  resumeSession(sessionId: string) { return this.sessions.resumeSession(sessionId); }
  attachSession(id: string) { return this.sessions.attachSession(id); }
  writeSession(id: string, data: string) { return this.sessions.writeSession(id, data); }
  resizeSession(id: string, cols: number, rows: number) { return this.sessions.resizeSession(id, cols, rows); }
  inspectTerminalPrograms(ids?: string[]) { return this.sessions.inspectTerminalPrograms(ids); }
  inspectTerminalActivity(input: InspectTerminalActivityInput) { return this.sessions.inspectTerminalActivity(input); }
  killSession(id: string, force = false) { return this.sessions.killSession(id, force); }
  markSessionViewed(sessionId: string) { return this.sessions.markSessionViewed(sessionId); }
  renameSession(input: RenameSessionInput) { return this.sessions.renameSession(input); }

  configureThread(raw: ConfigureThread) { return this.threads.configureThread(raw); }
  createWorkThread(input: CreateWorkThreadInput, threadId?: string) { return this.threads.createWorkThread(input, threadId); }
  listOpenWorkThreads(afterId = "") { return this.threads.listOpenWorkThreads(afterId); }
  createPlannedWorkThreads(scope: CodexWorkThreadScope | "personal-agent", raw: unknown, authorized: () => boolean) { return this.threads.createPlannedWorkThreads(scope, raw, authorized); }
  renameWorkThread(input: RenameWorkThreadInput) { return this.threads.renameWorkThread(input); }
  reorderWorkThreads(input: ReorderWorkThreadsInput) { return this.threads.reorderWorkThreads(input); }
  setWorkThreadColor(input: SetWorkThreadColorInput) { return this.threads.setWorkThreadColor(input); }
  setWorkThreadAutonomy(input: SetWorkThreadAutonomyInput) { return this.threads.setWorkThreadAutonomy(input); }
  setWorkThreadPinned(input: SetWorkThreadPinnedInput) { return this.threads.setWorkThreadPinned(input); }
  readWeeklyArchive(threadId: string, week: string): string | undefined {
    const thread = requireWorkThread(this.store.snapshot(), threadId);
    if (!thread.ongoing) throw new Error("Weekly Review is available for ongoing work.");
    return thread.weeklyArchives?.find(archive => archive.week === week)?.markdown;
  }

  rotateWeeklyDocument(threadId: string, revision: number): Promise<void> {
    const existing = this.weeklyRollovers.get(threadId);
    if (existing) return existing;
    const operation = this.rotateWeeklyDocumentOnce(threadId, revision).finally(() => this.weeklyRollovers.delete(threadId));
    this.weeklyRollovers.set(threadId, operation);
    return operation;
  }

  private async rotateWeeklyDocumentOnce(threadId: string, revision: number): Promise<void> {
    this.threads.assertThreadNotFinishing(threadId);
    const snapshot = this.store.snapshot();
    const thread = requireWorkThread(snapshot, threadId);
    const current = localCalendarWeek(new Date());
    const first = thread.documentWeek ?? current.firstDay;
    if (!thread.ongoing || thread.status === "finished" || first >= current.firstDay) return;
    const worktrees = snapshot.workspaces.filter(workspace => workspace.workThreadId === threadId &&
      workspace.kind === "worktree" && workspace.status === "ready");
    const liveCommits: ThreadCommit[] = [];
    const warnings: string[] = [];
    for (const workspace of worktrees) {
      const history = await this.inspectBranchCommits(workspace.id, false)
        .catch(error => { throw new Error(`${workspace.name} · ${errorMessage(error)}`); });
      if (!history || history.comparison?.unavailable) {
        throw new Error(`${workspace.name} · ${history?.comparison?.unavailable ?? "Git history is unavailable."}`);
      }
      if (history.warning) warnings.push(`${workspace.name} · ${history.warning}`);
      liveCommits.push(...history.commits.map(commit => ({
        ...commit, branch: history.comparison?.branch ?? history.branch ?? workspace.branch,
        projectId: workspace.projectId, deviceId: workspace.deviceId,
        projectName: snapshot.projects.find(project => project.id === workspace.projectId)?.name ?? workspace.projectId,
        workspaceId: workspace.id, workspaceName: workspace.name
      })));
    }
    await this.store.update(draft => {
      this.threads.assertThreadNotFinishing(threadId);
      const latest = requireWorkThread(draft, threadId);
      if (!latest.ongoing || latest.status === "finished" || (latest.documentWeek ?? current.firstDay) >= current.firstDay) return;
      if (latest.documentWeek !== thread.documentWeek || (latest.documentRevision ?? 0) !== revision ||
          worktrees.some(workspace => !draft.workspaces.some(item => item.id === workspace.id && item.status === "ready" && !item.deletion))) {
        throw new Error("The document or workspaces changed. Retry to archive the latest version.");
      }
      const archives = latest.weeklyArchives ??= [];
      for (let week = localCalendarWeek(new Date(first + "T12:00:00")); week.start < current.start; week = localCalendarWeek(week.start, 1)) {
        const start = week.firstDay;
        if (archives.some(archive => archive.week === start)) continue;
        const end = localCalendarWeek(week.start, 1).firstDay;
        const content = start === first ? latest.document ?? "" : "";
        const commits = archivedWeekCommits(latest, draft.projects, start, end, liveCommits);
        const hasCodex = latest.codexSessions?.some(record => activeOnWeek(record, start, end).length);
        const hasTrackingGap = latest.commitTrackingGaps?.some(gap => trackingGapInWeek(gap, start, end));
        if (!content.trim() && !commits.length && !hasCodex && !hasTrackingGap) continue;
        const summary = archiveMarkdown(latest, commits, `Weekly Review · ${start}`, { start, end }, warnings);
        const archive: WeeklyArchive = { week: start, commits, markdown: appendArchive(content, summary) };
        archives.push(archive);
      }
      const timestamp = now();
      latest.document = "";
      latest.documentWeek = current.firstDay;
      latest.documentRevision = revision + 1;
      latest.documentUpdatedAt = timestamp;
      latest.updatedAt = timestamp;
    });
    this.changed();
  }

  async weeklyCommits({ workspaceId, start, end }: WeeklyCommitsInput): Promise<WeeklyCommitHistory> {
    const snapshot = this.store.snapshot();
    const workspace = requireWorkspace(snapshot, workspaceId);
    if (!workspace.workThreadId || workspace.status !== "ready" || !workspace.path) throw new Error("Workspace is unavailable");
    const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
    if (checkout?.isGit === false) return { branch: "", commits: [], truncated: false };
    if (workspace.kind === "main") {
      const commits = requireWorkThread(snapshot, workspace.workThreadId).mainCommits ?? [];
      return { branch: workspace.branch, truncated: false, commits: commits.flatMap(commit => {
        if (commit.workspaceId !== workspaceId || !commit.committedAt) return [];
        const time = Date.parse(commit.committedAt);
        return time >= start && time < end ? [{ ...commit, committedAt: commit.committedAt }] : [];
      }) };
    }
    const runtime = this.git(snapshot, requireDevice(snapshot, workspace.deviceId));
    if (!runtime.weeklyCommits) throw new Error("Weekly Git history is unavailable");
    return runtime.weeklyCommits(workspace.path, start, end, workspace.kind === "worktree" ? workspace.baseBranch || "HEAD" : undefined, workspace.gitBaseline);
  }

  async inspectBranchCommits(workspaceId: string, refresh: boolean, previous?: string): Promise<RepositoryCommits | null> {
    const snapshot = this.store.snapshot();
    const workspace = requireWorkspace(snapshot, workspaceId);
    if (workspace.status !== "ready" || !workspace.path) throw new Error("Workspace is not ready");
    if (workspace.kind === "main") return { comparison: { branch: "", base: "", unavailable: "Project directory" }, commits: [] };
    const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
    if (checkout?.isGit === false) return { comparison: { branch: "", base: "", unavailable: "Not a Git repository" }, commits: [] };
    const runtime = this.git(snapshot, requireDevice(snapshot, workspace.deviceId));
    if (!runtime.inspectBranchCommits) throw new Error("Branch comparison unavailable");
    const target = changesTarget(snapshot, workspace);
    const result = await runtime.inspectBranchCommits(workspace.path, target.base, refresh, previous, target.baseline);
    const baseline = result?.startingPoint;
    const previousRange = target.baseline?.lastBranchRange;
    const nextRange = baseline?.lastBranchRange;
    const rangeChanged = JSON.stringify(previousRange) !== JSON.stringify(nextRange);
    if (baseline && (!target.baseline || rangeChanged)) {
      await this.store.update(draft => {
        const current = requireWorkspace(draft, workspace.id);
        const latest = changesTarget(draft, current);
        if (current.path !== workspace.path || current.baseBranch !== workspace.baseBranch || latest.base !== target.base ||
            JSON.stringify(latest.baseline?.lastBranchRange) !== JSON.stringify(previousRange)) return;
        if (target.override) {
          current.changesBaseline = { baseBranch: target.base, baseline: structuredClone(baseline) };
          return;
        }
        const saved = current.gitBaseline ??= structuredClone(baseline);
        if (nextRange) saved.lastBranchRange = nextRange;
      });
    }
    return result;
  }

  inspectWorkThreadFinish(workThreadId: string, report?: ReportFinishProgress) { return this.threads.inspectWorkThreadFinish(workThreadId, report); }
  finishWorkThread(raw: FinishWorkThreadInput, report?: ReportFinishProgress) { return this.threads.finishWorkThread(raw, report); }
  pendingWorkThread(raw: PendingWorkThreadInput) { return this.threads.pendingWorkThread(raw); }
  updateWorkThreadPendingNote(raw: Omit<PendingWorkThreadInput, "plan">) { return this.threads.updateWorkThreadPendingNote(raw); }
  setWorkThreadPlan(raw: SetWorkThreadPlanInput) { return this.threads.setWorkThreadPlan(raw); }
  startWorkThread(workThreadId: string) { return this.threads.startWorkThread(workThreadId); }
  continueWorkThread(workThreadId: string) { return this.threads.continueWorkThread(workThreadId); }
  reopenWorkThread(workThreadId: string) { return this.threads.reopenWorkThread(workThreadId); }
  deleteWorkThread(workThreadId: string, expected?: Extract<AgentThreadChange, {kind: "delete"}>) {
    return this.threads.deleteWorkThread(workThreadId, expected);
  }
  async updateWorkThreadFromAgent(change: Extract<AgentThreadChange, {kind: "update"}>): Promise<void> {
    const result = await this.content.editDocument(change.threadId, change.baseRevision, change.edit, undefined, change);
    if (result.status === "conflict") throw new Error("The work thread changed. Ask for a new preview.");
  }

  async saveSettings(input: AppSettings): Promise<void> {
    const settings = appSettingsSchema.parse(input);
    await this.store.update((draft) => { draft.settings = settings; });
    this.changed();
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
        const runtime = this.git(snapshot, requireDevice(snapshot, workspace.deviceId));
        const previous = workspace.deletion ?? snapshot.workThreads.find((thread) => thread.id === workspace.workThreadId)?.workspaceChanges?.find((record) => record.workspaceId === workspace.id);
        if (runtime.inspectWorktreeRemoval && runtime.resumeWorktreeDeletion) {
          const state = await runtime.inspectWorktreeRemoval(checkout.path, workspace.path, workspace.branch);
          const pending = previous && (previous.outcome === "pending" || previous.outcome === "failed") && previous.workspaceId === workspace.id && !previous.keepsDirectory && previous.path === workspace.path && previous.branch === workspace.branch ? previous : undefined;
          if (state === "missing-with-changed-registration") {
            inspection.recovery = state;
            if (pending?.changes) {
              inspection.changes = pending.changes;
              inspection.checkedAt = pending.checkedAt;
            }
            return inspection;
          }
          if (pending && pending.recovery !== "missing-with-changed-registration" && (state === "missing" || (state === "directory" && pending.recovery !== "missing"))) {
            inspection.recovery = state;
            inspection.changes = pending.changes;
            inspection.checkedAt = pending.checkedAt;
            inspection.risks = [...pending.risks.filter((risk) => !risk.startsWith("Continue previous deletion:")), state === "directory"
              ? "Continue previous deletion: Git information is incomplete. Delete the remaining directory and branch using the saved summary; remaining files cannot be checked for new changes. If permission is denied, remove the directory on its device, then refresh and retry."
              : "Continue previous deletion: the directory is already absent. Keep the saved summary and finish removing any remaining worktree registration, branch and workspace records."];
            return inspection;
          }
          if (state === "missing" && runtime.countMissingWorktreeUnmergedCommits) {
            const unmergedCommitCount = await runtime.countMissingWorktreeUnmergedCommits(checkout.path, workspace.branch, workspace.baseBranch);
            inspection.recovery = state;
            inspection.risks = this.workspaceDeleteRisks({ hasUncommittedChanges: false, hasUntrackedFiles: false, unmergedCommitCount });
            return inspection;
          }
          if (state === "directory") throw new Error("The directory is no longer a registered Git worktree. Review its files before deleting the workspace.");
        }
        const risk = await runtime.inspectWorkspaceDeleteRisk(checkout.path, workspace.path, workspace.branch, workspace.baseBranch, workspace.gitBaseline);
        inspection.risks = this.workspaceDeleteRisks(risk);
        inspection.changes = risk.changes;
        // Keep deletion safety and submodule evidence tied to the original worktree.
        const target = changesTarget(snapshot, workspace);
        if (target.override && risk.changes) {
          const repository = await runtime.inspectBranchCommits?.(workspace.path, target.base, true, undefined, target.baseline);
          if (!repository) throw new Error("Branch comparison unavailable");
          inspection.changes = { ...risk.changes, repository };
        }
      } else {
        inspection.gitSkipped = true;
      }
      if (!workspace.gitBaseline && inspection.changes?.baseline.source === "inferred") await this.persistInferredBaseline(workspace.id, inspection.changes.baseline);
    } catch (error) { inspection.error = errorMessage(error); }
    return inspection;
  }

  async listWorkspaceLinkCandidates(input: WorkspaceLinkInput): Promise<WorkspaceLinkCandidate[]> {
    const snapshot = this.store.snapshot();
    const device = requireDevice(snapshot, input.deviceId);
    requireProject(snapshot, input.projectId);
    const checkout = snapshot.checkouts.find((item) => item.projectId === input.projectId && item.deviceId === input.deviceId);
    if (!checkout) throw new Error("Project is not set up on the selected device");
    if (checkout.isGit === false) throw new Error("Linking worktree files requires a Git repository");
    return this.git(snapshot, device).listWorkspaceLinkCandidates(checkout.path);
  }

  createWorkspace(input: CreateWorkspaceInput, workspaceId = id("ws")): Promise<string> {
    return this.threads.withThreadStart(input.workThreadId, () => this.createWorkspaceOnce(input, workspaceId));
  }

  private async createWorkspaceOnce(input: CreateWorkspaceInput, workspaceId: string): Promise<string> {
    const timestamp = now();
    const snapshot = await this.store.update((draft) => {
      if (input.workThreadId) this.threads.assertThreadNotFinishing(input.workThreadId);
      const thread = input.workThreadId === undefined ? undefined : requireWorkThread(draft, input.workThreadId);
      if (thread) this.threads.assertThreadActive(draft, thread.id);
      const device = requireDevice(draft, input.deviceId);
      const project = requireProject(draft, input.projectId);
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
        await this.createInitialWorkspaceSession(workspaceId);
      } catch (error) {
        await this.removeWorkspaceMetadata(workspaceId);
        throw error;
      }
      return workspaceId;
    }
    const pending = requireWorkspace(snapshot, workspaceId);
    const checkout = snapshot.checkouts.find((item) => item.id === pending.checkoutId)!;
    const project = requireProject(snapshot, pending.projectId);
    const runtime = this.git(snapshot, requireDevice(snapshot, pending.deviceId));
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
            error: `${errorMessage(error)}. Automatic worktree rollback failed: ${errorMessage(rollbackError)}`,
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
    const initialized = this.store.snapshot().sessions.find((item) => item.id === session.id);
    if (initialized?.status !== "running") throw new Error(initialized?.restoreError ?? "The default terminal exited during workspace initialization.");
  }

  private async persistInferredBaseline(workspaceId: string, baseline: WorkspaceGitBaseline): Promise<void> {
    await this.store.update((draft) => { requireWorkspace(draft, workspaceId).gitBaseline ??= structuredClone(baseline); });
    this.changed();
  }

  private async captureWorkspaceBaseline(workspaceId: string, path: string): Promise<void> {
    const snapshot = this.store.snapshot();
    const workspace = requireWorkspace(snapshot, workspaceId);
    const runtime = this.git(snapshot, requireDevice(snapshot, workspace.deviceId));
    if (!runtime.captureWorkspaceBaseline) return;
    let baseline: WorkspaceGitBaseline;
    try { baseline = await runtime.captureWorkspaceBaseline(path); }
    catch { baseline = { source: "unknown", capturedAt: now(), warning: "Could not capture the starting versions" }; }
    await this.store.update((draft) => { requireWorkspace(draft, workspaceId).gitBaseline ??= baseline; });
  }

  /**
   * Renames a workspace for display only. The worktree path and `work/*` branch
   * name were fixed at creation, so renaming keeps every runtime identity intact.
   */
  async renameWorkspace(input: RenameWorkspaceInput): Promise<void> {
    const name = input.name.trim();
    if (!name) throw new Error("Workspace name is required");
    await this.store.update((draft) => {
      const workspace = requireWorkspace(draft, input.id);
      if (name === workspace.name) return;
      if (draft.workspaces.some((item) => item.id !== workspace.id && item.deviceId === workspace.deviceId && item.name === name)) {
        throw new Error(`A workspace named ${name} already exists on ${requireDevice(draft, workspace.deviceId).name}`);
      }
      Object.assign(workspace, { name, updatedAt: now() });
    });
    this.changed();
  }

  async setWorkspacePinned(raw: SetWorkspacePinnedInput): Promise<void> {
    const input = setWorkspacePinnedSchema.parse(raw);
    await this.store.update((draft) => {
      const workspace = requireWorkspace(draft, input.id);
      if (workspace.workThreadId !== undefined) throw new Error("Pin the work thread containing this workspace instead.");
      if (Boolean(workspace.pinned) === input.pinned) return;
      workspace.pinned = input.pinned;
      workspace.updatedAt = now();
    });
    this.changed();
  }

  async inspectWorkspaceDeletion(workspaceId: string): Promise<WorkspaceDeleteInspection> {
    const snapshot = this.store.snapshot();
    return this.inspectWorkspaceDelete(snapshot, requireWorkspace(snapshot, workspaceId));
  }

  async deleteWorkspace(workspaceId: string, force = false): Promise<WorkspaceChangeRecord> {
    const workspace = requireWorkspace(this.store.snapshot(), workspaceId);
    if (workspace.workThreadId) this.threads.assertThreadNotFinishing(workspace.workThreadId);
    if (this.deletingWorkspaceIds.has(workspaceId)) throw new Error("Workspace deletion is already in progress.");
    this.deletingWorkspaceIds.add(workspaceId);
    try {
      if (workspace.workThreadId) await this.threads.stopAutonomyForCleanup(workspace.workThreadId, workspaceId);
      return await this.deleteWorkspaceOnce(workspaceId, force);
    }
    finally { this.deletingWorkspaceIds.delete(workspaceId); }
  }

  private async deleteWorkspaceOnce(workspaceId: string, force: boolean, report?: (step: WorkspaceCleanupStep) => void): Promise<WorkspaceChangeRecord> {
    if (this.store.snapshot().workThreads.some(t => t.provisioning?.currentId === workspaceId && !t.provisioning.error)) throw new Error("Wait for workspace setup.");
    if (this.workThreadCreation.isCreatingWorkspace(workspaceId)) throw new Error("Wait for work thread creation to finish before deleting this workspace.");
    const snapshot = this.store.snapshot();
    const workspace = requireWorkspace(snapshot, workspaceId);
    this.publishing.assertWorkspaceNotPublishing(workspace);
    report?.("recheck");
    const inspection = await this.inspectWorkspaceDelete(snapshot, workspace);
    if (inspection.error) throw new Error(inspection.error);
    if (!force && inspection.risks.length) throw new Error(`Workspace delete blocked: ${inspection.risks.join("; ")}. Confirm force delete to remove the worktree and branch.`);
    const record: WorkspaceChangeRecord = { ...inspection, projectId: workspace.projectId, checkedAt: inspection.checkedAt!, outcome: "pending", updatedAt: now() };
    // Persist the evidence before Git removes the directories and their per-worktree submodule objects.
    report?.("summary");
    if (workspace.kind === "worktree") await this.storeChangeRecord(workspace.workThreadId, record);
    try {
      report?.("terminals");
      this.sessions.stopWorkspaceTerminals(workspaceId);
      if (!inspection.keepsDirectory) {
        const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId)!;
        // Git requires --force for initialized submodules even when the fresh inspection found no deletion risks.
        const gitForce = force || Boolean(inspection.changes?.submodules.some((submodule) => submodule.initialized));
        const runtime = this.git(snapshot, requireDevice(snapshot, workspace.deviceId));
        report?.("worktree");
        if (inspection.recovery) await runtime.resumeWorktreeDeletion!(checkout.path, workspace.path, workspace.branch, inspection.recovery);
        else await runtime.deleteWorktree(checkout.path, workspace.path, workspace.branch, gitForce);
      }
      const completed: WorkspaceChangeRecord = { ...record, outcome: "deleted", updatedAt: now() };
      report?.("metadata");
      await this.removeWorkspaceMetadata(workspaceId, true, workspace.kind === "worktree" ? completed : undefined);
      return completed;
    } catch (error) {
      if (workspace.kind === "worktree") {
        await this.storeChangeRecord(workspace.workThreadId, { ...record, outcome: "failed", error: errorMessage(error), updatedAt: now() });
      }
      throw error;
    }
  }

  private async storeChangeRecord(workThreadId: string | undefined, record: WorkspaceChangeRecord): Promise<void> {
    await this.store.update((draft) => {
      const workspace = draft.workspaces.find((item) => item.id === record.workspaceId);
      if (workspace) workspace.deletion = structuredClone(record);
      if (!workThreadId) return;
      const thread = requireWorkThread(draft, workThreadId);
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
      removeWorkspaceTabs(draft, workspaceId);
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
    const snapshot = this.store.snapshot();
    const workspace = requireWorkspace(snapshot, workspaceId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    return new WorkspaceFileRuntime(workspace.path, requireConnection(snapshot, workspace.deviceId));
  }

  workspaceDownloadScope(workspaceId: string): string {
    const snapshot = this.store.snapshot();
    const workspace = requireWorkspace(snapshot, workspaceId);
    if (workspace.status !== "ready" || workspace.deletion || this.deletingWorkspaceIds.has(workspaceId)) {
      throw new Error("Workspace is unavailable");
    }
    return JSON.stringify([workspace.path, requireConnection(snapshot, workspace.deviceId)]);
  }

  browseWorkspaceFiles(input: BrowseWorkspaceFilesInput, signal?: AbortSignal): Promise<WorkspaceFileLocation> {
    return this.workspaceFiles(input.workspaceId).inspect(input.path, signal, input.filter);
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

  private git(snapshot: AppSnapshot, device: Device): WorkspaceGitRuntime { return this.gitRuntimeFactory(device, requireConnection(snapshot, device.id)); }
  private changed(): void { this.emit("changed"); }
}
