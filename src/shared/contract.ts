import type { FinishWorkThreadInput, WorkThreadFinishInspection, WorkspaceDeleteInspection } from "./work-thread-finish";
import { MAX_WORK_THREAD_FINISH_NOTE_LENGTH } from "./work-thread-finish";
import type { WorkspaceChangeRecord } from "./workspace-changes";
import type { WorkThreadCreation, WorkThreadCreationInput } from "./work-thread-creation";
import type { WorkspaceShortcut } from "./workspace-shortcuts";
import type { CreateWorkspaceMergeRequestInput, WorkspaceMergeRequest, WorkspaceMergeRequestResult, WorkspaceMergeRequestOperation } from "./merge-request";
import type { GitHostingConnection, SaveGitHostingConnectionInput, BindGitHostingConnectionInput } from "./git-hosting";
export { saveGitHostingConnectionSchema, bindGitHostingConnectionSchema } from "./git-hosting";
import { z } from "zod";
import { projectCodeSchema } from "./project-code";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "./app-settings";
export { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "./app-settings";
import { normalizeBrowserUrl } from "./browser-url";
import { isWorkspaceLinkPath } from "./workspace-links";
import type {
  FilePreviewTab, FilePreviewState, WorkspaceFileInput, WorkspaceFileLocation, NavigateFilePreviewInput, NativePaneSnapshotInput,
  SshTunnelRuntime,
  CreateTodoInput, UpdateTodoInput, TodoTarget,
  BrowserTab, BrowserState, CreateBrowserInput, NavigateBrowserInput, ReorderWorkspaceTabsInput, BrowserLayoutInput,
  AddProjectInput,
  AddRemoteDeviceInput,
  SetDeviceCodexRecordingInput,
  ResumeCodexSessionInput,
  AppSnapshot,
  AppSettings,
  BrowseDirectoryInput,
  CreateSessionInput,
  CreateSessionResult,
  CreateWorkThreadInput,
  CreateWorkspaceInput,
  WorkspaceLinkInput,
  WorkspaceLinkCandidate,
  DirectoryListing,
  SaveTerminalPresetInput,
  DeleteTerminalPresetInput,
  ReorderSessionsInput,
  RenameSessionInput,
  RenameWorkspaceInput,
  RenameWorkThreadInput,
  SetWorkThreadPinnedInput,
  SetWorkspacePinnedInput,
  SetWorkThreadTypeInput,
  ReorderWorkThreadsInput,
  SaveWorkThreadDocumentInput,
  SetupProjectInput,
  TerminalOutput,
  TerminalReplay,
  TerminalProcessInspection, InspectTerminalActivityInput,
  UpdateProjectInput,
  UpdateRemoteDeviceInput
} from "./domain";

export const channels = {
  nativePaneSnapshot: "native-pane:snapshot",
  setWorkThreadType: "work-thread:set-type",
  browseWorkspaceFiles: "workspace:files-browse",
  openFilePreview: "preview:open",
  navigateFilePreview: "preview:navigate",
  closeFilePreview: "preview:close",
  refreshFilePreview: "preview:refresh",
  downloadFilePreview: "preview:download",
  filePreviewLayout: "preview:layout",
  filePreviewStates: "preview:states",
  filePreviewStateChanged: "preview:state-changed",
  filePreviewCreated: "preview:created",
  tunnelStatuses: "device:tunnel-statuses",
  tunnelsChanged: "device:tunnels-changed",
  createTodo: "todo:create",
  updateTodo: "todo:update",
  deleteTodo: "todo:delete",
  writeClipboard: "clipboard:write-text",
  workspaceShortcut: "workspace:shortcut",
  setWorkspaceShortcutCount: "workspace:shortcut-count",
  createBrowser: "browser:create",
  navigateBrowser: "browser:navigate",
  closeBrowser: "browser:close",
  browserCommand: "browser:command",
  browserLayout: "browser:layout",
  browserStates: "browser:states",
  browserStateChanged: "browser:state-changed",
  browserCreated: "browser:created",
  reorderWorkspaceTabs: "workspace:reorder-tabs",
  snapshot: "app:snapshot",
  saveSettings: "app:save-settings",
  finishDocumentClose: "window:finish-document-close",
  openDocumentLink: "document:open-link",
  selectDirectory: "dialog:select-directory",
  browseDirectory: "directory:browse",
  addDevice: "device:add",
  setDeviceCodexRecording: "device:codex-recording",
  updateDevice: "device:update",
  deleteDevice: "device:delete",
  pingDevices: "device:ping-all",
  addProject: "project:add",
  updateProject: "project:update",
  deleteProject: "project:delete",
  setupProject: "project:setup",
  createWorkThread: "work-thread:create",
  submitWorkThreadCreation: "work-thread:creation-submit",
  workThreadCreation: "work-thread:creation-state",
  discardWorkThreadCreation: "work-thread:creation-discard",
  workThreadCreationChanged: "work-thread:creation-changed",
  renameWorkThread: "work-thread:rename",
  setWorkThreadPinned: "work-thread:set-pinned",
  setWorkspacePinned: "workspace:set-pinned",
  reorderWorkThreads: "work-thread:reorder",
  saveWorkThreadDocument: "work-thread:save-document",
  archiveWorkThread: "work-thread:archive",
  inspectWorkThreadFinish: "work-thread:finish-inspect",
  finishWorkThread: "work-thread:finish",
  restoreWorkThread: "work-thread:restore",
  deleteWorkThread: "work-thread:delete",
  createWorkspace: "workspace:create",
  listWorkspaceLinkCandidates: "workspace:list-link-candidates",
  renameWorkspace: "workspace:rename",
  deleteWorkspace: "workspace:delete",
  inspectWorkspaceDeletion: "workspace:inspect-deletion",
  exportWorkspaceChanges: "workspace:export-changes",
  openWorkspaceInVSCode: "workspace:open-in-vscode",
  openWorkspaceTmuxInIterm: "workspace:open-tmux-in-iterm",
  inspectWorkspaceMergeRequest: "workspace:merge-request-inspect",
  createWorkspaceMergeRequest: "workspace:merge-request-create",
  workspaceMergeRequestOperation: "workspace:merge-request-operation",
  workspaceMergeRequestChanged: "workspace:merge-request-changed",
  gitHostingConnections: "hosting:list",
  saveGitHostingConnection: "hosting:save",
  verifyGitHostingConnection: "hosting:verify",
  removeGitHostingConnection: "hosting:remove",
  bindGitHostingConnection: "hosting:bind",
  gitHostingChanged: "hosting:changed",
  createSession: "session:create",
  inspectTerminalActivity: "session:inspect-activity",
  resumeCodexSession: "codex:resume-session",
  saveTerminalPreset: "device:save-terminal-preset",
  deleteTerminalPreset: "device:delete-terminal-preset",
  setFocusMode: "window:set-focus-mode",
  resumeSession: "session:resume",
  reorderSessions: "session:reorder",
  markSessionViewed: "session:mark-viewed",
  attachSession: "session:attach",
  writeSession: "session:write",
  resizeSession: "session:resize",
  killSession: "session:kill",
  renameSession: "session:rename",
  terminalOutput: "session:output",
  dataChanged: "app:data-changed",
  menuAction: "menu:action"
} as const;

export const sshTunnelSchema = z.object({
  direction: z.enum(["local-to-remote", "remote-to-local"]),
  sourcePort: z.number().int().min(1).max(65535),
  destinationHost: z.string().trim().min(1).max(255),
  destinationPort: z.number().int().min(1).max(65535)
}).strict();

export const addRemoteDeviceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  host: z.string().trim().min(1).max(255),
  user: z.string().trim().min(1).max(80),
  port: z.number().int().min(1).max(65535).optional(),
  tunnels: z.array(sshTunnelSchema).max(32).optional(),
  codexRecordingEnabled: z.boolean().optional()
}).superRefine((input, context) => {
  const bindings = new Set<string>();
  input.tunnels?.forEach((tunnel, index) => {
    const binding = `${tunnel.direction}:${tunnel.sourcePort}`;
    if (bindings.has(binding)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Tunnel source ports must be unique within each direction",
        path: ["tunnels", index, "sourcePort"]
      });
    }
    bindings.add(binding);
  });
});

