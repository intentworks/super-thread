import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { ServerDeployment } from "./application/server-deployment";
import { SelectionOrganizer } from "./application/selection-organizer";
import { ContextTransfer } from "./application/context-transfer";
import { ServerMode } from "./application/server-mode";
import { BrowserRuntime } from "./runtime/browser-runtime";
import { createFilePreviewPlugin, filePreviewProtocol } from "../../plugins/official/file-preview/main";
import { app, BrowserWindow, dialog, nativeTheme, net, powerMonitor, protocol, safeStorage, type MessageBoxOptions } from "electron";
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
import { createHash, randomUUID } from "node:crypto";
import { QuitDecision } from "./application/terminal-close-confirmation";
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

function createServerStartupWindow() {
  const window = new BrowserWindow({
    width: 440,
    height: 190,
    resizable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    show: false,
    title: "Checking Server",
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  void window.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(`<!doctype html>
    <html><head><meta charset="utf-8"><style>
      *{box-sizing:border-box}body{margin:0;background:#17191c;color:#f4f5f6;font:14px -apple-system,BlinkMacSystemFont,sans-serif}
      main{padding:34px 32px}h1{font-size:18px;font-weight:600;margin:0 0 12px}p{color:#c2c6ca;line-height:1.5;margin:0}
      .row{display:flex;align-items:center;gap:12px;margin-bottom:10px}.spinner{width:18px;height:18px;border:2px solid #59616a;border-top-color:#78a9ff;border-radius:50%;animation:spin 1s linear infinite}
      @keyframes spin{to{transform:rotate(360deg)}}
    </style></head><body><main><div class="row"><span class="spinner"></span><h1>Checking Server version</h1></div>
    <p id="startup-status">Comparing Server bundle versions…</p></main></body></html>`)).catch(error => {
    if (!window.isDestroyed()) console.error("Could not load Server startup window", error);
  });
  window.once("ready-to-show", () => {
    if (!window.isDestroyed()) window.show();
  });
  return window;
}
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();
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
  const serverBundle = await readFile(fileURLToPath(new URL("../server.mjs", import.meta.url)));
  const serverBundleDigest = createHash("sha256").update(serverBundle).digest("hex");
  const deployment = new ServerDeployment(
    () => workspaceStore.snapshot().connections,
    async () => serverBundle
  );
  let startupWindow: BrowserWindow | undefined;
  const showServerProgress = (step: string) => {
    if (!startupWindow || startupWindow.isDestroyed()) return;
    startupWindow.setTitle(step);
    void startupWindow.webContents.executeJavaScript(
      `document.getElementById("startup-status").textContent = ${JSON.stringify(step)}`
    ).catch(() => {});
  };
  const updateServer = async (deviceId: string) => {
    let state = await deployment.request({ action: "deploy", deviceId });
    showServerProgress(state.step || "Deploying current Server bundle…");
    const deadline = Date.now() + 125_000;
    while (state.phase === "running" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      state = await deployment.request({ action: "status", deviceId });
      showServerProgress(state.step || "Deploying current Server bundle…");
    }
    if (state.phase !== "ready")
      throw Error(`Server update failed at ${state.step || "deployment"}. Open Settings → Server for details.`);
  };
  const agent = new ServerMode(userData, workspaceStore, undefined, updateServer, undefined, serverBundleDigest);
  app.once("will-quit", () => {
    deployment.close();
    agent.close();
    void sshCredentials.close();
  });
  startupWindow = agent.requiresStartupServerCheck ? createServerStartupWindow() : undefined;
  const dismissStartupWindow = () => {
    // The progress window is deliberately non-closable. macOS can ignore close() on it.
    if (startupWindow && !startupWindow.isDestroyed()) startupWindow.destroy();
  };
  app.once("before-quit", dismissStartupWindow);
  while (true) {
    try {
      await agent.initialize();
      if (startupWindow?.isDestroyed()) return;
      break;
    } catch (error) {
      if (startupWindow?.isDestroyed()) return;
      const reason = error instanceof Error ? error.message : String(error);
      const options: MessageBoxOptions = {
        type: "error",
        title: "Server verification failed",
        message: "Super Thread could not verify the Server version.",
        detail: `${reason}\n\nThe workbench will stay locked until verification succeeds. Retry the deployment or quit Super Thread.`,
        buttons: ["Retry", "Quit Super Thread"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      };
      const choice = startupWindow
        ? await dialog.showMessageBox(startupWindow, options)
        : await dialog.showMessageBox(options);
      if (startupWindow?.isDestroyed()) return;
      if (choice.response === 1) {
        app.quit();
        return;
      }
    }
  }
  const service = new WorkspaceService(workspaceStore, terminals, undefined, undefined, undefined, undefined, new DeviceCodexInstaller(planningSkill), hosting, sshCredentials, true,
    windowsTerminal);
  await service.initialize();
  if (startupWindow?.isDestroyed()) return;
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
  const organizer = new SelectionOrganizer(join(app.getPath("userData"), "personal-agent"));
  const owners = new WeakSet<Electron.WebContents>();
  handle(channels.organizeSelection, (event, input) => {
    if (!owners.has(event.sender)) {
      owners.add(event.sender);
      event.sender.on("destroyed", () => organizer.close());
      event.sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) organizer.close();
      });
    }
    return organizer.request(input);
  });
  app.once("will-quit", () => organizer.close());
  const transfers = new WeakMap<Electron.WebContents, ContextTransfer>();
  handle(channels.contextTransfer, (event, input) => {
    let transfer = transfers.get(event.sender);
    if (!transfer) {
      transfer = new ContextTransfer(() => service.snapshot(), terminals);
      transfers.set(event.sender, transfer);
      event.sender.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) transfers.delete(event.sender);
      });
    }
    return transfer.request(input);
  });
  service.on("changed", () => deployment.reconcile());
  handle(channels.serverDeployment, (_event, input) => deployment.request(input));
  handle(channels.threadTasks, (_event, input) => agent.tasks(input));
  handle(channels.serverMode, (_event, input) => agent.command(input));
  handle(channels.personalAgent, (_event, input) => agent.request(input));
  service.setMemoryReader(agent);
  agent.tick();
  powerMonitor.on("resume", () => agent.tick());
  filePreview.registerHandlers(handle);
  powerMonitor.on("suspend", () => service.suspendTunnels());
  powerMonitor.on("resume", () => service.reconnectTunnels());
  app.once("will-quit", () => service.shutdown());
  const decision = new QuitDecision();
  handle(channels.quitDecision, (event, id, confirmed) => decision.answer(event.sender.id, id, confirmed));
  let quitConfirmed = false;
  let quitChecking = false;
  app.on("before-quit", (event) => {
    if (quitConfirmed) { quitRequested = true; return; }
    event.preventDefault();
    if (quitChecking) return;
    quitRequested = false;
    quitChecking = true;
    void (async () => {
      const inspection = await service.inspectTerminalPrograms();
      if (inspection.running.length || inspection.unchecked.length) {
        const owner = mainWindow ?? openWindow();
        if (owner.isMinimized()) owner.restore();
        owner.show();
        owner.focus();
        const contents = owner.webContents;
        const sender = contents.id;
        const id = randomUUID();
        const response = decision.wait(sender, id);
        const cancel = () => decision.answer(sender, id, false);
        const show = () => contents.send(channels.quitPrompt, { ...inspection, id });
        contents.once("destroyed", cancel);
        contents.once("render-process-gone", cancel);
        contents.once("did-fail-load", cancel);
        contents.once("did-start-loading", cancel);
        try {
          if (contents.isLoadingMainFrame()) contents.once("did-finish-load", show);
          else show();
          if (!await response) return;
        } finally {
          contents.off("destroyed", cancel);
          contents.off("render-process-gone", cancel);
          contents.off("did-fail-load", cancel);
          contents.off("did-start-loading", cancel);
          contents.off("did-finish-load", show);
        }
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
  // Keep a native window alive through the handoff so Windows doesn't quit on window-all-closed.
  app.off("before-quit", dismissStartupWindow);
  dismissStartupWindow();
  startupWindow = undefined;
  updates.start();

  const showWorkbench = () => {
    if (quitRequested) return;
    const window = mainWindow ?? openWindow();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };
  app.on("activate", showWorkbench);
  app.on("second-instance", showWorkbench);
}).catch(error => {
  const message = error instanceof Error ? error.stack || error.message : String(error);
  console.error("Super Thread failed to start", message);
  dialog.showErrorBox("Super Thread could not start", message);
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
