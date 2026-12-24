import type { ConfigureThread } from "./thread-environment";
import type { SetWorkThreadPlanInput, WorkThreadPlan } from "./work-thread-plan";
import type { FinishWorkThreadInput, ReportFinishProgress, WorkThreadFinishInspection, WorkspaceDeleteInspection } from "./work-thread-finish";
import { MAX_WORK_THREAD_FINISH_NOTE_LENGTH } from "./work-thread-finish";
import type { RepositoryCommits, WorkspaceChangeRecord } from "./workspace-changes";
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
  BrowseWorkspaceFilesInput, WorkspaceFileLocation,
  SshTunnelRuntime,
  CreateTodoInput, UpdateTodoInput, TodoTarget,
  BrowserTab, BrowserDownload, BrowserState, CreateBrowserInput, NavigateBrowserInput, ReorderWorkspaceTabsInput, BrowserLayoutInput,
  AddProjectInput,
  AddRemoteDeviceInput,
  SetDeviceCodexRecordingInput,
  CodexSessionLinkInput,
  AppSnapshot,
  AppSettings,
  BrowseDirectoryInput,
  CreateSessionInput,
  CreateSessionResult,
  CreateWorkThreadInput,
  PendingWorkThreadInput,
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
  ReorderWorkThreadsInput,
  SaveWorkThreadDocumentInput,
  SaveWorkThreadDocumentResult,
  SetupProjectInput,
  TerminalOutput,
  TerminalReplay,
  TerminalProcessInspection, TerminalCloseInspection, InspectTerminalActivityInput,
  UpdateProjectInput,
  UpdateRemoteDeviceInput
} from "./domain";

export const agentPreferences = z.object({
  text: z.string().max(8000),
  language: z.enum(["en", "zh"])
});
export type AgentLanguage = z.infer<typeof agentPreferences>["language"];

