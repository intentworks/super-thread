import type { CommitTrackingGap, ThreadCommit, WeeklyArchive } from "./thread-archive";
import type { BundledPluginStatus } from "./plugins/contract";
import type { ThreadEnvironment, InsertBefore, Provisioning } from "./thread-environment";
import type { WorkThreadPlan } from "./work-thread-plan";
import { defaultAppSettings } from "./app-settings";
import type { WorkspaceGitBaseline, WorkspaceChangeRecord } from "./workspace-changes";
import type { WorkThreadCompletion } from "./work-thread-finish";

export type DeviceStatus = "online" | "offline" | "unknown";
export type DeviceInitializationStep = "windows-terminal" | "connection" | "terminal" | "git-hook" | "skill" | "mcp";
export type DeviceInitialization =
  | { deviceId: string; status: "initializing"; step: DeviceInitializationStep }
  | { deviceId: string; status: "failed"; step: DeviceInitializationStep; error: string }
  | { deviceId: string; status: "ready"; gitTrackingWarning?: string };
export type GitTrackingSetupAction = "check" | "retry" | "skip";
export type WorkThreadStatus = "planned" | "active" | "pending" | "finished";
export type WorkspaceStatus = "creating" | "ready" | "error";
export type WorkspaceKind = "main" | "worktree";
export type SessionStatus = "running" | "exited" | "restore-failed";
export type ManagedSessionKind = "shell";
export type SessionKind = ManagedSessionKind;
export type SessionActivityStatus = "idle" | "busy" | "waiting-input" | "unknown";
export type SessionExitReason = "process-exit" | "user-closed" | "runtime-stopped" | "restore-failed";

export const CURRENT_SCHEMA_VERSION = 23;

export interface AppSettings {
  workThreadTemplate: string;
  workThreadReminderDays: number;
  workThreadStrongReminderDays: number;
}

