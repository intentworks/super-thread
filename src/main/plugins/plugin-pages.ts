import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { ipcMain, session, WebContentsView, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { z } from "zod";
import type { BrowserLayoutInput, PluginTab } from "../../shared/domain";
import { jsonValue, pluginPageChannels as channels, type PluginPrompt, type PromptAnswer } from "../../shared/plugins/page-contract";
import type { PageManifest } from "../../shared/plugins/manifest";
import type { WorkspaceService } from "../application/workspace-service";
import type { TerminalRuntime } from "../runtime/terminal-runtime";
import { attachWorkspaceShortcuts } from "../windows/workspace-shortcuts";
import { pluginContext, pluginWorkspaceScope } from "./plugin-context";
import type { PluginData } from "./plugin-data";
import { pluginRequest, requestSchema } from "./plugin-http";
import type { PluginManager } from "./plugin-manager";

export const PLUGIN_SCHEME = "superthread-plugin";
const mime: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
  gif: "image/gif", webp: "image/webp", avif: "image/avif", svg: "image/svg+xml", ico: "image/x-icon",
  woff: "font/woff", woff2: "font/woff2", wasm: "application/wasm", txt: "text/plain; charset=utf-8"
};
// Peer connections use Chromium's transport outside the page's fetch policy.
const pageGuard = `for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection"]) {
  Object.defineProperty(globalThis, name, { value: undefined, writable: false, configurable: false });
}`;
const pageGuardHash = createHash("sha256").update(pageGuard).digest("base64");
const CSP = `default-src 'none'; script-src 'self' 'sha256-${pageGuardHash}'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; connect-src 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`;
const pathSchema = z.string().min(1).max(8192).refine(path =>
  path.split("/").every(part => part && part !== "." && part !== ".." && !/[\\\\\x00-\x1f]/.test(part)), "Invalid relative path");
const fileReference = z.object({ id: z.string().uuid() }).passthrough();
const storageKey = z.string().min(1).max(128).refine(key => !["__proto__", "prototype", "constructor"].includes(key));
const fileEntry = z.object({ name: z.string(), kind: z.enum(["file", "directory"]) });
const bytesSchema = z.instanceof(Uint8Array).refine(data => data.byteLength <= 8 * 1024 * 1024, "File exceeds 8 MiB");
type PromptDetails = PluginPrompt extends infer P ? P extends PluginPrompt ? Omit<P, "id" | "plugin" | "workspaceId" | "pageId"> : never : never;

interface Grant {
  id: string;
  name: string;
  path: string;
  kind: "file" | "directory";
  writable: boolean;
}
interface Page {
  id: string;
  workspaceId: string;
  revision: string;
  manifest: PageManifest;
  scope: string;
  url: string;
  window: BrowserWindow;
  view: WebContentsView;
  env: Readonly<Record<string, string>>;
  origins: ReadonlySet<string>;
  controller: AbortController;
  grants: Map<string, Grant>;
  versions: Map<string, string | null>;
  requests: Map<string, AbortController>;
  busy: number;
  visible: boolean;
  prompt?: { id: string; resolve: (answer: PromptAnswer) => void };
}

export class PluginPages {
  private readonly writing = new Set<string>();
  private readonly pages = new Map<string, Page>();
  private readonly bySender = new Map<number, Page>();
  private readonly terminalsByWorkspace = new Map<string, string>();
  private readonly terminalGenerations = new Map<string, number>();

  constructor(private readonly plugins: PluginManager, private readonly data: PluginData,
    private readonly service: WorkspaceService, private readonly terminals: TerminalRuntime) {
    ipcMain.handle(channels.invoke, async (event, method: unknown, args: unknown) => {
      const page = this.sender(event);
      if (page.busy >= 8) throw new Error("Too many plugin operations");
      page.busy++;
      try { return await this.invoke(page, z.string().max(64).parse(method), z.array(z.unknown()).max(4).parse(args)); }
      finally { page.busy--; }
    });
    ipcMain.on(channels.environment, event => {
      try { event.returnValue = this.sender(event).env; }
      catch { event.returnValue = {}; }
    });
  }