export const agentRequest = z.discriminatedUnion("action", [
  z.object({ action: z.literal("open"), threadId: z.string().min(1).optional() }),
  z.object({ action: z.literal("captureTodo"), chatId: z.string().uuid(), threadId: z.string().min(1), title: z.string().trim().min(1).max(500) }).strict(),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("installHelp") }),
  z.object({ action: z.literal("reset") }),
  z.object({ action: z.literal("resume"), id: z.string().uuid() }),
  z.object({ action: z.literal("rename"), id: z.string().uuid(), title: z.string().trim().min(1).max(100) }).strict(),
  z.object({ action: z.literal("delete"), id: z.string().uuid() }).strict(),
  agentPreferences.extend({ action: z.literal("preferences") }),
  z.object({ action: z.literal("applyThreadChange"), threadId: z.string().min(1).optional(), id: z.string().uuid() }).strict(),
  z.object({ action: z.literal("apply"), includeTodos: z.boolean().optional(), threadId: z.string().min(1).optional(), id: z.string().uuid(), keys: z.array(z.string().max(64)).min(1).max(20) }),
  z.object({ action: z.literal("send"), threadId: z.string().min(1).optional(), text: z.string().trim().min(1).max(16000) })
]);
export type AgentPhase = "preparing" | "starting" | "connecting" | "thinking" | "writing" | "generating-plan";
export interface AgentProgress {
  answer: string;
  phase: AgentPhase;
}
export type AgentThreadChange = {
  threadId: string;
  threadName: string;
  updatedAt: string;
  baseRevision: number;
} & (
  | { kind: "update"; name?: string; edit?: { kind: "append"; markdown: string } | { kind: "replace"; original: string; markdown: string } }
  | { kind: "delete"; successors: Array<{ id: string; name: string }> }
);
export interface AgentTurn {
  id: string;
  question: string;
  focus?: string;
  answer: string;
  plan?: z.infer<typeof createPlannedWorkThreadsSchema>;
  created?: string[];
  threadChange?: AgentThreadChange;
  threadChangeApplied?: boolean;
}
export interface AgentEntityReference {
  type: "work-thread" | "todo";
  id: string;
  title: string;
  workThreadId?: string;
}
export interface AgentState {
  references?: AgentEntityReference[];
  version: string;
  instructions: string;
  language: AgentLanguage;
  turns: AgentTurn[];
  chatId?: string;
  chats?: {id: string; title: string; updated: number; threadId?: string}[];
}
export const channels = {
  personalAgent: "personal-agent:request",
  agentProgress: "personal-agent:progress",
  browserSnapshot: "browser:snapshot",
  browseWorkspaceFiles: "workspace:files-browse",
  downloadWorkspaceFile: "workspace:file-download",
  cancelWorkspaceFileDownload: "workspace:file-download-cancel",
  workspaceFileDownloadProgress: "workspace:file-download-progress",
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
  browserDownloads: "browser:downloads",
  browserDownloadsChanged: "browser:downloads-changed",
  revealBrowserDownload: "browser:reveal-download",
  browserStates: "browser:states",
  browserStateChanged: "browser:state-changed",
  browserCreated: "browser:created",
  reorderWorkspaceTabs: "workspace:reorder-tabs",
  snapshot: "app:snapshot",
  saveSettings: "app:save-settings",
  finishDocumentClose: "window:finish-document-close",
  openDocumentLink: "document:open-link",
  selectDirectory: "dialog:select-directory",
  selectPrivateKey: "dialog:select-private-key",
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
  configureThread: "work-thread:configure",
  startWorkThread: "work-thread:start",
  setWorkThreadPlan: "work-thread:set-plan",
  pendingWorkThread: "work-thread:pending",
  continueWorkThread: "work-thread:continue",
  updateWorkThreadPendingNote: "work-thread:pending-note",
  inspectBranchCommits: "workspace:branch-commits",
  inspectWorkThreadFinish: "work-thread:finish-inspect",
  workThreadFinishProgress: "work-thread:finish-progress",
  finishWorkThread: "work-thread:finish",
  reopenWorkThread: "work-thread:reopen",
  deleteWorkThread: "work-thread:delete",
  createWorkspace: "workspace:create",
  initializeWorkspaceDevice: "workspace:initialize-device",
  listWorkspaceLinkCandidates: "workspace:list-link-candidates",
  renameWorkspace: "workspace:rename",
  deleteWorkspace: "workspace:delete",
  inspectWorkspaceDeletion: "workspace:inspect-deletion",
  openWorkspaceInVSCode: "workspace:open-in-vscode",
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
  unlinkCodexSession: "codex:unlink-session",
  saveTerminalPreset: "device:save-terminal-preset",
  deleteTerminalPreset: "device:delete-terminal-preset",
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
  menuAction: "menu:action",
  initializeWindowsTerminal: "windows-terminal:initialize"
} as const;

export const sshTunnelSchema = z.object({
  direction: z.enum(["local-to-remote", "remote-to-local"]),
  sourcePort: z.number().int().min(1).max(65535),
  destinationHost: z.string().trim().min(1).max(255),
  destinationPort: z.number().int().min(1).max(65535)
}).strict();

