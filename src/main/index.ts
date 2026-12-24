import { PersonalAgent } from "./application/personal-agent";
import { BrowserRuntime } from "./runtime/browser-runtime";
import { createFilePreviewPlugin, filePreviewProtocol } from "../../plugins/official/file-preview/main";
import { app, BrowserWindow, dialog, nativeTheme, net, powerMonitor, protocol, safeStorage } from "electron";
import { GitHostingStore } from "./persistence/git-hosting-store";
import { SshCredentialStore } from "./persistence/ssh-credential-store";
import { configureSshAuthentication } from "./runtime/ssh-auth";
import { GitHostingService } from "./application/git-hosting-service";
import { join } from "node:path";
import { applicationUserDataPath } from "./application-paths";
import { WorkspaceService } from "./application/workspace-service";
import { registerIpcHandlers } from "./ipc/register-handlers";
import { createApplicationMenu } from "./menu/create-application-menu";
import { JsonStore } from "./persistence/json-store";
import { createMainWindow } from "./windows/create-main-window";
import { channels } from "../shared/contract";
import { DeviceCodexInstaller } from "./runtime/codex-recording";
import { TerminalRuntime } from "./runtime/terminal-runtime";
import planningSkill from "../../skills/plan-superthread-okr/SKILL.md?raw";
import { terminalCloseOptions } from "./application/terminal-close-confirmation";
import { UpdateService } from "./application/update-service";
import startPluginWorker from "./plugins/plugin-worker?nodeWorker";
import { PluginManager } from "./plugins/plugin-manager";
import { PluginStore } from "./plugins/plugin-store";
import { PluginRuntime } from "./plugins/plugin-runtime";
import { pluginContext, pluginWorkspaceScope } from "./plugins/plugin-context";
import { PluginPages, PLUGIN_SCHEME } from "./plugins/plugin-pages";
import { PluginData } from "./plugins/plugin-data";
import { pluginChannels } from "../shared/plugins/contract";
import { WindowsTerminalService } from "./application/windows-terminal-service";

let mainWindow: BrowserWindow | null = null;
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}
protocol.registerSchemesAsPrivileged([filePreviewProtocol,
  { scheme: PLUGIN_SCHEME, privileges: { standard: true, secure: true } }]);

// Keep development and packaged builds on the same persistent application data.
app.setPath("userData", applicationUserDataPath(app.getPath("appData")));
app.setName("Super Thread");
nativeTheme.themeSource = "dark";