export interface Todo {
  id: string;
  title: string;
  /** Optional planned completion date in the user's calendar (YYYY-MM-DD). */
  date?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface CreateTodoInput { workThreadId?: string; title: string; date?: string; }
export interface TodoTarget { workThreadId?: string; id: string; }
export interface UpdateTodoInput extends TodoTarget { title?: string; date?: string | null; completed?: boolean; }

export const workThreadColors = ["red", "orange", "yellow", "green", "blue", "purple"] as const;
export type WorkThreadColor = typeof workThreadColors[number];

export interface SetWorkThreadColorInput {
  id: string;
  color: WorkThreadColor | null;
}

export interface SetWorkThreadAutonomyInput {
  id: string;
  enabled: boolean;
  workspaceId: string;
  dailyTime: string;
  timeZone: string;
}

export interface WorkThread {
  id: string;
  name: string;
  status: WorkThreadStatus;
  ongoing?: boolean;
  plan?: WorkThreadPlan;
  autonomousExecution?: {
    enabled: boolean;
    workspaceId: string;
    dailyTime: string;
    timeZone: string;
  };
  environment?: ThreadEnvironment;
  provisioning?: Provisioning;
  pinned: boolean;
  sidebarOrder?: number;
  color?: WorkThreadColor;
  document?: string;
  documentRevision?: number;
  documentUpdatedAt?: string;
  documentWeek?: string;
  weeklyArchives?: WeeklyArchive[];
  archivedWeeks?: string[];
  mainCommits?: ThreadCommit[];
  commitTrackingGaps?: CommitTrackingGap[];
  lastFinishCommitKeys?: string[];
  supersededMainCommitKeys?: string[];
  todos?: Todo[];
  /** Projects retained after successful workspace deletion, including Finish. */
  projectIds?: string[];
  workspaceChanges?: WorkspaceChangeRecord[];
  codexSessions?: CodexSessionRecord[];
  unlinkedCodexSessions?: CodexSessionIdentity[];
  /** Last successful Finish; legacy archived threads may have no outcome. */
  completion?: WorkThreadCompletion;
  /** Settled active time; optional only for legacy inputs. */
  elapsedMs?: number;
  activeSince?: string;
  lastPending?: { startedAt: string; endedAt?: string; note: string };
  finishedAt?: string;
  finishedAtEstimated?: boolean;
  timingUnknown?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PendingWorkThreadInput { id: string; note?: string; plan?: WorkThreadPlan; }

export interface Project {
  id: string;
  code: string;
  name: string;
  repositoryUrl?: string;
  defaultBranch?: string;
  /** Optional comparison target for Changes, independent of worktree creation. */
  baseBranch?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Device {
  id: string;
  name: string;
  type: "local" | "remote";
  status: DeviceStatus;
  createdAt: string;
  agentSettings?: import("./plugins/agent-settings").AgentSettingsInput[];
  terminalPresets?: TerminalPreset[];
  /** Missing on existing devices means recording is disabled. */
  codexRecordingEnabled?: boolean;
  codexRecordingSetup?: { status: "installed" | "error"; message: string };
}

/** Observed Codex conversations, independent of the lifetime of their PTYs. */
export interface CodexSessionRecord {
  codexSessionId: string;
  projectId: string;
  projectName: string;
  projectCode: string;
  deviceId: string;
  deviceName: string;
  workspaceId: string;
  workspaceName: string;
  terminalId: string;
  cwd: string;
  title?: string;
  titleSource?: "prompt";
  sessionTitle?: string;
  firstSeenAt: string;
  lastSeenAt: string;
  /** Local calendar dates observed by the recorder. */
  activityDays?: string[];
}

export interface SetDeviceCodexRecordingInput { deviceId: string; enabled: boolean; }

/** Current CLI attachments only; never written to the domain store. */
export interface RunningCodexSession {
  /** Current idle interval confirmed by Codex for context paste. */
  idleVersion?: string;
  runId: string;
  terminalId: string;
  codexSessionId: string;
  cwd: string;
  title?: string;
  sessionTitle?: string;
  lastSeenAt: string;
}

/** Fresh process-tree observations; never persisted with terminal sessions. */
export interface TerminalProcessInspection { sessionId: string; programs: string[]; error?: string; }
export interface TerminalCloseInspection { running: string[]; unchecked: string[]; }
export interface InspectTerminalActivityInput { scope: "local" | "remote"; }

export type CodexSessionIdentity = Pick<CodexSessionRecord, "projectId" | "deviceId" | "codexSessionId">;

export interface CodexSessionLinkInput extends CodexSessionIdentity {
  workThreadId: string;
}

/** Reusable shell launch configuration owned by a device. */
export interface TerminalPreset {
  id: string;
  name: string;
  path: string;
}

export interface SaveTerminalPresetInput {
  deviceId: string;
  id?: string;
  name: string;
  path: string;
}

export interface DeleteTerminalPresetInput {
  deviceId: string;
  id: string;
}

export type SshTunnelDirection = "local-to-remote" | "remote-to-local";

export interface SshTunnelConfig {
  direction: SshTunnelDirection;
  sourcePort: number;
  destinationHost: string;
  destinationPort: number;
}

/** Live forwarding state; never persisted with device configuration. */
export interface SshTunnelRuntime {
  deviceId: string;
  tunnel: SshTunnelConfig;
  managed?: "codex-document";
  status: "connecting" | "active" | "retrying" | "paused";
  error?: string;
  retryAt?: number;
}

export interface DeviceConnection {
  deviceId: string;
  transport: "local" | "ssh";
  config: { host?: string; user?: string; port?: number; tunnels?: SshTunnelConfig[]; auth?: "ssh-config" | "password" | "private-key"; identityFile?: string; credentialId?: string };
}

export interface ProjectCheckout {
  id: string;
  projectId: string;
  deviceId: string;
  path: string;
  /** Absent in legacy snapshots, whose checkouts were always Git repositories. */
  isGit?: boolean;
  defaultBranch?: string;
  createdAt: string;
}

export interface DirectoryEntry {
  name: string;
  path: string;
}

export interface DirectoryListing {
  deviceId: string;
  path: string;
  parentPath: string | null;
  entries: DirectoryEntry[];
}

export interface Workspace {
  id: string;
  /** Missing in older snapshots means unpinned. */
  pinned?: boolean;
  name: string;
  workThreadId?: string;
  projectId: string;
  deviceId: string;
  checkoutId: string;
  /** Missing only in snapshots created before schema version 6; treated as worktree. */
  kind?: WorkspaceKind;
  path: string;
  branch: string;
  baseBranch: string;
  gitBaseline?: WorkspaceGitBaseline;
  changesBaseline?: { baseBranch: string; baseline: WorkspaceGitBaseline };
  /** Durable deletion evidence, retained until forward cleanup completes (including standalone workspaces). */
  deletion?: WorkspaceChangeRecord;
  /** Legacy snapshot metadata; no runtime integration. */
  tmuxSessionName?: string;
  status: WorkspaceStatus;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface Session {
  id: string;
  workspaceId: string;
  name: string;
  status: SessionStatus;
  kind?: SessionKind;
  /** Agent plugin that owns this terminal, when it is an Agent Terminal. */
  agentId?: string;
  agentPluginId?: string;
  order?: number;
  shell: string;
  pid?: number;
  cwd?: string;
  activityStatus?: SessionActivityStatus;
  exitReason?: SessionExitReason;
  exitCode?: number;
  restoreError?: string;
  /** Legacy recovery reference only; never queried or automatically resumed. */
  codexConversationId?: string;
  resultUnread?: boolean;
  /** Legacy field retained only for persisted-data migration. */
  codexResultUnread?: boolean;
  restoredAt?: string;
  createdAt: string;
  exitedAt?: string;
}

export interface BrowserTab {
  id: string;
  workspaceId: string;
  url: string;
  title: string;
  order: number;
  createdAt: string;
  updatedAt: string;
}

export interface BrowserDownload {
  id: string;
  name: string;
  status: "downloading" | "completed" | "failed" | "cancelled";
  received: number;
  total: number;
}

export interface BrowserState {
  id: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
}

export type PreviewFileType = "pdf" | "html" | "markdown";
export interface PluginTab { id: string; workspaceId: string; pluginId: string; order: number; }
export interface WorkspaceFileInput { workspaceId: string; path: string; }
export type WorkspaceFileFilter = "all" | "preview" | "markdown";
export interface BrowseWorkspaceFilesInput extends WorkspaceFileInput { filter?: WorkspaceFileFilter; }
export interface WorkspaceFileEntry {
  name: string;
  path: string;
  kind: "directory" | "file";
  fileType?: PreviewFileType;
  bytes?: number;
}
export type WorkspaceFileLocation = WorkspaceFileEntry & { entries?: WorkspaceFileEntry[]; parentPath?: string | null };

export interface CreateBrowserInput { workspaceId: string; url?: string; }
export interface NavigateBrowserInput { id: string; url: string; }
export interface ReorderWorkspaceTabsInput { workspaceId: string; tabIds: string[]; }
export interface BrowserLayoutInput {
  id: string | null;
  bounds: { x: number; y: number; width: number; height: number };
}

export interface AppSnapshot {
  taskBoards?: import("./tasks").TaskBoard[];
  deviceInitializations?: DeviceInitialization[];
  runningCodexSessions?: RunningCodexSession[];
  terminalPrograms?: TerminalProcessInspection[];
  schemaVersion: number;
  settings: AppSettings;
  workThreads: WorkThread[];
  standaloneTodos: Todo[];
  projects: Project[];
  devices: Device[];
  connections: DeviceConnection[];
  checkouts: ProjectCheckout[];
  workspaces: Workspace[];
  sessions: Session[];
  browserTabs: BrowserTab[];
  pluginTabs?: PluginTab[];
  bundledPlugins?: Record<string, BundledPluginStatus>;
}

export const emptySnapshot = (): AppSnapshot => ({
  schemaVersion: CURRENT_SCHEMA_VERSION,
  settings: defaultAppSettings(),
  workThreads: [],
  standaloneTodos: [],
  projects: [],
  devices: [],
  connections: [],
  checkouts: [],
  workspaces: [],
  browserTabs: [],
  pluginTabs: [],
  sessions: []
});

export interface CreateWorkThreadInput {
  environment?: ThreadEnvironment;
  insertBefore?: InsertBefore;
  /** Omitted starts immediately. Null saves a standalone plan. */
  plan?: WorkThreadPlan | null;
  name: string;
  content?: string;
  ongoing?: boolean;
}

export interface RenameWorkThreadInput {
  id: string;
  name: string;
}

export interface SaveWorkThreadDocumentInput {
  id: string;
  content: string;
  baseRevision: number;
}

export interface WorkThreadDocumentVersion {
  content: string;
  revision: number;
}

export type SaveWorkThreadDocumentResult = WorkThreadDocumentVersion & { status: "saved" | "conflict" };

export interface ReorderWorkThreadsInput {
  id: string;
  targetId: string;
  placement: "before" | "after";
}

export interface SetWorkspacePinnedInput {
  id: string;
  pinned: boolean;
}

export interface SetWorkThreadPinnedInput {
  id: string;
  pinned: boolean;
}

export interface AddRemoteDeviceInput {
  name: string;
  host: string;
  user?: string;
  auth?: "ssh-config" | "password" | "private-key";
  identityFile?: string;
  password?: string;
  keyPassphrase?: string;
  port?: number;
  tunnels?: SshTunnelConfig[];
  codexRecordingEnabled?: boolean;
}

export interface UpdateRemoteDeviceInput extends AddRemoteDeviceInput {
  id: string;
}

export type AddProjectInput =
  | { mode: "import"; deviceId: string; path: string; projectCode: string; projectName?: string }
  | { mode: "clone"; deviceId: string; repositoryUrl: string; parentDirectory: string; projectCode: string; projectName?: string };

export type SetupProjectInput =
  | { projectId: string; deviceId: string; mode: "import"; path: string }
  | { projectId: string; deviceId: string; mode: "clone"; parentDirectory: string };

export interface UpdateProjectInput {
  baseBranch?: string;
  id: string;
  name: string;
  code: string;
}

export interface BrowseDirectoryInput {
  deviceId: string;
  path?: string;
}

interface CreateWorkspaceBaseInput {
  workThreadId?: string;
  projectId: string;
  deviceId: string;
  name: string;
}

export type CreateWorkspaceInput =
  | (CreateWorkspaceBaseInput & { kind: "main" })
  | (CreateWorkspaceBaseInput & { kind: "worktree"; baseBranch: string; linkPaths?: string[] });

export interface WorkspaceLinkInput { projectId: string; deviceId: string; }
export interface WorkspaceLinkCandidate { path: string; kind: "file" | "directory"; }

/** Renames a workspace for display only; path and branch stay unchanged. */
export interface RenameWorkspaceInput {
  id: string;
  name: string;
}

export interface CreateSessionInput {
  workspaceId: string;
  name?: string;
  kind?: ManagedSessionKind;
  terminalPresetId?: string;
  agentId?: string;
}

export interface RenameSessionInput {
  id: string;
  name: string;
}

export interface ReorderSessionsInput {
  workspaceId: string;
  sessionIds: string[];
}

export interface CreateSessionResult {
  session: Session;
}

export interface TerminalOutput {
  sessionId: string;
  data: string;
  sequence: number;
}

export interface TerminalReplay {
  data: string;
  sequence: number;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}