  attach(window: BrowserWindow) {
    const destroyOwned = () => {
      for (const page of this.pages.values()) if (page.window === window) this.destroy(page.id);
      this.terminalsByWorkspace.clear();
      this.terminalGenerations.clear();
    };
    window.once("closed", destroyOwned);
    window.webContents.on("render-process-gone", destroyOwned);
    window.webContents.on("did-start-loading", destroyOwned);
  }

  private sender(event: Pick<IpcMainInvokeEvent, "sender" | "senderFrame">) {
    const page = this.bySender.get(event.sender.id);
    if (!page || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== page.url) {
      throw new Error("Untrusted plugin page");
    }
    this.verify(page);
    return page;
  }

  private verify(page: Page) {
    page.controller.signal.throwIfAborted();
    if (!this.plugins.pageAvailable(page.manifest.id, page.revision)) throw new Error("Plugin changed");
    if (this.getScope(page.workspaceId) !== page.scope) throw new Error("Workspace changed");
  }

  private getScope(workspaceId: string) {
    const snapshot = this.service.snapshot();
    const workspace = snapshot.workspaces.find(item => item.id === workspaceId);
    if (workspace?.workThreadId && !snapshot.workThreads.some(thread => thread.id === workspace.workThreadId && thread.status === "active")) {
      throw new Error("Continue the work thread to use this plugin");
    }
    return pluginWorkspaceScope(snapshot, workspaceId);
  }