export const setDeviceCodexRecordingSchema = z.object({ deviceId: z.string().min(1), enabled: z.boolean() }).strict();

export const updateRemoteDeviceSchema = z.intersection(
  addRemoteDeviceSchema,
  z.object({ id: z.string().min(1) })
);

export const projectNameSchema = z.string()
  .trim()
  .min(1)
  .max(80)
  .refine((value) => value !== "." && value !== "..", "Project name cannot be . or ..")
  .refine((value) => !/[\\/]/.test(value), "Project name cannot contain path separators");

export const addProjectSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("import"), deviceId: z.string().min(1), path: z.string().trim().min(1), projectCode: projectCodeSchema, projectName: projectNameSchema.optional() }).strict(),
  z.object({
    mode: z.literal("clone"),
    deviceId: z.string().min(1),
    repositoryUrl: z.string().trim().min(1),
    parentDirectory: z.string().trim().min(1),
    projectName: projectNameSchema.optional(),
    projectCode: projectCodeSchema
  }).strict()
]);

export const setupProjectSchema = z.discriminatedUnion("mode", [
  z.object({
    projectId: z.string().min(1),
    deviceId: z.string().min(1),
    mode: z.literal("import"),
    path: z.string().trim().min(1)
  }).strict(),
  z.object({
    projectId: z.string().min(1),
    deviceId: z.string().min(1),
    mode: z.literal("clone"),
    parentDirectory: z.string().trim().min(1)
  }).strict()
]);

