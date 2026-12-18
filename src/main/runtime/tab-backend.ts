import type { AppSnapshot, BrowserTab, CreateBrowserInput, NavigateBrowserInput } from "../../shared/domain";

interface TabChanges {
  on(event: "changed", listener: () => void): unknown;
}

interface TabSource extends TabChanges {
  createBrowser(input: CreateBrowserInput): Promise<BrowserTab>;
}

export interface BrowserBackend extends TabSource {
  snapshot(): Pick<AppSnapshot, "browserTabs">;
  navigateBrowser(input: NavigateBrowserInput): Promise<void>;
  updateBrowserPage(id: string, page: { url?: string; title?: string }): Promise<void>;
}
