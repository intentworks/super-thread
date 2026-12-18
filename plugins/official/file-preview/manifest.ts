import type { BundledPluginManifest } from "@/shared/plugins/contract";
import { FILE_PREVIEW_PLUGIN_ID } from "@/shared/plugins/file-preview";

export const filePreviewManifest = {
  id: FILE_PREVIEW_PLUGIN_ID,
  name: "File Preview",
  description: "Preview Markdown, HTML, and PDF files in your workspace.",
  version: "1.0.0",
  apiVersion: "native",
  display: "tab"
} as const satisfies BundledPluginManifest;