export const updateProjectSchema = z.object({
  id: z.string().min(1),
  name: projectNameSchema,
  code: projectCodeSchema
}).strict();

export const browseDirectorySchema = z.object({
  deviceId: z.string().min(1),
  path: z.string().trim().optional()
}).strict();

export const createWorkThreadSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(["work", "life"]).optional(),
  content: z.string().max(MAX_WORK_THREAD_DOCUMENT_LENGTH).optional()
}).strict();

export const finishWorkThreadSchema = z.object({
  id: z.string().min(1),
  workspaceIds: z.array(z.string().min(1)),
  forceWorkspaceIds: z.array(z.string().min(1)),
  outcome: z.enum(["completed", "cancelled"]).default("completed"),
  note: z.string().max(MAX_WORK_THREAD_FINISH_NOTE_LENGTH).default("")
}).strict().refine((input) => new Set(input.workspaceIds).size === input.workspaceIds.length &&
  new Set(input.forceWorkspaceIds).size === input.forceWorkspaceIds.length &&
  input.forceWorkspaceIds.every((id) => input.workspaceIds.includes(id)), {
  message: "Workspace IDs must be unique and force approvals must belong to the confirmed workspaces"
});

export const appSettingsSchema = z.object({
  workThreadTemplate: z.string().max(MAX_WORK_THREAD_DOCUMENT_LENGTH),
  workThreadReminderDays: z.number().int().positive().safe(),
  workThreadStrongReminderDays: z.number().int().positive().safe()
}).strict().refine((settings) => settings.workThreadStrongReminderDays > settings.workThreadReminderDays, {
  message: "The stronger reminder must start after the first reminder",
  path: ["workThreadStrongReminderDays"]
});

export const todoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, "Use a valid calendar date");
const todoTitleSchema = z.string().trim().min(1).max(500);
export const todoTargetSchema = z.object({ workThreadId: z.string().min(1).optional(), id: z.string().min(1) }).strict();
export const createTodoSchema = z.object({ workThreadId: z.string().min(1).optional(), type: z.enum(["work", "life"]).optional(), title: todoTitleSchema, date: todoDateSchema }).strict()
  .refine((input) => input.workThreadId === undefined || input.type === undefined, "Type is only used for standalone TODOs");
export const updateTodoSchema = todoTargetSchema.extend({ title: todoTitleSchema.optional(), date: todoDateSchema.optional(), completed: z.boolean().optional() })
  .refine((input) => input.title !== undefined || input.date !== undefined || input.completed !== undefined, "Provide a TODO change");

export const renameWorkThreadSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(80)
}).strict();

export const documentLinkSchema = z.string().url().refine((url) => {
  try { return ["http:", "https:", "mailto:"].includes(new URL(url).protocol); }
  catch { return false; }
}, "Unsupported document link");

export const saveWorkThreadDocumentSchema = z.object({
  id: z.string().min(1),
  content: z.string().max(MAX_WORK_THREAD_DOCUMENT_LENGTH)
}).strict();

export const reorderWorkThreadsSchema = z.object({
  id: z.string().min(1),
  targetId: z.string().min(1),
  placement: z.enum(["before", "after"])
}).strict();

export const setWorkspacePinnedSchema = z.object({
  id: z.string().min(1),
  pinned: z.boolean()
}).strict();

export const setWorkThreadPinnedSchema = z.object({
  id: z.string().min(1),
  pinned: z.boolean()
}).strict();

