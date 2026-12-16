import { setWorkspaceShortcutCount } from "../windows/workspace-shortcuts";
import type { BrowserRuntime } from "../runtime/browser-runtime";
import type { FilePreviewRuntime } from "../runtime/file-preview-runtime";
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron";
import { join } from "node:path";
import { writeFile, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { FilePreviewDownloader } from "../runtime/file-preview-download";
import { FeishuCliProvider } from "../runtime/feishu-cli-provider";
import { z } from "zod";
import {
  workspaceFileInputSchema, navigateFilePreviewSchema, nativePaneSnapshotSchema,
  workspaceMarkdownInputSchema, saveWorkspaceMarkdownSchema, publishWorkspaceMarkdownSchema, feishuWikiNodesInputSchema,
  fetchFeishuWikiDocumentSchema, sendFeishuDocumentToCodexSchema,
  listExperimentResultsSchema, sendExperimentResultsToCodexSchema,
  createTodoSchema, updateTodoSchema, todoTargetSchema,
  createBrowserSchema, navigateBrowserSchema, reorderWorkspaceTabsSchema, browserLayoutSchema, browserCommandSchema,
  addProjectSchema,
  addRemoteDeviceSchema,
  setDeviceCodexRecordingSchema,
  browseDirectorySchema,
  channels,
  appSettingsSchema,
  documentLinkSchema,
  createSessionSchema,
  inspectTerminalActivitySchema,
  resumeCodexSessionSchema,
  saveTerminalPresetSchema,
  deleteTerminalPresetSchema,
  configureThreadSchema,
  createWorkThreadSchema,
  finishWorkThreadSchema,
  pendingNoteSchema,
  pendingWorkThreadSchema,
  setWorkThreadPlanSchema,
  workThreadCreationSchema,
  renameWorkThreadSchema,
  createWorkspaceSchema,
  workspaceLinkInputSchema,
  reorderSessionsSchema,
  renameSessionSchema,
  renameWorkspaceSchema,
  createWorkspaceMergeRequestSchema,
  saveGitHostingConnectionSchema, bindGitHostingConnectionSchema,
  setWorkThreadPinnedSchema,
  setWorkspacePinnedSchema,
  reorderWorkThreadsSchema,
  saveWorkThreadDocumentSchema,
  setupProjectSchema,
  updateProjectSchema,
  updateRemoteDeviceSchema
} from "../../shared/contract";
import type { WorkspaceService } from "../application/workspace-service";
import { vscodeWorkspaceUrl } from "../runtime/vscode-workspace";
import { terminalCloseOptions } from "../application/terminal-close-confirmation";

const sessionIdSchema = z.string().min(1);

export function registerIpcHandlers(service: WorkspaceService, finishDocumentClose: (window: BrowserWindow) => void, browsers: BrowserRuntime, previews: FilePreviewRuntime): void {
  const feishu = new FeishuCliProvider();
  const downloads = new FilePreviewDownloader(service);
  const handle = (channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown): void => {
    ipcMain.handle(channel, (event, ...args) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) throw new Error("Untrusted IPC sender");
      return listener(event, ...args);
    });
  };
  const on = (channel: string, listener: (event: Electron.IpcMainEvent, ...args: any[]) => void): void => {
    ipcMain.on(channel, (event, ...args) => {
      const owner = BrowserWindow.fromWebContents(event.sender);
      if (!owner || event.sender !== owner.webContents || event.senderFrame !== owner.webContents.mainFrame) return;
      listener(event, ...args);
    });
  };
  handle(channels.writeClipboard, (_event, text) => clipboard.writeText(z.string().max(2_000_000).parse(text)));
  handle(channels.browseWorkspaceFiles, (_event, input) => service.browseWorkspaceFiles(workspaceFileInputSchema.parse(input)));
  handle(channels.openFilePreview, (_event, input) => service.openFilePreview(workspaceFileInputSchema.parse(input)));
  handle(channels.navigateFilePreview, (_event, input) => previews.navigate(navigateFilePreviewSchema.parse(input)));
  handle(channels.closeFilePreview, (_event, id) => service.closeFilePreview(sessionIdSchema.parse(id)));
  handle(channels.refreshFilePreview, (_event, id) => previews.refresh(sessionIdSchema.parse(id)));
  handle(channels.downloadFilePreview, async (event, input) => {
    const id = sessionIdSchema.parse(input);
    const owner = BrowserWindow.fromWebContents(event.sender)!;
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    owner.once("closed", abort);
    event.sender.once("destroyed", abort);
    event.sender.once("render-process-gone", abort);
    try {
      return await downloads.download(id, async (name) => {
        const result = await dialog.showSaveDialog(owner, {
          title: "Download file",
          defaultPath: join(app.getPath("downloads"), name),
          buttonLabel: "Save",
          properties: ["createDirectory", "showOverwriteConfirmation"]
        });
        return result.canceled ? null : result.filePath ?? null;
      }, controller.signal);
    } finally {
      owner.removeListener("closed", abort);
      event.sender.removeListener("destroyed", abort);
      event.sender.removeListener("render-process-gone", abort);
    }
  });
  handle(channels.filePreviewStates, () => previews.states());
  handle(channels.readWorkspaceMarkdown, async (_event, input) => {
    const parsed = workspaceMarkdownInputSchema.parse(input);
    return service.workspaceFiles(parsed.workspaceId).readMarkdown(parsed.path);
  });
  handle(channels.saveWorkspaceMarkdown, async (_event, input) => {
    const parsed = saveWorkspaceMarkdownSchema.parse(input);
    const saved = await service.workspaceFiles(parsed.workspaceId).writeMarkdown(parsed.path, parsed.content, parsed.expectedHash);
    return { content: parsed.content, hash: saved.hash };
  });
  handle(channels.publishWorkspaceMarkdown, (_event, input) => feishu.publish(publishWorkspaceMarkdownSchema.parse(input)));
  handle(channels.listFeishuWikiSpaces, () => feishu.listSpaces());
  handle(channels.listFeishuWikiNodes, (_event, input) => feishu.listNodes(feishuWikiNodesInputSchema.parse(input)));
  handle(channels.fetchFeishuWikiDocument, (_event, input) => {
    const parsed = fetchFeishuWikiDocumentSchema.parse(input);
    return feishu.fetchDocument(parsed.nodeToken, parsed.title);
  });
  handle(channels.sendFeishuDocumentToCodex, (_event, input) => service.sendFeishuDocumentToCodex(sendFeishuDocumentToCodexSchema.parse(input)));
  handle(channels.listExperimentResults, (_event, input) => service.listExperimentResults(listExperimentResultsSchema.parse(input).deviceId));
  handle(channels.sendExperimentResultsToCodex, (_event, input) => service.sendExperimentResultsToCodex(sendExperimentResultsToCodexSchema.parse(input)));
  handle(channels.nativePaneSnapshot, (_event, input) => {
    const { id, kind } = nativePaneSnapshotSchema.parse(input);
    return (kind === "browser" ? browsers : previews).capture(id);
  });
  handle(channels.filePreviewLayout, (_event, input) => previews.setLayout(browserLayoutSchema.parse(input)));
  handle(channels.createBrowser, (_event, input) => service.createBrowser(createBrowserSchema.parse(input)));
  handle(channels.navigateBrowser, (_event, input) => { const parsed = navigateBrowserSchema.parse(input); return browsers.navigate(parsed.id, parsed.url); });
  handle(channels.closeBrowser, (_event, id) => service.closeBrowser(sessionIdSchema.parse(id)));
  handle(channels.reorderWorkspaceTabs, (_event, input) => service.reorderWorkspaceTabs(reorderWorkspaceTabsSchema.parse(input)));
  handle(channels.browserLayout, (_event, input) => browsers.setLayout(browserLayoutSchema.parse(input)));
  handle(channels.browserStates, () => browsers.states());
  handle(channels.tunnelStatuses, () => service.tunnelStatuses());
  handle(channels.browserCommand, (_event, input) => { const parsed = browserCommandSchema.parse(input); browsers.command(parsed.id, parsed.command); });
  handle(channels.openDocumentLink, (_event, url) => shell.openExternal(documentLinkSchema.parse(url)));
  on(channels.finishDocumentClose, (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (owner) finishDocumentClose(owner);
  });
  handle(channels.snapshot, () => service.snapshot());
  handle(channels.createTodo, (_event, input) => service.createTodo(createTodoSchema.parse(input)));
  handle(channels.updateTodo, (_event, input) => service.updateTodo(updateTodoSchema.parse(input)));
  handle(channels.deleteTodo, (_event, input) => service.deleteTodo(todoTargetSchema.parse(input)));
  handle(channels.selectDirectory, async () => {
    const owner = BrowserWindow.getFocusedWindow() ?? undefined;
    const result = owner
      ? await dialog.showOpenDialog(owner, { properties: ["openDirectory", "createDirectory"] })
      : await dialog.showOpenDialog({ properties: ["openDirectory", "createDirectory"] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handle(channels.browseDirectory, (_event, input) => service.browseDirectory(browseDirectorySchema.parse(input)));
  handle(channels.selectPrivateKey, async (event) => {
    const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender)!, {
      title: "Choose SSH private key", defaultPath: join(app.getPath("home"), ".ssh"),
      properties: ["openFile", "showHiddenFiles"]
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  handle(channels.addDevice, (_event, input) => service.addDevice(addRemoteDeviceSchema.parse(input)));
  handle(channels.setDeviceCodexRecording, (_event, input) => service.setDeviceCodexRecording(setDeviceCodexRecordingSchema.parse(input)));
  handle(channels.updateDevice, (_event, input) => service.updateDevice(updateRemoteDeviceSchema.parse(input)));
  handle(channels.deleteDevice, (_event, id) => service.deleteDevice(sessionIdSchema.parse(id)));
  handle(channels.pingDevices, () => service.pingDevices());
  handle(channels.addProject, (_event, input) => service.addProject(addProjectSchema.parse(input)));
  handle(channels.updateProject, (_event, input) => service.updateProject(updateProjectSchema.parse(input)));
  handle(channels.deleteProject, (_event, id) => service.deleteProject(sessionIdSchema.parse(id)));
  handle(channels.setupProject, (_event, input) => service.setupProject(setupProjectSchema.parse(input)));
  handle(channels.submitWorkThreadCreation, (_event, input) => service.workThreadCreation.submit(workThreadCreationSchema.parse(input)));
  handle(channels.workThreadCreation, () => service.workThreadCreation.current());
  handle(channels.discardWorkThreadCreation, (_event, operationId) => service.workThreadCreation.discard(sessionIdSchema.parse(operationId)));
  handle(channels.createWorkThread, (_event, input) => service.createWorkThread(createWorkThreadSchema.parse(input)));
  handle(channels.saveSettings, (_event, input) => service.saveSettings(appSettingsSchema.parse(input)));
  handle(channels.renameWorkThread, (_event, input) => service.renameWorkThread(renameWorkThreadSchema.parse(input)));
  handle(channels.saveWorkThreadDocument, (_event, input) => service.saveWorkThreadDocument(saveWorkThreadDocumentSchema.parse(input)));
  handle(channels.reorderWorkThreads, (_event, input) => service.reorderWorkThreads(reorderWorkThreadsSchema.parse(input)));
  handle(channels.setWorkspacePinned, (_event, input) => service.setWorkspacePinned(setWorkspacePinnedSchema.parse(input)));
  handle(channels.setWorkThreadPinned, (_event, input) => service.setWorkThreadPinned(setWorkThreadPinnedSchema.parse(input)));
  handle(channels.inspectWorkThreadFinish, (_event, id) => service.inspectWorkThreadFinish(sessionIdSchema.parse(id)));
  handle(channels.finishWorkThread, (_event, input) => service.finishWorkThread(finishWorkThreadSchema.parse(input)));
  handle(channels.configureThread, (_event, input) => service.configureThread(configureThreadSchema.parse(input)));
  handle(channels.startWorkThread, (_event, id) => service.startWorkThread(sessionIdSchema.parse(id)));
  handle(channels.setWorkThreadPlan, (_event, input) => service.setWorkThreadPlan(setWorkThreadPlanSchema.parse(input)));
  handle(channels.pendingWorkThread, (_event, input) => service.pendingWorkThread(pendingWorkThreadSchema.parse(input)));
  handle(channels.continueWorkThread, (_event, id) => service.continueWorkThread(sessionIdSchema.parse(id)));
  handle(channels.updateWorkThreadPendingNote, (_event, input) => service.updateWorkThreadPendingNote(pendingNoteSchema.parse(input)));
  handle(channels.reopenWorkThread, (_event, id) => service.reopenWorkThread(sessionIdSchema.parse(id)));
  handle(channels.deleteWorkThread, (_event, id) => service.deleteWorkThread(sessionIdSchema.parse(id)));
  handle(channels.createWorkspace, (_event, input) => service.createWorkspace(createWorkspaceSchema.parse(input)));
  handle(channels.listWorkspaceLinkCandidates, (_event, input) => service.listWorkspaceLinkCandidates(workspaceLinkInputSchema.parse(input)));
  handle(channels.renameWorkspace, (_event, input) => service.renameWorkspace(renameWorkspaceSchema.parse(input)));
  handle(channels.deleteWorkspace, (_event, workspaceId, force) => service.deleteWorkspace(sessionIdSchema.parse(workspaceId), Boolean(force)));
  handle(channels.inspectWorkspaceDeletion, (_event, workspaceId) => service.inspectWorkspaceDeletion(sessionIdSchema.parse(workspaceId)));
  handle(channels.exportWorkspaceChanges, async (event, input) => {
    const markdown = z.string().max(2_000_000).parse(input);
    const owner = BrowserWindow.fromWebContents(event.sender);
    const options = { defaultPath: "workspace-changes.md", filters: [{ name: "Markdown", extensions: ["md"] }] };
    const result = await (owner ? dialog.showSaveDialog(owner, options) : dialog.showSaveDialog(options));
    if (result.canceled || !result.filePath) return false;
    const temporary = `${result.filePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, markdown, { encoding: "utf8", flag: "wx", mode: 0o600 });
      await rename(temporary, result.filePath);
    } finally { await rm(temporary, { force: true }); }
    return true;
  });
  handle(channels.openWorkspaceInVSCode, async (_event, workspaceId) => {
    const url = vscodeWorkspaceUrl(service.snapshot(), sessionIdSchema.parse(workspaceId));
    await shell.openExternal(url);
  });
  handle(channels.inspectWorkspaceMergeRequest, (_event, workspaceId) => service.inspectWorkspaceMergeRequest(sessionIdSchema.parse(workspaceId)));
  handle(channels.createWorkspaceMergeRequest, (_event, input) => service.createWorkspaceMergeRequest(createWorkspaceMergeRequestSchema.parse(input)));
  handle(channels.workspaceMergeRequestOperation, (_event, id) => service.workspaceMergeRequestOperation(sessionIdSchema.parse(id)));
  handle(channels.gitHostingConnections, () => service.gitHostingConnections());
  handle(channels.saveGitHostingConnection, (_event, input) => service.saveGitHostingConnection(saveGitHostingConnectionSchema.parse(input)));
  handle(channels.verifyGitHostingConnection, (_event, id) => service.verifyGitHostingConnection(sessionIdSchema.parse(id)));
  handle(channels.removeGitHostingConnection, (_event, id) => service.removeGitHostingConnection(sessionIdSchema.parse(id)));
  handle(channels.bindGitHostingConnection, (_event, input) => service.bindGitHostingConnection(bindGitHostingConnectionSchema.parse(input)));
  handle(channels.createSession, (_event, input) => service.createSession(createSessionSchema.parse(input)));
  handle(channels.inspectTerminalActivity, (_event, input) => service.inspectTerminalActivity(inspectTerminalActivitySchema.parse(input)));
  handle(channels.resumeCodexSession, (_event, input) => service.resumeCodexSession(resumeCodexSessionSchema.parse(input)));
  handle(channels.saveTerminalPreset, (_event, input) => service.saveTerminalPreset(saveTerminalPresetSchema.parse(input)));
  handle(channels.deleteTerminalPreset, (_event, input) => service.deleteTerminalPreset(deleteTerminalPresetSchema.parse(input)));
  on(channels.setWorkspaceShortcutCount, (event, count) => {
    const parsed = z.number().int().min(0).max(9).safeParse(count);
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (parsed.success && owner) setWorkspaceShortcutCount(owner, parsed.data);
  });
  handle(channels.resumeSession, (_event, id) => service.resumeSession(sessionIdSchema.parse(id)));
  handle(channels.reorderSessions, (_event, input) => service.reorderSessions(reorderSessionsSchema.parse(input)));
  handle(channels.markSessionViewed, (_event, id) => service.markSessionViewed(sessionIdSchema.parse(id)));
  handle(channels.attachSession, (_event, id) => service.attachSession(sessionIdSchema.parse(id)));
  on(channels.writeSession, (_event, id, data) => service.writeSession(sessionIdSchema.parse(id), z.string().parse(data)));
  on(channels.resizeSession, (_event, id, cols, rows) => service.resizeSession(sessionIdSchema.parse(id), z.number().int().min(2).parse(cols), z.number().int().min(1).parse(rows)));
  const closingTerminals = new Set<string>();
  handle(channels.killSession, async (event, input) => {
    const id = sessionIdSchema.parse(input);
    if (closingTerminals.has(id)) return;
    closingTerminals.add(id);
    try {
      const options = terminalCloseOptions(await service.inspectTerminalPrograms([id]), "close");
      if (options) {
        const owner = BrowserWindow.fromWebContents(event.sender);
        if (!owner || owner.isDestroyed()) return;
        if ((await dialog.showMessageBox(owner, options)).response !== 0) return;
      }
      await service.killSession(id);
    } finally {
      closingTerminals.delete(id);
    }
  });
  handle(channels.renameSession, (_event, input) => service.renameSession(renameSessionSchema.parse(input)));
}
