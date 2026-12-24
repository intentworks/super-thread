import { attachWorkspaceShortcuts } from "./workspace-shortcuts";
import { channels } from "../../shared/contract";
import { BrowserWindow } from "electron";
import { join } from "node:path";

export function createMainWindow(): BrowserWindow {
  const windows = process.platform === "win32";
  const window = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 880,
    minHeight: 560,
    show: false,
    backgroundColor: "#181818",
    ...(windows ? { frame: true, titleBarStyle: "default" as const } : { titleBarStyle: "hidden" as const, frame: false, trafficLightPosition: { x: 16, y: 12 } }),
    acceptFirstMouse: true,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      // Electron's sandboxed preload loader does not support this ESM bundle.
      // contextIsolation + no Node integration still keeps the renderer isolated.
      sandbox: false
    }
  });

  attachWorkspaceShortcuts(window, window.webContents);
  window.on("blur", () => window.webContents.send(channels.workspaceShortcut, { commandHeld: false }));
  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  if (process.env.ELECTRON_RENDERER_URL) window.loadURL(process.env.ELECTRON_RENDERER_URL);
  else window.loadFile(join(__dirname, "../renderer/index.html"));
  return window;
}