export const setWorkThreadTypeSchema = z.object({
  id: z.string().min(1),
  type: z.enum(["work", "life"])
}).strict();

/** Workspace names become worktree directory and branch segments, so they stay path-safe. */
export const workspaceNameSchema = z.string().trim().min(1).max(80).regex(/^[a-zA-Z0-9._-]+$/);

const createWorkspaceBaseSchema = {
  workThreadId: z.string().min(1).optional(),
  projectId: z.string().min(1),
  deviceId: z.string().min(1),
  name: workspaceNameSchema
};

export const createWorkspaceSchema = z.discriminatedUnion("kind", [
  z.object({ ...createWorkspaceBaseSchema, kind: z.literal("main") }).strict(),
  z.object({
    ...createWorkspaceBaseSchema,
    kind: z.literal("worktree"),
    baseBranch: z.string().trim().min(1).max(255),
    linkPaths: z.array(z.string().refine(isWorkspaceLinkPath, "Invalid checkout-relative link path")).max(256)
      .refine((paths) => new Set(paths).size === paths.length, "Link paths must be unique").optional()
  }).strict()
]);

export const workThreadCreationSchema = createWorkThreadSchema.extend({
  operationId: z.string().min(1).max(100),
  workspaces: z.array(z.object({
    entryId: z.string().min(1).max(100),
    configuration: z.discriminatedUnion("kind", [
      createWorkspaceSchema.options[0].omit({ workThreadId: true }),
      createWorkspaceSchema.options[1].omit({ workThreadId: true })
    ])
  }).strict()).min(1).max(100)
}).strict().refine((input) => new Set(input.workspaces.map((item) => item.entryId)).size === input.workspaces.length, {
  message: "Workspace entry IDs must be unique"
});

export const workspaceLinkInputSchema = z.object({
  projectId: z.string().min(1),
  deviceId: z.string().min(1)
}).strict();

export const renameWorkspaceSchema = z.object({
  id: z.string().min(1),
  name: workspaceNameSchema
}).strict();

export const createWorkspaceMergeRequestSchema = z.object({
  workspaceId: z.string().min(1),
  context: z.object({
    branch: z.string().min(1).max(255),
    targetBranch: z.string().min(1).max(255),
    remoteUrl: z.string().min(1).max(8192),
    provider: z.enum(["github", "gitlab"]),
    headCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
    connectionId: z.string().min(1),
    connectionVersion: z.string().min(1),
    repository: z.string().min(1).max(2048),
    defaultTitle: z.string(),
    hasUncommittedChanges: z.boolean(),
    remote: z.object({ host: z.string(), hostname: z.string(), path: z.string(), transport: z.enum(["ssh", "http", "https"]), suggestedBaseUrl: z.string(), suggestedProvider: z.enum(["github", "gitlab"]) }).strict()
  }).strict(),
  title: z.string().trim().min(1).max(255),
  description: z.string().max(60000)
}).strict();

export const resumeCodexSessionSchema = z.object({
  workThreadId: z.string().min(1),
  projectId: z.string().min(1),
  deviceId: z.string().min(1),
  codexSessionId: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,159}$/)
}).strict();

export const createSessionSchema = z.object({
  workspaceId: z.string().min(1),
  name: z.string().trim().min(1).max(80).optional(),
  kind: z.literal("shell").optional(),
  terminalPresetId: z.string().min(1).optional()
}).strict().refine((input) => !input.terminalPresetId || !input.kind || input.kind === "shell", "Custom terminals must use a shell");

export const saveTerminalPresetSchema = z.object({
  deviceId: z.string().min(1),
  id: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(80),
  path: z.string().trim().min(1).max(4096).refine((path) => !/[\u0000\r\n]/.test(path), "Invalid directory path")
}).strict();

export const deleteTerminalPresetSchema = z.object({
  deviceId: z.string().min(1),
  id: z.string().min(1)
}).strict();

export const renameSessionSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(80)
}).strict();

export const inspectTerminalActivitySchema = z.object({ scope: z.enum(["local", "remote"]) }).strict();

export const reorderSessionsSchema = z.object({
  workspaceId: z.string().min(1),
  sessionIds: z.array(z.string().min(1)).min(1)
}).strict();