export const addRemoteDeviceSchema = z.object({
  name: z.string().trim().min(1).max(80),
  host: z.string().trim().min(1).max(255).refine((value) => !value.startsWith("-") && !/[\s\x00-\x1f@]/.test(value), "Enter an SSH host or alias without a user or options"),
  user: z.string().trim().max(80).refine((value) => !value.startsWith("-") && !/[\s\x00-\x1f@]/.test(value), "Enter a valid SSH user").optional(),
  auth: z.enum(["ssh-config", "password", "private-key"]).optional(),
  identityFile: z.string().trim().min(1).max(4096).refine((value) => value.startsWith("/") && !/[\x00-\x1f]/.test(value), "Choose a local private key file").optional(),
  password: z.string().min(1).max(16384).refine((value) => !/[\x00\r\n]/.test(value)).optional(),
  keyPassphrase: z.string().min(1).max(16384).refine((value) => !/[\x00\r\n]/.test(value)).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  tunnels: z.array(sshTunnelSchema).max(32).optional(),
  codexRecordingEnabled: z.boolean().optional()
}).superRefine((input, context) => {
  if (input.auth && input.auth !== "ssh-config" && !input.user) context.addIssue({ code: z.ZodIssueCode.custom, path: ["user"], message: "Enter the SSH user for explicit authentication" });
  if (input.auth === "private-key" && !input.identityFile) context.addIssue({ code: z.ZodIssueCode.custom, path: ["identityFile"], message: "Choose a private key file" });
  if (input.password && input.auth !== "password" || input.keyPassphrase && input.auth !== "private-key" || input.identityFile && input.auth !== "private-key") context.addIssue({ code: z.ZodIssueCode.custom, message: "Credentials must match the authentication method" });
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

export const MAX_WORK_THREAD_PENDING_NOTE_LENGTH = 5000;
const workThreadPlanSchema = z.object({
  predecessorId: z.string().trim().min(1),
  mode: z.enum(["manual", "automatic"])
}).strict();
export const setWorkThreadPlanSchema = z.object({
  id: z.string().min(1),
  plan: workThreadPlanSchema.nullable(),
  note: z.string().max(MAX_WORK_THREAD_PENDING_NOTE_LENGTH).optional()
}).strict();
export const pendingNoteSchema = z.object({
  id: z.string().min(1),
  note: z.string().max(MAX_WORK_THREAD_PENDING_NOTE_LENGTH).default("")
}).strict();
export const pendingWorkThreadSchema = pendingNoteSchema.extend({ plan: workThreadPlanSchema.optional() });

export const finishWorkThreadSchema = z.object({
  id: z.string().min(1),
  workspaceIds: z.array(z.string().min(1)),
  forceWorkspaceIds: z.array(z.string().min(1)),
  startThreadIds: z.array(z.string().min(1)).optional(),
  outcome: z.enum(["completed", "cancelled"]).default("completed"),
  note: z.string().max(MAX_WORK_THREAD_FINISH_NOTE_LENGTH).default("")
}).strict().refine((input) => new Set(input.workspaceIds).size === input.workspaceIds.length &&
  new Set(input.forceWorkspaceIds).size === input.forceWorkspaceIds.length &&
  input.forceWorkspaceIds.every((id) => input.workspaceIds.includes(id)), {
  message: "Workspace IDs must be unique and force approvals must belong to the confirmed workspaces"
}).refine((input) => !input.startThreadIds?.length ||
  (input.outcome === "completed" && new Set(input.startThreadIds).size === input.startThreadIds.length), {
  message: "Select each next work thread only once and only when completing the previous thread."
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
export const createTodoSchema = z.object({ workThreadId: z.string().min(1).optional(), title: todoTitleSchema, date: todoDateSchema.optional() }).strict();
export const updateTodoSchema = todoTargetSchema.extend({ title: todoTitleSchema.optional(), date: todoDateSchema.nullish(), completed: z.boolean().optional() })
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
  baseRevision: z.number().int().nonnegative().safe(),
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

const threadDefinition = z.object({
  plan: workThreadPlanSchema.nullable().optional(),
  name: z.string().trim().min(1).max(80),
  content: z.string().max(MAX_WORK_THREAD_DOCUMENT_LENGTH).optional()
}).strict();

const workspaceEntry = z.object({
    entryId: z.string().min(1).max(100),
    configuration: z.discriminatedUnion("kind", [
      createWorkspaceSchema.options[0].omit({ workThreadId: true }),
      createWorkspaceSchema.options[1].omit({ workThreadId: true })
    ])
  }).strict();
const environmentSchema = z.object({
  checkoutIds: z.array(z.string().min(1)),
  workspaces: z.array(workspaceEntry).max(100)
}).strict().refine(value => new Set(value.workspaces.map(item => item.entryId)).size === value.workspaces.length, "Duplicate workspace entry");

export const createWorkThreadSchema = threadDefinition.extend({
  environment: environmentSchema.optional(),
  insertBefore: z.object({
    id: z.string().min(1), expectedStatus: z.enum(["planned", "pending", "active"]),
    mode: z.enum(["manual", "automatic"])
  }).strict().optional()
}).refine(v => (!v.insertBefore || v.plan === null) && (!v.environment || v.plan !== undefined), "Only planned threads support deferred setup");

export const plannedThreadBatchLimits = {
  threads: 20,
  todos: 30,
  content: 16_000,
  keyPattern: "^[a-zA-Z0-9_-]{1,64}$"
};

const plannedThreadKey = z.string().regex(new RegExp(plannedThreadBatchLimits.keyPattern));
const plannedThreadBatchEntry = threadDefinition.pick({ name: true }).extend({
  key: plannedThreadKey.refine((key) => key !== "current", "The key 'current' is reserved for the source thread"),
  content: z.string().max(plannedThreadBatchLimits.content).refine((value) => value.trim().length > 0, "Provide a Markdown document"),
  predecessor: plannedThreadKey.optional(),
  activation: workThreadPlanSchema.shape.mode.optional(),
  todos: z.array(createTodoSchema.omit({ workThreadId: true })).max(plannedThreadBatchLimits.todos).default([])
});

export const createPlannedWorkThreadsSchema = z.object({
  threads: z.array(plannedThreadBatchEntry).min(1).max(plannedThreadBatchLimits.threads)
}).strict().superRefine(({ threads }, context) => {
  const earlierKeys = new Set(["current"]);
  for (const [index, { key, predecessor, activation }] of threads.entries()) {
    if (earlierKeys.has(key)) {
      context.addIssue({ code: "custom", path: ["threads", index, "key"], message: "Use a unique batch key other than 'current'" });
    }
    if (predecessor !== undefined && (predecessor === key || !earlierKeys.has(predecessor))) {
      context.addIssue({ code: "custom", path: ["threads", index, "predecessor"], message: "Reference 'current' or an earlier batch key" });
    }
    if (activation !== undefined && predecessor === undefined) {
      context.addIssue({ code: "custom", path: ["threads", index, "activation"], message: "Specify a predecessor to set activation" });
    }
    earlierKeys.add(key);
  }
});

export interface CreatedPlannedWorkThread {
  key: string;
  id: string;
  name: string;
  status: "planned";
  predecessorId: string | null;
  activation: WorkThreadPlan["mode"] | null;
  todoCount: number;
}

export const configureThreadSchema = z.object({
  id: z.string().min(1),
  action: z.enum(["save", "retry", "discard"]),
  environment: environmentSchema.optional(),
  general: z.object({
    name: renameWorkThreadSchema.shape.name,
    plan: workThreadPlanSchema.nullable().optional()
  }).strict().optional()
}).strict().refine(input => input.action === "save" ? !!input.environment : !input.general && (input.action !== "discard" || !input.environment));

export const workThreadCreationSchema = threadDefinition.omit({ plan: true }).extend({
  operationId: z.string().min(1).max(100),
  workspaces: z.array(workspaceEntry).min(1).max(100)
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
  confirmedMergedRequestUrl: z.string().max(8192).url().optional(),
  title: z.string().trim().min(1).max(255),
  description: z.string().max(60000)
}).strict();

export const unlinkCodexSessionSchema = z.object({
  workThreadId: z.string().min(1),
  projectId: z.string().min(1),
  deviceId: z.string().min(1),
  codexSessionId: z.string().regex(/^[A-Za-z0-9_-]{1,160}$/)
}).strict();

export const resumeCodexSessionSchema = unlinkCodexSessionSchema.extend({
  codexSessionId: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,159}$/)
});

export const createSessionSchema = z.object({
  workspaceId: z.string().min(1),
  name: z.string().trim().min(1).max(80).optional(),
  kind: z.literal("shell").optional(),
  terminalPresetId: z.string().min(1).optional(),
  agentId: z.string().min(1).optional()
}).strict()
  .refine((input) => !input.terminalPresetId || !input.kind || input.kind === "shell", "Custom terminals must use a shell")
  .refine((input) => !(input.terminalPresetId && input.agentId), "Choose either a custom terminal or an Agent Terminal");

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
export const nativePaneIdSchema = z.string().min(1);
export const browserCommandSchema = z.object({ id: z.string().min(1), command: z.enum(["back", "forward", "reload"]) }).strict();
export const workspaceFileInputSchema = z.object({
  workspaceId: z.string().min(1),
  path: z.string().max(8192).refine((path) => !path.includes("\0"), "Invalid file path")
}).strict();
export const browseWorkspaceFilesSchema = workspaceFileInputSchema.extend({ filter: z.enum(["all", "preview", "markdown"]).optional() });
export const workspaceFileDownloadIdSchema = z.string().uuid();
const downloadPathSchema = z.string().min(1).max(8192).refine(
  path => !path.includes("\0") && path.split("/").every(part => part && part !== "." && part !== ".."), "Select a file in this workspace"
);
export const downloadWorkspaceFileSchema = z.object({
  requestId: workspaceFileDownloadIdSchema,
  source: z.union([
    workspaceFileInputSchema.extend({ path: downloadPathSchema }),
    z.object({ previewId: z.string().min(1) }).strict()
  ])
}).strict();
export type DownloadWorkspaceFileInput = z.infer<typeof downloadWorkspaceFileSchema>;
export interface WorkspaceFileDownloadProgress { requestId: string; bytesWritten: number; }

export type MenuAction = "settings" | "new-work-thread" | "new-workspace" | "add-project" | "add-device" | "new-terminal" | "close-tab" | "reload-tab";

export interface DesktopBridge {
  initializeWindowsTerminal(): Promise<void>;
  personalAgent(request: z.infer<typeof agentRequest>, onProgress?: (progress: AgentProgress) => void): Promise<AgentState>;
  plugins: import("./plugins/contract").PluginBridge;
  inspectTerminalActivity(input: InspectTerminalActivityInput): Promise<TerminalProcessInspection[]>;
  browserSnapshot(id: string): Promise<string | null>;
  setDeviceCodexRecording(input: SetDeviceCodexRecordingInput): Promise<void>;
  browseWorkspaceFiles(input: BrowseWorkspaceFilesInput): Promise<WorkspaceFileLocation>;
  downloadWorkspaceFile(input: DownloadWorkspaceFileInput): Promise<boolean>;
  cancelWorkspaceFileDownload(requestId: string): Promise<void>;
  onWorkspaceFileDownloadProgress(listener: (progress: WorkspaceFileDownloadProgress) => void): () => void;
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
  browserDownloads(): Promise<BrowserDownload[]>;
  onBrowserDownloadsChanged(listener: (downloads: BrowserDownload[]) => void): () => void;
  revealBrowserDownload(id: string): Promise<void>;
  browserStates(): Promise<BrowserState[]>;
  onBrowserStateChanged(listener: (state: BrowserState) => void): () => void;
  onBrowserCreated(listener: (tab: BrowserTab) => void): () => void;
  platform: NodeJS.Platform;
  snapshot(): Promise<AppSnapshot>;
  saveSettings(input: AppSettings): Promise<void>;
  finishDocumentClose(): void;
  openDocumentLink(url: string): Promise<void>;
  selectDirectory(): Promise<string | null>;
  selectPrivateKey(): Promise<string | null>;
  browseDirectory(input: BrowseDirectoryInput): Promise<DirectoryListing>;
  addDevice(input: AddRemoteDeviceInput): Promise<string>;
  updateDevice(input: UpdateRemoteDeviceInput): Promise<void>;
  deleteDevice(id: string): Promise<void>;
  pingDevices(): Promise<AppSnapshot>;
  addProject(input: AddProjectInput): Promise<{ projectId: string; checkoutId: string }>;
  updateProject(input: UpdateProjectInput): Promise<void>;
  deleteProject(id: string): Promise<void>;
  setupProject(input: SetupProjectInput): Promise<void>;
  createWorkThread(input: CreateWorkThreadInput): Promise<string>;
  submitWorkThreadCreation(input: WorkThreadCreationInput): Promise<WorkThreadCreation>;
  workThreadCreation(): Promise<WorkThreadCreation | null>;
  discardWorkThreadCreation(operationId: string): Promise<void>;
  onWorkThreadCreationChanged(listener: (state: WorkThreadCreation | null) => void): () => void;
  renameWorkThread(input: RenameWorkThreadInput): Promise<void>;
  saveWorkThreadDocument(input: SaveWorkThreadDocumentInput): Promise<SaveWorkThreadDocumentResult>;
  setWorkThreadPinned(input: SetWorkThreadPinnedInput): Promise<void>;
  setWorkspacePinned(input: SetWorkspacePinnedInput): Promise<void>;
  reorderWorkThreads(input: ReorderWorkThreadsInput): Promise<void>;
  inspectBranchCommits(id: string, refresh: boolean, previous?: string): Promise<RepositoryCommits | null>;
  inspectWorkThreadFinish(id: string, report?: ReportFinishProgress): Promise<WorkThreadFinishInspection>;
  finishWorkThread(input: FinishWorkThreadInput, report?: ReportFinishProgress): Promise<void>;
  configureThread(input: ConfigureThread): Promise<void>;
  startWorkThread(id: string): Promise<void>;
  setWorkThreadPlan(input: SetWorkThreadPlanInput): Promise<void>;
  pendingWorkThread(input: PendingWorkThreadInput): Promise<void>;
  continueWorkThread(id: string): Promise<void>;
  updateWorkThreadPendingNote(input: Omit<PendingWorkThreadInput, "plan">): Promise<void>;
  reopenWorkThread(id: string): Promise<void>;
  deleteWorkThread(id: string): Promise<void>;
  createWorkspace(input: CreateWorkspaceInput): Promise<string>;
  initializeWorkspaceDevice(workspaceId: string): Promise<void>;
  listWorkspaceLinkCandidates(input: WorkspaceLinkInput): Promise<WorkspaceLinkCandidate[]>;
  renameWorkspace(input: RenameWorkspaceInput): Promise<void>;
  inspectWorkspaceDeletion(id: string): Promise<WorkspaceDeleteInspection>;
  deleteWorkspace(id: string, force?: boolean): Promise<WorkspaceChangeRecord>;
  openWorkspaceInVSCode(id: string): Promise<void>;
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
  resumeCodexSession(input: CodexSessionLinkInput): Promise<CreateSessionResult>;
  unlinkCodexSession(input: CodexSessionLinkInput): Promise<void>;
  saveTerminalPreset(input: SaveTerminalPresetInput): Promise<void>;
  deleteTerminalPreset(input: DeleteTerminalPresetInput): Promise<void>;
  resumeSession(id: string): Promise<void>;
  reorderSessions(input: ReorderSessionsInput): Promise<void>;
  markSessionViewed(id: string): Promise<void>;
  attachSession(id: string): Promise<TerminalReplay>;
  writeSession(id: string, data: string): void;
  resizeSession(id: string, cols: number, rows: number): void;
  killSession(id: string, force?: boolean): Promise<TerminalCloseInspection | undefined>;
  renameSession(input: RenameSessionInput): Promise<void>;
  onTerminalOutput(listener: (event: TerminalOutput) => void): () => void;
  onDataChanged(listener: () => void): () => void;
  onMenuAction(listener: (action: MenuAction) => void): () => void;
}

declare global {
  interface Window { desktop: DesktopBridge; }
}
