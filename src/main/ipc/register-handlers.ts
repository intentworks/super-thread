import { AgentInstalls } from "../application/agent-installs";
import { agentSettingsSchema, customAgentId, customAgentOwner } from "../../shared/plugins/agent-settings";
import { setWorkspaceShortcutCount } from "../windows/workspace-shortcuts";
import type { BrowserRuntime } from "../runtime/browser-runtime";
import type { WorkspaceFileInput } from "../../shared/domain";
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell } from "electron";
import { join } from "node:path";
import { WorkspaceFileDownloader } from "../runtime/workspace-file-download";
import { z } from "zod";
import {
  browseWorkspaceFilesSchema, downloadWorkspaceFileSchema, nativePaneIdSchema, workspaceFileDownloadIdSchema,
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
  unlinkCodexSessionSchema,
  saveTerminalPresetSchema,
  deleteTerminalPresetSchema,
  configureThreadSchema,
  createWorkThreadSchema,
  finishWorkThreadSchema,
  pendingNoteSchema,
  pendingWorkThreadSchema,
  setWorkThreadPlanSchema,
  workThreadCreationSchema,
  weeklyCommitsSchema,
  rotateWeeklyDocumentSchema, readWeeklyArchiveSchema,
  renameWorkThreadSchema,
  createWorkspaceSchema,
  workspaceLinkInputSchema,
  reorderSessionsSchema,
  renameSessionSchema,
  renameWorkspaceSchema,
  createWorkspaceMergeRequestSchema,
  saveGitHostingConnectionSchema, bindGitHostingConnectionSchema,
  setWorkThreadPinnedSchema,
  setWorkThreadColorSchema,
  setWorkThreadAutonomySchema,
  setWorkspacePinnedSchema,
  reorderWorkThreadsSchema,
  rememberSelection, saveWorkThreadDocumentSchema,
  setupProjectSchema,
  updateProjectSchema,
  updateRemoteDeviceSchema
} from "../../shared/contract";
import type { WorkspaceService } from "../application/workspace-service";
import { vscodeWorkspaceUrl } from "../runtime/vscode-workspace";
import { requestTerminalClose } from "../application/terminal-close-confirmation";
import type { PluginPages } from "../plugins/plugin-pages";
import type { PluginData } from "../plugins/plugin-data";
import { configurationSchema, pageOpenSchema, pluginPageChannels as pages, workspaceKey } from "../../shared/plugins/page-contract";
import type { PluginManager } from "../plugins/plugin-manager";
import { pluginChannels } from "../../shared/plugins/contract";
import { pluginId, pluginRequestIdSchema, runActionSchema } from "../../shared/plugins/manifest";

function finishReporter(event: Electron.IpcMainInvokeEvent, request: unknown): import("../../shared/work-thread-finish").ReportFinishProgress {
  const requestId = z.number().int().positive().parse(request);
  return progress => {
    // Closing the initiating window must never interrupt cleanup.
    if (!event.sender.isDestroyed()) event.sender.send(channels.workThreadFinishProgress, requestId, progress);
  };
}

const sessionIdSchema = z.string().min(1);