const browserUrlSchema = z.string().max(8192).transform((value, context) => {
  try { return normalizeBrowserUrl(value); }
  catch (error) { context.addIssue({ code: z.ZodIssueCode.custom, message: (error as Error).message }); return z.NEVER; }
});
export const createBrowserSchema = z.object({ workspaceId: z.string().min(1), url: browserUrlSchema.optional() }).strict();
export const navigateBrowserSchema = z.object({ id: z.string().min(1), url: browserUrlSchema }).strict();
export const reorderWorkspaceTabsSchema = z.object({ workspaceId: z.string().min(1), tabIds: z.array(z.string().min(1)).max(4096).refine((ids) => new Set(ids).size === ids.length, "Tab IDs must be unique") }).strict();
export const browserLayoutSchema = z.object({ id: z.string().min(1).nullable(), bounds: z.object({
  x: z.number().finite().min(0).max(32768), y: z.number().finite().min(0).max(32768),
  width: z.number().finite().min(0).max(32768), height: z.number().finite().min(0).max(32768)
}).strict() }).strict();
export const browserCommandSchema = z.object({ id: z.string().min(1), command: z.enum(["back", "forward", "reload"]) }).strict();
export const nativePaneSnapshotSchema = z.object({ id: z.string().min(1), kind: z.enum(["browser", "preview"]) }).strict();
export const workspaceFileInputSchema = z.object({
  workspaceId: z.string().min(1),
  path: z.string().max(8192).refine((path) => !path.includes("\0"), "Invalid file path")
}).strict();
export const navigateFilePreviewSchema = z.object({ id: z.string().min(1), path: workspaceFileInputSchema.shape.path }).strict();

export type MenuAction = "settings" | "new-work-thread" | "new-workspace" | "add-project" | "add-device" | "new-terminal" | "close-tab" | "reload-tab";

