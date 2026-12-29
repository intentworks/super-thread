import type { WorkspaceShortcut } from "../shared/workspace-shortcuts";
import { contextBridge, ipcRenderer } from "electron";
import { channels, type DesktopBridge, type QuitPrompt, type MenuAction, type WorkspaceFileDownloadProgress } from "../shared/contract";
import type { BrowserDownload, BrowserState, BrowserTab, TerminalOutput } from "../shared/domain";
import { plugins } from "./plugins";

import type { ReportFinishProgress, WorkThreadFinishProgress } from "../shared/work-thread-finish";

let finishRequestId = 0;

async function withFinishProgress<T>(report: ReportFinishProgress | undefined, invoke: (id: number) => Promise<T>): Promise<T> {
  const id = ++finishRequestId;
  const receive = (_event: Electron.IpcRendererEvent, requestId: number, progress: WorkThreadFinishProgress): void => {
    if (requestId === id) report?.(progress);
  };
  ipcRenderer.on(channels.workThreadFinishProgress, receive);
  try {
    return await invoke(id);
  } finally {
    ipcRenderer.removeListener(channels.workThreadFinishProgress, receive);
  }
}

// A quit from the Dock can create a window before React subscribes.
let quitPrompt: QuitPrompt | undefined;
let showQuit: ((prompt: QuitPrompt) => void) | undefined;
ipcRenderer.on(channels.quitPrompt, (_event, prompt: QuitPrompt) => {
  quitPrompt = prompt;
  showQuit?.(prompt);
});

