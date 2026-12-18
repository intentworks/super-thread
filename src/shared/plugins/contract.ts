import type { z } from "zod";
import type { PluginManifest, runActionSchema } from "./manifest";
import type { FilePreviewBridge } from "./file-preview";
import type { PluginPageBridge } from "./page-contract";
import type { ActionResult } from "../../../plugins/sdk";

export const pluginChannels = {
  list: "plugins:list",
  importFromFolder: "plugins:import",
  confirmInstall: "plugins:confirm",
  setEnabled: "plugins:enable",
  uninstall: "plugins:uninstall",
  restoreBundled: "plugins:restore-bundled",
  runAction: "plugins:run",
  cancelAction: "plugins:cancel",
  changed: "plugins:changed"
} as const;

export type BundledPluginStatus = "enabled" | "disabled" | "removed";
export interface BundledPluginManifest {
  id: string;
  name: string;
  version: string;
  apiVersion: "native";
  description: string;
  display: "tab";
}

export interface InstalledPlugin {
  manifest: PluginManifest | BundledPluginManifest;
  enabled: boolean;
  revision: string;
  error?: string;
}

export interface ImportPreview {
  token: string;
  manifest: PluginManifest;
  previousVersion?: string;
}

export type RunActionInput = z.infer<typeof runActionSchema>;

export interface PluginBridge extends PluginPageBridge {
  filePreview: FilePreviewBridge;
  restoreBundled(id: string): Promise<void>;
  list(): Promise<InstalledPlugin[]>;
  importFromFolder(): Promise<ImportPreview | null>;
  confirmInstall(token: string): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  uninstall(id: string, removeData?: boolean): Promise<void>;
  runAction(input: RunActionInput): Promise<ActionResult>;
  cancelAction(requestId: string): Promise<void>;
  onChanged(listener: () => void): () => void;
}
