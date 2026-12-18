import { filePreviewManifest } from "../manifest";
import type { AppSnapshot, WorkspaceFileInput } from "@/shared/domain";
import type { BundledPluginStatus } from "@/shared/plugins/contract";
import { FILE_PREVIEW_PLUGIN_ID, isFilePreviewTab, type FilePreviewTab, type NavigateFilePreviewInput } from "@/shared/plugins/file-preview";
import { id, now, requireWorkspace, type RecordStore } from "@/main/application/records";
import { nextTabOrder } from "@/main/application/workspace-tab-service";
import type { WorkspaceService } from "@/main/application/workspace-service";

export class FilePreviewTabs {
  readonly manifest = filePreviewManifest;
  private installation = new AbortController();
  private readonly pendingFileNavigations = new Map<string, symbol>();

  constructor(private readonly store: RecordStore,
    private readonly host: Pick<WorkspaceService, "assertCanOpenWorkspaceTab" | "browseWorkspaceFiles" | "emit">) {}

  status(snapshot = this.store.snapshot()): BundledPluginStatus {
    return snapshot.bundledPlugins?.[FILE_PREVIEW_PLUGIN_ID] ?? "enabled";
  }

  async setStatus(status: BundledPluginStatus, expected: BundledPluginStatus) {
    await this.store.update(draft => {
      if (this.status(draft) !== expected) throw new Error("Plugin installation changed");
      (draft.bundledPlugins ??= {})[FILE_PREVIEW_PLUGIN_ID] = status;
      if (status === "removed") draft.pluginTabs = draft.pluginTabs?.filter(tab => tab.pluginId !== FILE_PREVIEW_PLUGIN_ID);
    });
    if (status !== "enabled") {
      this.installation.abort();
      this.installation = new AbortController();
      this.pendingFileNavigations.clear();
    }
    this.host.emit("changed");
  }

  private assertEnabled(snapshot: AppSnapshot) {
    if (this.status(snapshot) !== "enabled") throw new Error("File Preview plugin is unavailable");
  }

  list(): FilePreviewTab[] {
    const snapshot = this.store.snapshot();
    return this.status(snapshot) === "enabled" ? snapshot.pluginTabs?.filter(isFilePreviewTab) ?? [] : [];
  }

  get(id: string): FilePreviewTab | undefined {
    return this.list().find(tab => tab.id === id);
  }

  async open(input: WorkspaceFileInput, signal?: AbortSignal): Promise<FilePreviewTab> {
    this.assertEnabled(this.store.snapshot());
    const installation = this.installation.signal;
    const authorization = signal ? AbortSignal.any([signal, installation]) : installation;
    const file = await this.host.browseWorkspaceFiles(input, authorization);
    if (file.kind !== "file" || !file.fileType) throw new Error("Select a PDF, HTML, or Markdown file");
    let tab!: FilePreviewTab;
    await this.store.update((draft) => {
      authorization.throwIfAborted();
      this.assertEnabled(draft);
      this.host.assertCanOpenWorkspaceTab(draft, input.workspaceId);
      const existing = draft.pluginTabs?.filter(isFilePreviewTab).find((item) => item.workspaceId === input.workspaceId && item.path === file.path);
      if (existing) { tab = existing; return; }
      const timestamp = now();
      tab = { id: id("preview"), pluginId: FILE_PREVIEW_PLUGIN_ID, workspaceId: input.workspaceId, path: file.path, fileType: file.fileType!, order: nextTabOrder(draft, input.workspaceId), createdAt: timestamp, updatedAt: timestamp };
      (draft.pluginTabs ??= []).push(tab);
    });
    this.host.emit("changed");
    return tab;
  }

  async navigate(input: NavigateFilePreviewInput): Promise<FilePreviewTab> {
    const request = Symbol();
    this.pendingFileNavigations.set(input.id, request);
    try {
      const current = this.get(input.id);
      if (!current) throw new Error("File preview no longer exists");
      const file = await this.host.browseWorkspaceFiles({ workspaceId: current.workspaceId, path: input.path }, this.installation.signal);
      if (file.kind !== "file" || !file.fileType) throw new Error("Select a PDF, HTML, or Markdown file");
      let selected!: FilePreviewTab;
      await this.store.update((draft) => {
        if (this.pendingFileNavigations.get(input.id) !== request) throw new Error("File navigation was superseded or cancelled");
        this.assertEnabled(draft);
        const previews = draft.pluginTabs?.filter(isFilePreviewTab) ?? [];
        const tab = previews.find((tab) => tab.id === input.id);
        if (!tab) throw new Error("File preview no longer exists");
        if (requireWorkspace(draft, tab.workspaceId).status !== "ready") throw new Error("Workspace is not ready");
        const existing = previews.find((other) => other.id !== tab.id && other.workspaceId === tab.workspaceId && other.path === file.path);
        if (existing) { selected = existing; return; }
        tab.path = file.path;
        tab.fileType = file.fileType!;
        tab.updatedAt = now();
        selected = tab;
      });
      this.host.emit("changed");
      return selected;
    } finally {
      if (this.pendingFileNavigations.get(input.id) === request) this.pendingFileNavigations.delete(input.id);
    }
  }
}