if (hasSingleInstanceLock) void app.whenReady().then(async () => {
  if (process.platform === "darwin") {
    app.dock.setIcon(join(process.resourcesPath, "icon.png"));
  }

  const hosting = new GitHostingService(new GitHostingStore(join(app.getPath("userData"), "git-hosting.json"), safeStorage), (url, init) => net.fetch(url, init));
  const sshCredentials = new SshCredentialStore(join(app.getPath("userData"), "ssh-credentials.json"), safeStorage);
  await sshCredentials.initialize();
  configureSshAuthentication((connection) => sshCredentials.environment(connection));
  const userData = app.getPath("userData");
  const windowsTerminal = process.platform === "win32" ? new WindowsTerminalService() : undefined;
  const terminals = new TerminalRuntime(undefined, undefined, undefined, planningSkill, undefined, windowsTerminal?.usesPowerShell);
  const workspaceStore = new JsonStore(join(userData, "workspace-runtime.json"));
  const service = new WorkspaceService(workspaceStore, terminals, undefined, undefined, undefined, undefined, new DeviceCodexInstaller(planningSkill), hosting, sshCredentials, true,
    windowsTerminal);
  await service.initialize();
  const browsers = new BrowserRuntime(service);
  const filePreview = createFilePreviewPlugin(workspaceStore, service);
  const pluginRuntime = new PluginRuntime(startPluginWorker);
  const pluginData = new PluginData(join(app.getPath("userData"), "plugin-data"), safeStorage);
  let pluginPages: PluginPages;
  const plugins = new PluginManager(
    new PluginStore(app.getPath("userData")), pluginRuntime,
    id => pluginContext(service.snapshot(), id),
    id => { pluginPages?.invalidate(id); mainWindow?.webContents.send(pluginChannels.changed); },
    {
      scope: id => pluginWorkspaceScope(service.snapshot(), id),
      readMarkdown: (id, path, maxBytes, signal) => service.workspaceFiles(id).read(path, maxBytes, signal, "markdown")
    },
    [filePreview.installation],
    device => device?.type === "local" && process.platform === "win32"
  );
  service.setAgentResolver(async (id, deviceId) => {
    const agent = (await plugins.listAgents(service.snapshot().devices.find(device => device.id === deviceId))).find(item => item.id === id && item.enabled);
    return agent && { id: agent.id, pluginId: agent.pluginId, name: agent.name, command: agent.command, args: agent.args, check: agent.check };
  });
  pluginPages = new PluginPages(plugins, pluginData, service, terminals);
  service.on("changed", () => { plugins.reconcileWorkspaces(); pluginPages.reconcile(); });
  app.once("will-quit", () => pluginRuntime.shutdown());
  let quitRequested = false;
  const handle = registerIpcHandlers(service, (owner) => {
    if (quitRequested) app.quit();
    else owner.close();
  }, browsers, plugins, pluginPages, pluginData, filePreview.fileForDownload);
  const agent = new PersonalAgent(join(app.getPath("userData"), "personal-agent"), service);
  handle(channels.personalAgent, (event, input, token) => {
    if (!Number.isSafeInteger(token)) throw new Error("Invalid request ID.");
    return agent.request(input, progress => {
      if (!event.sender.isDestroyed()) event.sender.send(channels.agentProgress, token, progress);
    });
  });
  app.once("will-quit", () => agent.close());
  filePreview.registerHandlers(handle);
  powerMonitor.on("suspend", () => service.suspendTunnels());
  powerMonitor.on("resume", () => service.reconnectTunnels());
  app.once("will-quit", () => { service.shutdown(); void sshCredentials.close(); });
  let quitConfirmed = false;
  let quitChecking = false;
  app.on("before-quit", (event) => {
    if (quitConfirmed) { quitRequested = true; return; }
    event.preventDefault();
    if (quitChecking) return;
    quitRequested = false;
    quitChecking = true;
    void (async () => {
      const options = terminalCloseOptions(await service.inspectTerminalPrograms(), "quit");
      if (options) {
        const owner = BrowserWindow.getFocusedWindow() ?? mainWindow;
        const result = await (owner && !owner.isDestroyed() ? dialog.showMessageBox(owner, options) : dialog.showMessageBox(options));
        if (result.response !== 0) return;
      }
      quitConfirmed = true;
      app.quit();
    })().catch((error) => {
      dialog.showErrorBox("Could not check terminal activity", String(error));
    }).finally(() => {
      quitChecking = false;
    });
  });

  const openWindow = (): BrowserWindow => {
    mainWindow = createMainWindow();
    browsers.attach(mainWindow);
    pluginPages.attach(mainWindow);
    filePreview.attach(mainWindow);
    service.setWindowOpen(true);
    mainWindow.on("closed", () => {
      mainWindow = null;
      service.setWindowOpen(false);
    });
    return mainWindow;
  };

  service.on("changed", () => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(channels.dataChanged)));
  service.on("git-hosting-changed", () => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(channels.gitHostingChanged)));
  service.on("workspace-merge-request-changed", (operation) => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(channels.workspaceMergeRequestChanged, operation)));
  service.on("work-thread-creation-changed", (state) => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(channels.workThreadCreationChanged, state)));
  service.on("tunnels-changed", () => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(channels.tunnelsChanged)));
  service.on("terminal-output", (event) => BrowserWindow.getAllWindows().forEach((window) => window.webContents.send(channels.terminalOutput, event)));
  const updates = new UpdateService(() => mainWindow);
  createApplicationMenu(() => mainWindow, () => { void updates.check(true); });
  openWindow();
  updates.start();

  app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) openWindow(); });
}).catch(error => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error("Super Thread failed to start", message);
  dialog.showErrorBox("Super Thread could not start", message);
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
