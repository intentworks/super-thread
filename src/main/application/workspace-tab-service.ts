import { normalizeBrowserUrl } from "../../shared/browser-url";
import type {
  AppSnapshot, BrowserTab, CreateBrowserInput, PluginTab, NavigateBrowserInput,
  ReorderSessionsInput, ReorderWorkspaceTabsInput
} from "../../shared/domain";
import { id, now, requireWorkspace, type RecordStore } from "./records";

function workspaceTabs(snapshot: AppSnapshot, workspaceId: string) {
  return [...snapshot.sessions, ...snapshot.browserTabs, ...(snapshot.pluginTabs ?? [])].filter(tab => tab.workspaceId === workspaceId);
}

export function nextTabOrder(snapshot: AppSnapshot, workspaceId: string): number {
  return workspaceTabs(snapshot, workspaceId).reduce((order, tab) => Math.max(order, (tab.order ?? 0) + 1), 0);
}

/** Caller removes the workspace in the same transaction and owns PTY teardown. */
export function removeWorkspaceTabs(draft: AppSnapshot, workspaceId: string): void {
  draft.pluginTabs = draft.pluginTabs?.filter(tab => tab.workspaceId !== workspaceId);
  draft.browserTabs = draft.browserTabs.filter((item) => item.workspaceId !== workspaceId);
  draft.sessions = draft.sessions.filter((item) => item.workspaceId !== workspaceId);
}

export class WorkspaceTabService {
  constructor(
    private readonly store: RecordStore,
    private readonly assertThreadActive: (snapshot: AppSnapshot, threadId: string) => void,
    private readonly changed: () => void
  ) {}

  assertCanOpen(draft: AppSnapshot, workspaceId: string): void {
    const workspace = requireWorkspace(draft, workspaceId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    if (workspace.workThreadId) this.assertThreadActive(draft, workspace.workThreadId);
  }

  async openPluginTab(workspaceId: string, pluginId: string): Promise<PluginTab> {
    let tab!: PluginTab;
    await this.store.update(draft => {
      this.assertCanOpen(draft, workspaceId);
      const tabs = draft.pluginTabs ??= [];
      const existing = tabs.find(item => item.workspaceId === workspaceId && item.pluginId === pluginId);
      if (existing) { tab = existing; return; }
      tab = { id: id("plugin-tab"), workspaceId, pluginId, order: nextTabOrder(draft, workspaceId) };
      tabs.push(tab);
    });
    this.changed();
    return tab;
  }

  async closePluginTabs(input: { tabId: string } | { pluginId: string }): Promise<void> {
    await this.store.update(draft => {
      draft.pluginTabs = draft.pluginTabs?.filter(tab => "tabId" in input ? tab.id !== input.tabId : tab.pluginId !== input.pluginId);
    });
    this.changed();
  }

  async createBrowser(input: CreateBrowserInput): Promise<BrowserTab> {
    const url = input.url ? normalizeBrowserUrl(input.url) : "";
    let tab!: BrowserTab;
    await this.store.update((draft) => {
      this.assertCanOpen(draft, input.workspaceId);
      const timestamp = now();
      tab = { id: id("browser"), workspaceId: input.workspaceId, url, title: "Browser", order: nextTabOrder(draft, input.workspaceId), createdAt: timestamp, updatedAt: timestamp };
      draft.browserTabs.push(tab);
    });
    this.changed();
    return tab;
  }

  async navigateBrowser(input: NavigateBrowserInput): Promise<void> {
    const url = normalizeBrowserUrl(input.url);
    await this.store.update((draft) => {
      const tab = draft.browserTabs.find((tab) => tab.id === input.id);
      if (!tab) throw new Error("Browser tab no longer exists");
      tab.url = url;
      tab.updatedAt = now();
    });
    this.changed();
  }

  async updateBrowserPage(id: string, page: { url?: string; title?: string }): Promise<void> {
    const url = page.url ? normalizeBrowserUrl(page.url) : undefined;
    await this.store.update((draft) => {
      const tab = draft.browserTabs.find((tab) => tab.id === id);
      if (!tab) return; // An in-flight navigation may finish after closing the tab.
      if (url) tab.url = url;
      if (page.title !== undefined) tab.title = page.title.slice(0, 512) || "Browser";
      tab.updatedAt = now();
    });
    this.changed();
  }

  async closeBrowser(id: string): Promise<void> {
    await this.store.update((draft) => {
      if (!draft.browserTabs.some((tab) => tab.id === id)) throw new Error("Browser tab no longer exists");
      draft.browserTabs = draft.browserTabs.filter((tab) => tab.id !== id);
    });
    this.changed();
  }

  async reorderWorkspaceTabs(input: ReorderWorkspaceTabsInput): Promise<void> {
    await this.store.update((draft) => {
      requireWorkspace(draft, input.workspaceId);
      const tabs = workspaceTabs(draft, input.workspaceId);
      const orders = new Map(input.tabIds.map((id, index) => [id, index]));
      if (orders.size !== input.tabIds.length || orders.size !== tabs.length || tabs.some(tab => !orders.has(tab.id))) {
        throw new Error("Tab order must include every tab in this workspace exactly once");
      }
      tabs.forEach((tab) => { tab.order = orders.get(tab.id)!; });
    });
    this.changed();
  }

  async reorderSessions(input: ReorderSessionsInput): Promise<void> {
    await this.store.update((draft) => {
      requireWorkspace(draft, input.workspaceId);
      const sessions = draft.sessions.filter(item => item.workspaceId === input.workspaceId);
      const expected = new Set(sessions.map(item => item.id));
      if (input.sessionIds.some(id => !expected.has(id))) throw new Error("Session order contains a terminal outside this workspace");
      const order = new Map(input.sessionIds.map((sessionId, index) => [sessionId, index]));
      let next = input.sessionIds.length;
      for (const session of sessions.sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
        session.order = order.get(session.id) ?? next++;
      }
    });
    this.changed();
  }
}