export function registerIpcHandlers(service: WorkspaceService, finishDocumentClose: (window: BrowserWindow) => void, browsers: BrowserRuntime, plugins: PluginManager, pluginPages: PluginPages, pluginData: PluginData,
  resolvePreviewFile: (id: string) => WorkspaceFileInput | undefined) {
  const downloads = new WorkspaceFileDownloader(service, resolvePreviewFile);
  const activeDownloads = new Map<number, { requestId: string; controller: AbortController }>();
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
  handle(channels.initializeWindowsTerminal, () => service.initializeWindowsDevice());
  handle(pluginChannels.list, () => plugins.list());
  const installs = new AgentInstalls((...args) => service.runDeviceCommand(...args));
  app.once("will-quit", () => installs.shutdown());
  const agentTarget = z.object({ deviceId: z.string().min(1), agentId: pluginId }).strict();
  handle(pluginChannels.agentInstalls, (_event, raw) => installs.list(z.string().min(1).parse(raw)));
  handle(pluginChannels.cancelAgentInstall, (_event, raw) => {
    const { deviceId, agentId } = agentTarget.parse(raw);
    installs.cancel(deviceId, agentId);
  });
  const agentsFor = (deviceId: string) => {
    const device = service.snapshot().devices.find(item => item.id === deviceId);
    if (!device) throw new Error("Device not found");
    return plugins.listAgents(device);
  };
  handle(pluginChannels.agents, (_event, raw) => agentsFor(z.string().min(1).parse(raw)));
  handle(pluginChannels.removeCustomAgent, async (_event, raw) => {
    const { deviceId, agentId } = agentTarget.extend({ agentId: customAgentId }).parse(raw);
    installs.clear(deviceId, agentId);
    await service.removeCustomAgent(deviceId, agentId);
  });
  handle(pluginChannels.saveAgent, async (_event, raw) => {
    const { deviceId, settings } = z.object({ deviceId: z.string().min(1), settings: agentSettingsSchema }).strict().parse(raw);
    const agents = await agentsFor(deviceId);
    if (settings.pluginId === customAgentOwner) {
      if (agents.some(item => item.id === settings.agentId && item.pluginId !== customAgentOwner)) throw new Error("Agent ID in use");
      if (agents.some(item => item.id !== settings.agentId && item.name.toLowerCase() === settings.name?.toLowerCase())) {
        throw new Error("This Agent name is already in use.");
      }
    } else if (!agents.some(item => item.id === settings.agentId && item.pluginId === settings.pluginId)) {
      throw new Error("Agent unavailable");
    }
    installs.clear(deviceId, settings.agentId);
    await service.saveAgent(deviceId, settings);
  });
  handle(pluginChannels.verifyAgent, async (_event, raw) => {
    const input = agentTarget.parse(raw);
    const agent = (await agentsFor(input.deviceId)).find(item => item.id === input.agentId);
    if (!agent) throw new Error("Agent is unavailable");
    try {
      const output = await service.runDeviceCommand(input.deviceId, agent.check);
      return { agentId: agent.id, status: "installed", message: output.trim() } as const;
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (/command not found|no such file or directory|: not found|not recognized|exited with 127|enoent/i.test(message)) {
        return { agentId: agent.id, status: "missing", message } as const;
      }
      return { agentId: agent.id, status: "error", message } as const;
    }
  });
  handle(pluginChannels.installAgent, async (_event, raw) => {
    const input = agentTarget.parse(raw);
    const agent = (await agentsFor(input.deviceId)).find(item => item.id === input.agentId);
    if (!agent?.installCommand) throw new Error("This Agent does not provide an automatic installer");
    const installed = await installs.install(input.deviceId, agent);
    if (installed && !agent.enabled) {
      const saved = service.snapshot().devices.find(item => item.id === input.deviceId)?.agentSettings
        ?.find(item => item.agentId === agent.id && item.pluginId === agent.pluginId);
      if (saved) await service.saveAgent(input.deviceId, { ...saved, enabled: true });
    }
  });
  handle(pluginChannels.importFromFolder, async event => {
    const owner = BrowserWindow.fromWebContents(event.sender)!;
    const result = await dialog.showOpenDialog(owner, { title: "Import plugin folder", properties: ["openDirectory"] });
    return result.canceled || !result.filePaths[0] ? null : plugins.preview(result.filePaths[0]);
  });
  handle(pluginChannels.confirmInstall, async (_event, token) => {
    const manifest = await plugins.confirmInstall(z.string().uuid().parse(token));
    if (manifest.apiVersion === 1 || manifest.display !== "tab") {
      const tabs = service.snapshot().pluginTabs ?? [];
      if (tabs.some(tab => tab.pluginId === manifest.id)) await service.closePluginTabs({ pluginId: manifest.id });
    }
  });
  handle(pluginChannels.setEnabled, (_event, id, enabled) => plugins.setEnabled(pluginId.parse(id), z.boolean().parse(enabled)));
  handle(pluginChannels.restoreBundled, (_event, id) => plugins.restoreBundled(pluginId.parse(id)));
  const installedPage = async (raw: unknown) => {
    const id = pluginId.parse(raw);
    const installed = (await plugins.list()).find(item => item.manifest.id === id);
    if (installed?.manifest.apiVersion !== 2) throw new Error("Plugin configuration is unavailable");
    return installed.manifest;
  };
  handle(pluginChannels.uninstall, async (_event, raw, remove) => {
    const id = pluginId.parse(raw);
    const removeData = z.boolean().default(false).parse(remove);
    await plugins.uninstall(id, async manifest => {
      pluginPages.invalidate(id);
      if (manifest.apiVersion === 2) {
        await pluginData.retain(id, removeData);
        await service.closePluginTabs({ pluginId: id });
      }
    });
  });
  handle(pages.open, (event, raw) => pluginPages.open(BrowserWindow.fromWebContents(event.sender)!, pageOpenSchema.parse(raw)));
  handle(pages.close, async (_event, raw, isTab) => {
    const id = workspaceKey.parse(raw);
    if (z.boolean().parse(isTab)) await service.closePluginTabs({ tabId: id });
    pluginPages.destroy(id);
  });
  handle(pages.layout, (event, raw) => pluginPages.layout(BrowserWindow.fromWebContents(event.sender)!, z.object({
    id: workspaceKey, focus: z.boolean().optional(), bounds: z.object({
      x: z.number().finite(), y: z.number().finite(), width: z.number().finite().nonnegative(), height: z.number().finite().nonnegative()
    }).strict()
  }).strict().parse(raw)));
  handle(pages.activeTerminal, (_event, workspace, id) => pluginPages.noteTerminal(workspaceKey.parse(workspace), workspaceKey.nullable().parse(id)));
  handle(pages.answer, (event, id, raw) => pluginPages.answer(BrowserWindow.fromWebContents(event.sender)!, z.string().uuid().parse(id),
    z.union([z.null(), z.boolean(), z.object({ paths: z.array(z.string().max(8192)).min(1).max(32) }).strict(),
      z.object({ bracketedPaste: z.boolean() }).strict()]).parse(raw)));
  handle(pages.configuration, async (_event, id) => pluginData.configuration((await installedPage(id)).id));
  handle(pages.configure, async (_event, id, raw) => {
    const manifest = await installedPage(id);
    await pluginData.configure(manifest, configurationSchema.parse(raw));
    pluginPages.invalidate(manifest.id);
  });
  handle(pages.clearStorage, async (_event, id) => pluginData.clear((await installedPage(id)).id));
  handle(pages.restoreData, async (_event, id, restore) => pluginData.restore((await installedPage(id)).id, z.boolean().parse(restore)));
  const pluginRuns = new Map<string, AbortController>();
  handle(pluginChannels.runAction, async (event, raw) => {
    const input = runActionSchema.parse(raw);
    const owner = BrowserWindow.fromWebContents(event.sender)!;
    const key = `${event.sender.id}:${input.requestId ?? "legacy"}`;
    if (pluginRuns.has(key)) throw new Error("Plugin request already running");
    const controller = new AbortController();
    const abort = () => controller.abort();
    pluginRuns.set(key, controller);
    owner.once("closed", abort);
    event.sender.once("render-process-gone", abort);
    event.sender.once("destroyed", abort);
    try { return await plugins.runAction(input, controller.signal); }
    finally {
      owner.removeListener("closed", abort);
      event.sender.removeListener("render-process-gone", abort);
      event.sender.removeListener("destroyed", abort);
      pluginRuns.delete(key);
    }
  });
  handle(pluginChannels.cancelAction, (event, id) => {
    pluginRuns.get(`${event.sender.id}:${pluginRequestIdSchema.parse(id)}`)?.abort();
  });
  handle(channels.writeClipboard, (_event, text) => clipboard.writeText(z.string().max(2_000_000).parse(text)));
  handle(channels.browseWorkspaceFiles, (_event, input) => service.browseWorkspaceFiles(browseWorkspaceFilesSchema.parse(input)));
  handle(channels.cancelWorkspaceFileDownload, (event, input) => {
    const requestId = workspaceFileDownloadIdSchema.parse(input);
    const download = activeDownloads.get(event.sender.id);
    if (download?.requestId === requestId) download.controller.abort();
  });
  handle(channels.downloadWorkspaceFile, async (event, input) => {
    const { requestId, source } = downloadWorkspaceFileSchema.parse(input);
    const senderId = event.sender.id;
    if (activeDownloads.has(senderId)) throw new Error("A file download is already in progress");
    const owner = BrowserWindow.fromWebContents(event.sender)!;
    const controller = new AbortController();
    activeDownloads.set(senderId, { requestId, controller });
    const abort = (): void => controller.abort();
    owner.once("closed", abort);
    event.sender.once("destroyed", abort);
    event.sender.once("render-process-gone", abort);
    event.sender.once("did-start-loading", abort);
    try {
      return await downloads.download(source, async (name) => {
        const result = await dialog.showSaveDialog(owner, {
          title: "Download file",
          defaultPath: join(app.getPath("downloads"), name),
          buttonLabel: "Save",
          properties: ["createDirectory", "showOverwriteConfirmation"]
        });
        return result.canceled ? null : result.filePath ?? null;
      }, controller.signal, bytesWritten => {
        if (!event.sender.isDestroyed() && !controller.signal.aborted) {
          event.sender.send(channels.workspaceFileDownloadProgress, { requestId, bytesWritten });
        }
      });
    } finally {
      activeDownloads.delete(senderId);
      owner.removeListener("closed", abort);
      event.sender.removeListener("destroyed", abort);
      event.sender.removeListener("render-process-gone", abort);
      event.sender.removeListener("did-start-loading", abort);
    }
  });
  handle(channels.browserSnapshot, (_event, id) => browsers.capture(nativePaneIdSchema.parse(id)));
  handle(channels.createBrowser, (_event, input) => service.createBrowser(createBrowserSchema.parse(input)));
  handle(channels.navigateBrowser, (_event, input) => { const parsed = navigateBrowserSchema.parse(input); return browsers.navigate(parsed.id, parsed.url); });
  handle(channels.closeBrowser, (_event, id) => service.closeBrowser(sessionIdSchema.parse(id)));
  handle(channels.reorderWorkspaceTabs, (_event, input) => service.reorderWorkspaceTabs(reorderWorkspaceTabsSchema.parse(input)));
  handle(channels.browserLayout, (_event, input) => browsers.setLayout(browserLayoutSchema.parse(input)));
  handle(channels.browserDownloads, () => browsers.downloads.snapshot());
  handle(channels.revealBrowserDownload, async (_event, id) => {
    shell.showItemInFolder(await browsers.downloads.completedPath(z.string().uuid().parse(id)));
  });
  handle(channels.browserStates, () => browsers.states());
  handle(channels.tunnelStatuses, () => service.tunnelStatuses());
  handle(channels.browserCommand, (_event, input) => { const parsed = browserCommandSchema.parse(input); browsers.command(parsed.id, parsed.command); });
  handle(channels.openDocumentLink, (_event, url) => shell.openExternal(documentLinkSchema.parse(url)));
  on(channels.finishDocumentClose, (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    if (owner) finishDocumentClose(owner);
  });
  handle(channels.snapshot, () => service.snapshot());
  handle(channels.createTodo, async (_event, input) => { await service.createTodo(createTodoSchema.parse(input)); });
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
  handle(channels.rememberSelection, (_event, input) => service.rememberSelection(rememberSelection.parse(input)));
  handle(channels.saveWorkThreadDocument, (_event, input) => service.saveWorkThreadDocument(saveWorkThreadDocumentSchema.parse(input)));
  handle(channels.reorderWorkThreads, (_event, input) => service.reorderWorkThreads(reorderWorkThreadsSchema.parse(input)));
  handle(channels.setWorkspacePinned, (_event, input) => service.setWorkspacePinned(setWorkspacePinnedSchema.parse(input)));
  handle(channels.setWorkThreadColor, (_event, input) => service.setWorkThreadColor(setWorkThreadColorSchema.parse(input)));
  handle(channels.setWorkThreadAutonomy, (_event, input) => service.setWorkThreadAutonomy(setWorkThreadAutonomySchema.parse(input)));
  handle(channels.setWorkThreadPinned, (_event, input) => service.setWorkThreadPinned(setWorkThreadPinnedSchema.parse(input)));
  handle(channels.rotateWeeklyDocument, (_event, raw) => {
    const { id, revision } = rotateWeeklyDocumentSchema.parse(raw);
    return service.rotateWeeklyDocument(id, revision);
  });
  handle(channels.readWeeklyArchive, (_event, raw) => {
    const { id, week } = readWeeklyArchiveSchema.parse(raw);
    return service.readWeeklyArchive(id, week);
  });
  handle(channels.weeklyCommits, (_event, input) => service.weeklyCommits(weeklyCommitsSchema.parse(input)));
  handle(channels.inspectBranchCommits, (_event, id, refresh, previous) =>
    service.inspectBranchCommits(sessionIdSchema.parse(id), z.boolean().parse(refresh), z.string().max(4096).optional().parse(previous)));
  handle(channels.inspectWorkThreadFinish, (event, id, request) => service.inspectWorkThreadFinish(sessionIdSchema.parse(id), finishReporter(event, request)));
  handle(channels.finishWorkThread, (event, input, request) => service.finishWorkThread(finishWorkThreadSchema.parse(input), finishReporter(event, request)));
  handle(channels.configureThread, (_event, input) => service.configureThread(configureThreadSchema.parse(input)));
  handle(channels.startWorkThread, (_event, id) => service.startWorkThread(sessionIdSchema.parse(id)));
  handle(channels.setWorkThreadPlan, (_event, input) => service.setWorkThreadPlan(setWorkThreadPlanSchema.parse(input)));
  handle(channels.pendingWorkThread, (_event, input) => service.pendingWorkThread(pendingWorkThreadSchema.parse(input)));
  handle(channels.continueWorkThread, (_event, id) => service.continueWorkThread(sessionIdSchema.parse(id)));
  handle(channels.updateWorkThreadPendingNote, (_event, input) => service.updateWorkThreadPendingNote(pendingNoteSchema.parse(input)));
  handle(channels.reopenWorkThread, (_event, id) => service.reopenWorkThread(sessionIdSchema.parse(id)));
  handle(channels.deleteWorkThread, (_event, id) => service.deleteWorkThread(sessionIdSchema.parse(id)));
  handle(channels.createWorkspace, (_event, input) => service.createWorkspace(createWorkspaceSchema.parse(input)));
  const gitTrackingAction = z.enum(["check", "retry", "skip"]).optional();
  handle(channels.initializeWorkspaceDevice, (_event, id, action) => service.initializeWorkspaceDevice(sessionIdSchema.parse(id), gitTrackingAction.parse(action)));
  handle(channels.initializeDevice, (_event, id, action) => service.initializeDevice(sessionIdSchema.parse(id), gitTrackingAction.parse(action)));
  handle(channels.listWorkspaceLinkCandidates, (_event, input) => service.listWorkspaceLinkCandidates(workspaceLinkInputSchema.parse(input)));
  handle(channels.renameWorkspace, (_event, input) => service.renameWorkspace(renameWorkspaceSchema.parse(input)));
  handle(channels.deleteWorkspace, (_event, workspaceId, force) => service.deleteWorkspace(sessionIdSchema.parse(workspaceId), Boolean(force)));
  handle(channels.inspectWorkspaceDeletion, (_event, workspaceId) => service.inspectWorkspaceDeletion(sessionIdSchema.parse(workspaceId)));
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
  handle(channels.unlinkCodexSession, (_event, input) => service.unlinkCodexSession(unlinkCodexSessionSchema.parse(input)));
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
  handle(channels.killSession, async (_event, input, forceInput) => {
    const id = sessionIdSchema.parse(input);
    const force = z.boolean().optional().parse(forceInput) ?? false;
    if (closingTerminals.has(id)) return;
    closingTerminals.add(id);
    try {
      return await requestTerminalClose(service, id, force);
    } finally {
      closingTerminals.delete(id);
    }
  });
  handle(channels.renameSession, (_event, input) => service.renameSession(renameSessionSchema.parse(input)));
  return handle;
}