  async open(window: BrowserWindow, input: { pluginId: string; revision: string; workspaceId: string; tabId?: string }) {
    const scope = this.getScope(input.workspaceId);
    const { manifest, assets } = await this.plugins.page(input.pluginId, input.revision);
    const environment = await this.data.environment(manifest);
    let tab: PluginTab | undefined;
    if (manifest.display === "tab") {
      if (input.tabId) {
        tab = this.service.snapshot().pluginTabs?.find(item => item.id === input.tabId &&
          item.workspaceId === input.workspaceId && item.pluginId === input.pluginId);
        if (!tab) throw new Error("Plugin tab is unavailable");
      } else tab = await this.service.openPluginTab(input.workspaceId, input.pluginId);
    } else if (input.tabId) throw new Error("This plugin opens in a dialog");
    // Revalidate after the tab store or keychain yielded.
    if (!this.plugins.pageAvailable(input.pluginId, input.revision)) throw new Error("Plugin page changed");
    if (window.isDestroyed() || this.getScope(input.workspaceId) !== scope) throw new Error("Plugin workspace changed");
    const id = tab?.id ?? randomUUID();
    if (this.pages.get(id)?.revision === input.revision) return { pageId: id, tab };
    this.destroy(id);
    const isolated = session.fromPartition("plugin-" + randomUUID());
    isolated.setPermissionCheckHandler(() => false);
    isolated.setPermissionRequestHandler((_source, _permission, callback) => callback(false));
    isolated.setDevicePermissionHandler(() => false);
    isolated.on("will-download", event => event.preventDefault());
    const origin = `${PLUGIN_SCHEME}://${randomUUID()}`;
    const view = new WebContentsView({ webPreferences: {
      session: isolated, preload: join(__dirname, "../preload/plugin-page.cjs"),
      sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false, webSecurity: true, webviewTag: false, navigateOnDragDrop: false
    } });
    const page: Page = {
      id, workspaceId: input.workspaceId, revision: input.revision, manifest, scope,
      url: `${origin}/${manifest.main.replace(/\+/g, "%2B")}`, window, view,
      env: environment.values, origins: new Set([...(manifest.network?.origins ?? []), ...environment.origins]),
      controller: new AbortController(), grants: new Map(), versions: new Map(), requests: new Map(), busy: 0, visible: false
    };
    this.pages.set(id, page);
    this.bySender.set(view.webContents.id, page);
    const contents = view.webContents;
    view.setVisible(false);
    window.contentView.addChildView(view);
    isolated.webRequest.onBeforeRequest((details, callback) => {
      callback({ cancel: !details.url.startsWith(origin + "/") && !details.url.startsWith("data:") && !details.url.startsWith("blob:" + origin + "/") });
    });
    isolated.protocol.handle(PLUGIN_SCHEME, request => {
      const url = new URL(request.url);
      const path = decodeURIComponent(url.pathname.slice(1));
      const asset = request.method === "GET" && request.url.startsWith(origin + "/") && assets.get(path);
      const bytes = path.endsWith(".html") && asset
        ? Buffer.concat([Buffer.from(`<!doctype html><script>${pageGuard}</script>`), asset]) : asset;
      return bytes ? new Response(Uint8Array.from(bytes), { headers: {
        "Content-Type": mime[path.split(".").at(-1)?.toLowerCase() ?? ""] ?? "application/octet-stream",
        "Content-Security-Policy": CSP,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store"
      } }) : new Response(null, { status: 404 });
    });
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", event => event.preventDefault());
    contents.on("will-frame-navigate", event => event.preventDefault());
    contents.on("will-redirect", event => event.preventDefault());
    contents.on("will-prevent-unload", event => event.preventDefault());
    contents.on("render-process-gone", () => this.destroy(id));
    if (manifest.display === "tab") attachWorkspaceShortcuts(window, contents);
    else contents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape" && !page.prompt) {
        event.preventDefault();
        this.destroy(id);
        if (!window.isDestroyed()) window.webContents.send(channels.closed, id);
      }
    });
    try { await contents.loadURL(page.url); }
    catch (error) { this.destroy(id); throw error; }
    return { pageId: id, tab };
  }

  layout(window: BrowserWindow, input: BrowserLayoutInput & { focus?: boolean }) {
    if (!input.id) return;
    const page = this.pages.get(input.id);
    if (page?.window !== window) return;
    const [width = 0, height = 0] = window.getContentSize();
    const { bounds } = input;
    if (!bounds.width || !bounds.height || page.prompt) { page.view.setVisible(false); page.visible = false; return; }
    const x = Math.min(Math.max(0, Math.floor(bounds.x)), width);
    const y = Math.min(Math.max(0, Math.floor(bounds.y)), height);
    page.view.setBounds({ x, y, width: Math.min(Math.floor(bounds.width), width - x), height: Math.min(Math.floor(bounds.height), height - y) });
    page.visible = true;
    page.view.setVisible(true);
    if (input.focus && !page.prompt) page.view.webContents.focus();
  }

  destroy(id: string) {
    const page = this.pages.get(id);
    if (!page) return;
    this.pages.delete(id);
    this.bySender.delete(page.view.webContents.id);
    page.controller.abort();
    this.finishPrompt(page, null, true);
    const isolated = page.view.webContents.session;
    isolated.protocol.unhandle(PLUGIN_SCHEME);
    isolated.webRequest.onBeforeRequest(null);
    if (!page.window.isDestroyed()) page.window.contentView.removeChildView(page.view);
    page.view.webContents.close();
    void isolated.clearStorageData().catch(() => {});
  }

  invalidate(pluginId: string) {
    for (const page of this.pages.values()) {
      if (page.manifest.id !== pluginId) continue;
      this.destroy(page.id);
      if (!page.window.isDestroyed()) page.window.webContents.send(channels.closed, page.id);
    }
  }

  reconcile() {
    for (const page of this.pages.values()) {
      try { this.verify(page); }
      catch {
        this.destroy(page.id);
        if (!page.window.isDestroyed()) page.window.webContents.send(channels.closed, page.id);
      }
    }
  }

  noteTerminal(workspaceId: string, id: string | null) {
    if (!id) return;
    if (!this.service.snapshot().sessions.some(item => item.id === id && item.workspaceId === workspaceId)) return;
    if (this.terminalsByWorkspace.get(workspaceId) !== id) {
      this.terminalsByWorkspace.set(workspaceId, id);
      this.terminalGenerations.set(workspaceId, (this.terminalGenerations.get(workspaceId) ?? 0) + 1);
    }
  }

  answer(owner: BrowserWindow, id: string, answer: PromptAnswer) {
    const page = [...this.pages.values()].find(item => item.window === owner && item.prompt?.id === id);
    if (page) this.finishPrompt(page, answer);
  }

  private finishPrompt(page: Page, answer: PromptAnswer, cancelled = false) {
    if (!page.prompt) return;
    const { id, resolve } = page.prompt;
    page.prompt = undefined;
    if (cancelled && !page.window.isDestroyed()) page.window.webContents.send(channels.prompt, { id, kind: "cancel" });
    resolve(answer);
  }

  private prompt(page: Page, details: PromptDetails): Promise<PromptAnswer> {
    if (!page.visible || page.window.isDestroyed() || !page.window.isVisible() || page.window.isMinimized()) throw new Error("Open the plugin to continue");
    if ([...this.pages.values()].some(item => item.window === page.window && item.prompt)) throw new Error("Another plugin confirmation is open");
    page.visible = false;
    page.view.setVisible(false);
    page.window.webContents.focus();
    return new Promise(resolve => {
      const id = randomUUID();
      page.prompt = { id, resolve };
      page.window.webContents.send(channels.prompt, { id, plugin: page.manifest.name, workspaceId: page.workspaceId, pageId: page.id, ...details });
    });
  }

  private permit(page: Page, permission: PageManifest["permissions"][number]) {
    if (!page.manifest.permissions.includes(permission)) throw new Error(`Plugin permission required: ${permission}`);
  }

  private grant(page: Page, path: string, kind: Grant["kind"], writable: boolean) {
    if (page.grants.size >= 4096) throw new Error("Too many open file handles");
    const grant = { id: randomUUID(), path, name: path === "." ? "Workspace" : path.split("/").at(-1)!, kind, writable };
    page.grants.set(grant.id, grant);
    return { id: grant.id, name: grant.name, kind };
  }

  private target(page: Page, reference: unknown, child: unknown) {
    const grant = page.grants.get(fileReference.parse(reference).id);
    if (!grant) throw new Error("File authorization expired");
    if (child === undefined) return grant;
    if (grant.kind !== "directory") throw new Error("Select a directory for relative access");
    const name = pathSchema.parse(child);
    return { ...grant, path: grant.path === "." ? name : `${grant.path}/${name}`, kind: "file" as const };
  }

  private async chooseFile(page: Page, kind: "file" | "files" | "directory" | "save", raw: unknown) {
    const writable = kind === "save" || z.enum(["read", "write"]).default("read").parse(raw) === "write";
    this.permit(page, writable ? "files.write" : "files.read");
    const answer = await this.prompt(page, { kind, writable });
    if (!answer || typeof answer !== "object" || !("paths" in answer)) return null;
    this.verify(page);
    const runtime = this.service.workspaceFiles(page.workspaceId);
    const grants: Array<ReturnType<PluginPages["grant"]>> = [];
    for (const raw of answer.paths) {
      const path = raw === "." && kind === "directory" ? "." : pathSchema.parse(raw);
      if (kind === "directory") await runtime.pluginFile("list", path, page.controller.signal);
      else if (writable) {
        const version = z.string().nullable().parse(await runtime.pluginFile("version", path, page.controller.signal));
        if (version === null && kind !== "save") throw new Error("File no longer exists");
        page.versions.set(path, version);
      }
      grants.push(this.grant(page, path, kind === "directory" ? "directory" : "file", writable));
    }
    return kind === "files" ? grants : grants[0] ?? null;
  }

  private async fileOperation(page: Page, method: string, args: unknown[]) {
    const [reference, child, value] = args;
    if (["file", "files", "directory", "save"].includes(method)) {
      return this.chooseFile(page, method as "file" | "files" | "directory" | "save", reference);
    }
    const runtime = this.service.workspaceFiles(page.workspaceId);
    const signal = page.controller.signal;
    const target = this.target(page, reference, child);
    switch (method) {
      case "list": {
        this.permit(page, "files.read");
        const entries = fileEntry.array().parse(await runtime.pluginFile("list", target.path, signal));
        return entries.filter(entry => pathSchema.safeParse(entry.name).success).map(entry =>
          this.grant(page, target.path === "." ? entry.name : `${target.path}/${entry.name}`, entry.kind, target.writable));
      }
      case "read": {
        this.permit(page, "files.read");
        const result = z.object({ data: z.string(), version: z.string() }).parse(await runtime.pluginFile("read", target.path, signal));
        page.versions.set(target.path, result.version);
        return Uint8Array.from(Buffer.from(result.data, "base64"));
      }
      case "create":
      case "write": {
        this.permit(page, "files.write");
        if (!target.writable || target.kind !== "file") throw new Error("Select a writable file or directory");
        const create = method === "create";
        const data = create ? "" : Buffer.from(bytesSchema.parse(value)).toString("base64");
        const key = JSON.stringify([page.workspaceId, target.path]);
        if (this.writing.has(key)) throw new Error("This file already has a pending write");
        this.writing.add(key);
        try {
          const current = z.string().nullable().parse(await runtime.pluginFile("version", target.path, signal));
          if (create && current !== null) throw new Error("File already exists");
          if (!create && page.versions.has(target.path) && page.versions.get(target.path) !== current) {
            throw new Error("File changed. Read or select it again before saving.");
          }
          if (!create && current !== null && await this.prompt(page, { kind: "overwrite", file: target.path }) !== true) {
            throw new Error("File overwrite cancelled");
          }
          this.verify(page);
          const version = z.string().parse(await runtime.pluginFile("write", target.path, signal, { version: current, data }));
          page.versions.set(target.path, version);
          return create ? this.grant(page, target.path, "file", true) : undefined;
        } finally { this.writing.delete(key); }
      }
      default: throw new Error("Unknown file operation");
    }
  }

  private async paste(page: Page, value: unknown) {
    this.permit(page, "terminal.input");
    const text = z.string().min(1).max(16_384).refine(input => !/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(input), "Use text without control characters").parse(value);
    const id = this.terminalsByWorkspace.get(page.workspaceId);
    const generation = this.terminalGenerations.get(page.workspaceId);
    const terminal = this.service.snapshot().sessions.find(item => item.id === id && item.workspaceId === page.workspaceId && item.status === "running");
    const write = terminal && this.terminals.preparePluginPaste(terminal.id);
    if (!terminal || !write) throw new Error("Activate a running terminal in this workspace first");
    const answer = await this.prompt(page, { kind: "terminal", terminalId: terminal.id, terminal: terminal.name, text });
    if (!answer || typeof answer !== "object" || !("bracketedPaste" in answer)) return false;
    this.verify(page);
    if (this.terminalGenerations.get(page.workspaceId) !== generation || !this.service.snapshot().sessions.some(item =>
      item.id === terminal.id && item.workspaceId === page.workspaceId && item.status === "running")) throw new Error("Terminal changed before pasting");
    if (text.includes("\n") && !answer.bracketedPaste) throw new Error("This terminal requires single-line text for plugin paste");
    write(answer.bracketedPaste ? `\x1b[200~${text.replaceAll("\n", "\r")}\x1b[201~` : text);
    if (!page.window.isDestroyed()) page.window.webContents.send(channels.pasted, page.workspaceId, terminal.id, page.id);
    return true;
  }

  private async invoke(page: Page, method: string, args: unknown[]): Promise<unknown> {
    const [value, second] = args;
    if (method.startsWith("files.")) return this.fileOperation(page, method.slice(6), args);
    if (method === "workspace.getContext") {
      this.permit(page, "workspace.read");
      return pluginContext(this.service.snapshot(), page.workspaceId);
    }
    if (method === "terminal.paste") return this.paste(page, value);
    if (method.startsWith("storage.")) {
      this.permit(page, "storage");
      const id = page.manifest.id;
      const signal = page.controller.signal;
      switch (method) {
        case "storage.keys": return this.data.keys(id);
        case "storage.clear": return this.data.clear(id, signal);
        case "storage.get": return this.data.read(id, storageKey.parse(value));
        case "storage.delete": return this.data.write(id, storageKey.parse(value), undefined, signal);
        case "storage.set": {
          const serialized = JSON.stringify(second);
          if (!serialized || Buffer.byteLength(serialized) > 1024 * 1024) throw new Error("Storage value exceeds 1 MiB");
          return this.data.write(id, storageKey.parse(value), jsonValue.parse(second), signal);
        }
      }
    }
    if (method === "http.cancel" || method === "http.request") {
      this.permit(page, "network");
      if (method === "http.cancel") {
        page.requests.get(z.string().uuid().parse(value))?.abort();
        return;
      }
      if (page.requests.size >= 4) throw new Error("Too many network requests");
      const input = requestSchema.parse(value);
      const id = input.requestId ?? randomUUID();
      if (page.requests.has(id)) throw new Error("Duplicate network request ID");
      const controller = new AbortController();
      page.requests.set(id, controller);
      try { return await pluginRequest(input, page.origins, AbortSignal.any([controller.signal, page.controller.signal])); }
      finally { page.requests.delete(id); }
    }
    throw new Error("Unknown plugin operation");
  }
}