export interface DesktopBridge {
  inspectTerminalActivity(input: InspectTerminalActivityInput): Promise<TerminalProcessInspection[]>;
  nativePaneSnapshot(input: NativePaneSnapshotInput): Promise<string | null>;
  setDeviceCodexRecording(input: SetDeviceCodexRecordingInput): Promise<void>;
  browseWorkspaceFiles(input: WorkspaceFileInput): Promise<WorkspaceFileLocation>;
  openFilePreview(input: WorkspaceFileInput): Promise<FilePreviewTab>;
  navigateFilePreview(input: NavigateFilePreviewInput): Promise<FilePreviewTab>;
  closeFilePreview(id: string): Promise<void>;
  refreshFilePreview(id: string): Promise<void>;
  downloadFilePreview(id: string): Promise<boolean>;
  filePreviewLayout(input: BrowserLayoutInput): Promise<void>;
  filePreviewStates(): Promise<FilePreviewState[]>;
  onFilePreviewStateChanged(listener: (state: FilePreviewState) => void): () => void;
  onFilePreviewCreated(listener: (tab: FilePreviewTab) => void): () => void;
  tunnelStatuses(): Promise<SshTunnelRuntime[]>;
  onTunnelsChanged(listener: () => void): () => void;
  createTodo(input: CreateTodoInput): Promise<void>;
  updateTodo(input: UpdateTodoInput): Promise<void>;
  deleteTodo(input: TodoTarget): Promise<void>;
  writeClipboard(text: string): Promise<void>;
  setWorkspaceShortcutCount(count: number): void;
  onWorkspaceShortcut(listener: (shortcut: WorkspaceShortcut) => void): () => void;
  createBrowser(input: CreateBrowserInput): Promise<BrowserTab>;
  navigateBrowser(input: NavigateBrowserInput): Promise<void>;
  closeBrowser(id: string): Promise<void>;
  reorderWorkspaceTabs(input: ReorderWorkspaceTabsInput): Promise<void>;
  browserCommand(input: { id: string; command: "back" | "forward" | "reload" }): Promise<void>;
  browserLayout(input: BrowserLayoutInput): Promise<void>;
  browserStates(): Promise<BrowserState[]>;
  onBrowserStateChanged(listener: (state: BrowserState) => void): () => void;
  onBrowserCreated(listener: (tab: BrowserTab) => void): () => void;
  platform: NodeJS.Platform;
  snapshot(): Promise<AppSnapshot>;
  saveSettings(input: AppSettings): Promise<void>;
  finishDocumentClose(): void;
  openDocumentLink(url: string): Promise<void>;
  selectDirectory(): Promise<string | null>;
  browseDirectory(input: BrowseDirectoryInput): Promise<DirectoryListing>;
  addDevice(input: AddRemoteDeviceInput): Promise<void>;
  updateDevice(input: UpdateRemoteDeviceInput): Promise<void>;
  deleteDevice(id: string): Promise<void>;
  pingDevices(): Promise<AppSnapshot>;
  addProject(input: AddProjectInput): Promise<void>;
  updateProject(input: UpdateProjectInput): Promise<void>;
  deleteProject(id: string): Promise<void>;
  setupProject(input: SetupProjectInput): Promise<void>;
  createWorkThread(input: CreateWorkThreadInput): Promise<string>;
  submitWorkThreadCreation(input: WorkThreadCreationInput): Promise<WorkThreadCreation>;
  workThreadCreation(): Promise<WorkThreadCreation | null>;
  discardWorkThreadCreation(operationId: string): Promise<void>;
  onWorkThreadCreationChanged(listener: (state: WorkThreadCreation | null) => void): () => void;
  renameWorkThread(input: RenameWorkThreadInput): Promise<void>;
  saveWorkThreadDocument(input: SaveWorkThreadDocumentInput): Promise<void>;
  setWorkThreadPinned(input: SetWorkThreadPinnedInput): Promise<void>;
  setWorkspacePinned(input: SetWorkspacePinnedInput): Promise<void>;
  setWorkThreadType(input: SetWorkThreadTypeInput): Promise<void>;
  reorderWorkThreads(input: ReorderWorkThreadsInput): Promise<void>;
  inspectWorkThreadFinish(id: string): Promise<WorkThreadFinishInspection>;
  finishWorkThread(input: FinishWorkThreadInput): Promise<void>;
  archiveWorkThread(id: string): Promise<void>;
  restoreWorkThread(id: string): Promise<void>;
  deleteWorkThread(id: string): Promise<void>;
  createWorkspace(input: CreateWorkspaceInput): Promise<string>;
  listWorkspaceLinkCandidates(input: WorkspaceLinkInput): Promise<WorkspaceLinkCandidate[]>;
  renameWorkspace(input: RenameWorkspaceInput): Promise<void>;
  inspectWorkspaceDeletion(id: string): Promise<WorkspaceDeleteInspection>;
  deleteWorkspace(id: string, force?: boolean): Promise<WorkspaceChangeRecord>;
  exportWorkspaceChanges(markdown: string): Promise<boolean>;
  openWorkspaceInVSCode(id: string): Promise<void>;
  openWorkspaceTmuxInIterm(id: string): Promise<void>;
  inspectWorkspaceMergeRequest(id: string): Promise<WorkspaceMergeRequest>;
  createWorkspaceMergeRequest(input: CreateWorkspaceMergeRequestInput): Promise<WorkspaceMergeRequestResult>;
  workspaceMergeRequestOperation(id: string): Promise<WorkspaceMergeRequestOperation | null>;
  onWorkspaceMergeRequestChanged(listener: (operation: WorkspaceMergeRequestOperation) => void): () => void;
  gitHostingConnections(): Promise<GitHostingConnection[]>;
  saveGitHostingConnection(input: SaveGitHostingConnectionInput): Promise<GitHostingConnection>;
  verifyGitHostingConnection(id: string): Promise<void>;
  removeGitHostingConnection(id: string): Promise<void>;
  bindGitHostingConnection(input: BindGitHostingConnectionInput): Promise<void>;
  onGitHostingChanged(listener: () => void): () => void;
  createSession(input: CreateSessionInput): Promise<CreateSessionResult>;
  resumeCodexSession(input: ResumeCodexSessionInput): Promise<CreateSessionResult>;
  saveTerminalPreset(input: SaveTerminalPresetInput): Promise<void>;
  deleteTerminalPreset(input: DeleteTerminalPresetInput): Promise<void>;
  setFocusMode(enabled: boolean): void;
  resumeSession(id: string): Promise<void>;
  reorderSessions(input: ReorderSessionsInput): Promise<void>;
  markSessionViewed(id: string): Promise<void>;
  attachSession(id: string): Promise<TerminalReplay>;
  writeSession(id: string, data: string): void;
  resizeSession(id: string, cols: number, rows: number): void;
  killSession(id: string, force?: boolean): Promise<void>;
  renameSession(input: RenameSessionInput): Promise<void>;
  onTerminalOutput(listener: (event: TerminalOutput) => void): () => void;
  onDataChanged(listener: () => void): () => void;
  onMenuAction(listener: (action: MenuAction) => void): () => void;
}

declare global {
  interface Window { desktop: DesktopBridge; }
}
