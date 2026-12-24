import type { BundledPluginManifest } from "@/shared/plugins/contract";
import { FILE_PREVIEW_PLUGIN_ID } from "@/shared/plugins/file-preview";

export const filePreviewManifest = {
  id: FILE_PREVIEW_PLUGIN_ID,
  name: "Files",
  description: "Browse and download workspace files and preview Markdown, HTML, and PDF.",
  version: "1.0.0",
  apiVersion: "native",
  display: "tab"
} as const satisfies BundledPluginManifest;
