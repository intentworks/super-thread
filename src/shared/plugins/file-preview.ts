import { z } from "zod";
import { workspaceFileInputSchema } from "../contract";
import type { BrowserLayoutInput, PluginTab, PreviewFileType, WorkspaceFileInput } from "../domain";
import type { BundledPluginManifest } from "./contract";

export const FILE_PREVIEW_PLUGIN_ID = "superthread.file-preview";

export const filePreviewManifest = {
  id: FILE_PREVIEW_PLUGIN_ID,
  name: "File Preview",
  description: "Preview Markdown, HTML, and PDF files in your workspace.",
  version: "1.0.0",
  apiVersion: "native",
  display: "tab"
} as const satisfies BundledPluginManifest;

export interface FilePreviewTab extends PluginTab {
  pluginId: typeof FILE_PREVIEW_PLUGIN_ID;
  path: string;
  fileType: PreviewFileType;
  createdAt: string;
  updatedAt: string;
}

export function isFilePreviewTab(tab: PluginTab): tab is FilePreviewTab {
  return tab.pluginId === FILE_PREVIEW_PLUGIN_ID && "fileType" in tab;
}

export const filePreviewChannels = {
  open: "preview:open",
  navigate: "preview:navigate",
  refresh: "preview:refresh",
  layout: "preview:layout",
  capture: "preview:capture",
  states: "preview:states",
  stateChanged: "preview:state-changed",
  created: "preview:created"
} as const;

export const navigateFilePreviewSchema = z.object({ id: z.string().min(1), path: workspaceFileInputSchema.shape.path }).strict();
export type NavigateFilePreviewInput = z.infer<typeof navigateFilePreviewSchema>;
export interface FilePreviewState { id: string; loading: boolean; error?: string; }

export interface FilePreviewBridge {
  open(input: WorkspaceFileInput): Promise<FilePreviewTab>;
  navigate(input: NavigateFilePreviewInput): Promise<FilePreviewTab>;
  refresh(id: string): Promise<void>;
  layout(input: BrowserLayoutInput): Promise<void>;
  capture(id: string): Promise<string | null>;
  states(): Promise<FilePreviewState[]>;
  onStateChanged(listener: (state: FilePreviewState) => void): () => void;
  onCreated(listener: (tab: FilePreviewTab) => void): () => void;
}