const bridge: DesktopBridge = {
  initializeWindowsTerminal: () => ipcRenderer.invoke(channels.initializeWindowsTerminal),
  plugins,
  serverDeployment: input => ipcRenderer.invoke(channels.serverDeployment, input),
  threadTasks: input => ipcRenderer.invoke(channels.threadTasks, input),
  serverMode: input => ipcRenderer.invoke(channels.serverMode, input),
  assistant: input => ipcRenderer.invoke(channels.personalAgent, input),
  inspectTerminalActivity: (input) => ipcRenderer.invoke(channels.inspectTerminalActivity, input),
  browserSnapshot: (id) => ipcRenderer.invoke(channels.browserSnapshot, id),
  browseWorkspaceFiles: (input) => ipcRenderer.invoke(channels.browseWorkspaceFiles, input),
  downloadWorkspaceFile: (input) => ipcRenderer.invoke(channels.downloadWorkspaceFile, input),
  cancelWorkspaceFileDownload: (id) => ipcRenderer.invoke(channels.cancelWorkspaceFileDownload, id),
  onWorkspaceFileDownloadProgress: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, progress: WorkspaceFileDownloadProgress): void => listener(progress);
    ipcRenderer.on(channels.workspaceFileDownloadProgress, wrapped);
    return () => ipcRenderer.removeListener(channels.workspaceFileDownloadProgress, wrapped);
  },
  tunnelStatuses: () => ipcRenderer.invoke(channels.tunnelStatuses),
  onTunnelsChanged: (listener) => {
    const wrapped = (): void => listener();
    ipcRenderer.on(channels.tunnelsChanged, wrapped);
    return () => ipcRenderer.removeListener(channels.tunnelsChanged, wrapped);
  },
  createTodo: (input) => ipcRenderer.invoke(channels.createTodo, input),
  updateTodo: (input) => ipcRenderer.invoke(channels.updateTodo, input),
  deleteTodo: (input) => ipcRenderer.invoke(channels.deleteTodo, input),
  writeClipboard: (text) => ipcRenderer.invoke(channels.writeClipboard, text),
  setWorkspaceShortcutCount: (count) => ipcRenderer.send(channels.setWorkspaceShortcutCount, count),
  onWorkspaceShortcut: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, shortcut: WorkspaceShortcut): void => listener(shortcut);
    ipcRenderer.on(channels.workspaceShortcut, wrapped);
    return () => ipcRenderer.removeListener(channels.workspaceShortcut, wrapped);
  },
  createBrowser: (input) => ipcRenderer.invoke(channels.createBrowser, input),
  navigateBrowser: (input) => ipcRenderer.invoke(channels.navigateBrowser, input),
  closeBrowser: (id) => ipcRenderer.invoke(channels.closeBrowser, id),
  reorderWorkspaceTabs: (input) => ipcRenderer.invoke(channels.reorderWorkspaceTabs, input),
  browserCommand: (input) => ipcRenderer.invoke(channels.browserCommand, input),
  browserLayout: (input) => ipcRenderer.invoke(channels.browserLayout, input),
  browserDownloads: () => ipcRenderer.invoke(channels.browserDownloads),
  revealBrowserDownload: (id) => ipcRenderer.invoke(channels.revealBrowserDownload, id),
  onBrowserDownloadsChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, downloads: BrowserDownload[]): void => listener(downloads);
    ipcRenderer.on(channels.browserDownloadsChanged, wrapped);
    return () => ipcRenderer.removeListener(channels.browserDownloadsChanged, wrapped);
  },
  browserStates: () => ipcRenderer.invoke(channels.browserStates),
  onBrowserStateChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: BrowserState): void => listener(state);
    ipcRenderer.on(channels.browserStateChanged, wrapped);
    return () => ipcRenderer.removeListener(channels.browserStateChanged, wrapped);
  },
  onBrowserCreated: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, tab: BrowserTab): void => listener(tab);
    ipcRenderer.on(channels.browserCreated, wrapped);
    return () => ipcRenderer.removeListener(channels.browserCreated, wrapped);
  },
  platform: process.platform,
  openDocumentLink: (url) => ipcRenderer.invoke(channels.openDocumentLink, url),
  finishDocumentClose: () => ipcRenderer.send(channels.finishDocumentClose),
  snapshot: () => ipcRenderer.invoke(channels.snapshot),
  selectDirectory: () => ipcRenderer.invoke(channels.selectDirectory),
  selectPrivateKey: () => ipcRenderer.invoke(channels.selectPrivateKey),
  browseDirectory: (input) => ipcRenderer.invoke(channels.browseDirectory, input),
  addDevice: (input) => ipcRenderer.invoke(channels.addDevice, input),
  setDeviceCodexRecording: (input) => ipcRenderer.invoke(channels.setDeviceCodexRecording, input),
  updateDevice: (input) => ipcRenderer.invoke(channels.updateDevice, input),
  deleteDevice: (id) => ipcRenderer.invoke(channels.deleteDevice, id),
  pingDevices: () => ipcRenderer.invoke(channels.pingDevices),
  addProject: (input) => ipcRenderer.invoke(channels.addProject, input),
  updateProject: (input) => ipcRenderer.invoke(channels.updateProject, input),
  deleteProject: (id) => ipcRenderer.invoke(channels.deleteProject, id),
  setupProject: (input) => ipcRenderer.invoke(channels.setupProject, input),
  submitWorkThreadCreation: (input) => ipcRenderer.invoke(channels.submitWorkThreadCreation, input),
  workThreadCreation: () => ipcRenderer.invoke(channels.workThreadCreation),
  discardWorkThreadCreation: (operationId) => ipcRenderer.invoke(channels.discardWorkThreadCreation, operationId),
  onWorkThreadCreationChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]): void => listener(state);
    ipcRenderer.on(channels.workThreadCreationChanged, wrapped);
    return () => ipcRenderer.removeListener(channels.workThreadCreationChanged, wrapped);
  },
  createWorkThread: (input) => ipcRenderer.invoke(channels.createWorkThread, input),
  saveSettings: (input) => ipcRenderer.invoke(channels.saveSettings, input),
  renameWorkThread: (input) => ipcRenderer.invoke(channels.renameWorkThread, input),
  saveWorkThreadDocument: (input) => ipcRenderer.invoke(channels.saveWorkThreadDocument, input),
  reorderWorkThreads: (input) => ipcRenderer.invoke(channels.reorderWorkThreads, input),
  setWorkspacePinned: (input) => ipcRenderer.invoke(channels.setWorkspacePinned, input),
  setWorkThreadColor: (input) => ipcRenderer.invoke(channels.setWorkThreadColor, input),
  setWorkThreadAutonomy: (input) => ipcRenderer.invoke(channels.setWorkThreadAutonomy, input),
  setWorkThreadPinned: (input) => ipcRenderer.invoke(channels.setWorkThreadPinned, input),
  rotateWeeklyDocument: (input) => ipcRenderer.invoke(channels.rotateWeeklyDocument, input),
  readWeeklyArchive: (input) => ipcRenderer.invoke(channels.readWeeklyArchive, input),
  weeklyCommits: (input) => ipcRenderer.invoke(channels.weeklyCommits, input),
  inspectBranchCommits: (id, refresh, previous) => ipcRenderer.invoke(channels.inspectBranchCommits, id, refresh, previous),
  inspectWorkThreadFinish: (id, report) => withFinishProgress(report, request => ipcRenderer.invoke(channels.inspectWorkThreadFinish, id, request)),
  finishWorkThread: (input, report) => withFinishProgress(report, request => ipcRenderer.invoke(channels.finishWorkThread, input, request)),
  configureThread: (input) => ipcRenderer.invoke(channels.configureThread, input),
  startWorkThread: (id) => ipcRenderer.invoke(channels.startWorkThread, id),
  setWorkThreadPlan: (input) => ipcRenderer.invoke(channels.setWorkThreadPlan, input),
  pendingWorkThread: (input) => ipcRenderer.invoke(channels.pendingWorkThread, input),
  continueWorkThread: (id) => ipcRenderer.invoke(channels.continueWorkThread, id),
  updateWorkThreadPendingNote: (input) => ipcRenderer.invoke(channels.updateWorkThreadPendingNote, input),
  reopenWorkThread: (id) => ipcRenderer.invoke(channels.reopenWorkThread, id),
  deleteWorkThread: (id) => ipcRenderer.invoke(channels.deleteWorkThread, id),
  createWorkspace: (input) => ipcRenderer.invoke(channels.createWorkspace, input),
  initializeWorkspaceDevice: (workspaceId, action) => ipcRenderer.invoke(channels.initializeWorkspaceDevice, workspaceId, action),
  initializeDevice: (deviceId, action) => ipcRenderer.invoke(channels.initializeDevice, deviceId, action),
  listWorkspaceLinkCandidates: (input) => ipcRenderer.invoke(channels.listWorkspaceLinkCandidates, input),
  renameWorkspace: (input) => ipcRenderer.invoke(channels.renameWorkspace, input),
  deleteWorkspace: (id, force) => ipcRenderer.invoke(channels.deleteWorkspace, id, force),
  inspectWorkspaceDeletion: (id) => ipcRenderer.invoke(channels.inspectWorkspaceDeletion, id),
  openWorkspaceInVSCode: (id) => ipcRenderer.invoke(channels.openWorkspaceInVSCode, id),
  inspectWorkspaceMergeRequest: (id) => ipcRenderer.invoke(channels.inspectWorkspaceMergeRequest, id),
  createWorkspaceMergeRequest: (input) => ipcRenderer.invoke(channels.createWorkspaceMergeRequest, input),
  workspaceMergeRequestOperation: (id) => ipcRenderer.invoke(channels.workspaceMergeRequestOperation, id),
  onWorkspaceMergeRequestChanged: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, operation: Parameters<typeof listener>[0]): void => listener(operation);
    ipcRenderer.on(channels.workspaceMergeRequestChanged, wrapped);
    return () => ipcRenderer.removeListener(channels.workspaceMergeRequestChanged, wrapped);
  },
  gitHostingConnections: () => ipcRenderer.invoke(channels.gitHostingConnections),
  saveGitHostingConnection: (input) => ipcRenderer.invoke(channels.saveGitHostingConnection, input),
  verifyGitHostingConnection: (id) => ipcRenderer.invoke(channels.verifyGitHostingConnection, id),
  removeGitHostingConnection: (id) => ipcRenderer.invoke(channels.removeGitHostingConnection, id),
  bindGitHostingConnection: (input) => ipcRenderer.invoke(channels.bindGitHostingConnection, input),
  onGitHostingChanged: (listener) => {
    const wrapped = (): void => listener();
    ipcRenderer.on(channels.gitHostingChanged, wrapped);
    return () => ipcRenderer.removeListener(channels.gitHostingChanged, wrapped);
  },
  createSession: (input) => ipcRenderer.invoke(channels.createSession, input),
  resumeCodexSession: (input) => ipcRenderer.invoke(channels.resumeCodexSession, input),
  unlinkCodexSession: (input) => ipcRenderer.invoke(channels.unlinkCodexSession, input),
  saveTerminalPreset: (input) => ipcRenderer.invoke(channels.saveTerminalPreset, input),
  deleteTerminalPreset: (input) => ipcRenderer.invoke(channels.deleteTerminalPreset, input),
  resumeSession: (id) => ipcRenderer.invoke(channels.resumeSession, id),
  reorderSessions: (input) => ipcRenderer.invoke(channels.reorderSessions, input),
  rememberSelection: input => ipcRenderer.invoke(channels.rememberSelection, input),
  organizeSelection: input => ipcRenderer.invoke(channels.organizeSelection, input),
  contextTransfer: input => ipcRenderer.invoke(channels.contextTransfer, input),
  markSessionViewed: (id) => ipcRenderer.invoke(channels.markSessionViewed, id),
  attachSession: (id) => ipcRenderer.invoke(channels.attachSession, id),
  writeSession: (id, data) => ipcRenderer.send(channels.writeSession, id, data),
  resizeSession: (id, cols, rows) => ipcRenderer.send(channels.resizeSession, id, cols, rows),
  onQuitPrompt: listener => {
    showQuit = listener;
    if (quitPrompt) listener(quitPrompt);
    return () => { showQuit = undefined; };
  },
  decideQuit: (id, confirmed) => {
    if (quitPrompt?.id === id) quitPrompt = undefined;
    return ipcRenderer.invoke(channels.quitDecision, id, confirmed);
  },
  killSession: (id, force) => ipcRenderer.invoke(channels.killSession, id, force),
  renameSession: (input) => ipcRenderer.invoke(channels.renameSession, input),
  onTerminalOutput: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, output: TerminalOutput): void => listener(output);
    ipcRenderer.on(channels.terminalOutput, wrapped);
    return () => ipcRenderer.removeListener(channels.terminalOutput, wrapped);
  },
  onDataChanged: (listener) => {
    const wrapped = (): void => listener();
    ipcRenderer.on(channels.dataChanged, wrapped);
    return () => ipcRenderer.removeListener(channels.dataChanged, wrapped);
  },
  onMenuAction: (listener) => {
    const wrapped = (_event: Electron.IpcRendererEvent, action: MenuAction): void => listener(action);
    ipcRenderer.on(channels.menuAction, wrapped);
    return () => ipcRenderer.removeListener(channels.menuAction, wrapped);
  }
};

contextBridge.exposeInMainWorld("desktop", bridge);
