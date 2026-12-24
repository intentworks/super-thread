import type { AgentSettingsInput, ConfiguredAgent } from "./agent-settings";
import type { z } from "zod";
import type { AgentDefinition, PluginManifest, runActionSchema } from "./manifest";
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
  changed: "plugins:changed",
  agents: "plugins:agents",
  saveAgent: "plugins:save-agent",
  removeCustomAgent: "plugins:remove-custom-agent",
  agentInstalls: "plugins:agent-installs",
  cancelAgentInstall: "plugins:cancel-agent-install",
  installAgent: "plugins:install-agent",
  verifyAgent: "plugins:verify-agent"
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

export interface InstalledAgent extends AgentDefinition {
  pluginId: string;
  pluginRevision: string;
  enabled: boolean;
}

export interface AgentInstallState {
  agentId: string;
  startedAt: number;
  stage: "Installing" | "Verifying" | "Failed" | "Cancelled" | "Installed";
  output: string;
  error?: string;
}

export type AgentVerificationStatus = "installed" | "missing" | "error";
export interface AgentVerification {
  agentId: string;
  status: AgentVerificationStatus;
  message?: string;
}

export function pluginAgents(plugin: InstalledPlugin): InstalledAgent[] {
  const agents = "contributes" in plugin.manifest ? plugin.manifest.contributes?.agents ?? [] : [];
  return agents.map(agent => ({ ...agent, pluginId: plugin.manifest.id, pluginRevision: plugin.revision, enabled: plugin.enabled }));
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
  listAgents(deviceId: string): Promise<ConfiguredAgent[]>;
  removeCustomAgent(deviceId: string, agentId: string): Promise<void>;
  saveAgent(deviceId: string, settings: AgentSettingsInput): Promise<void>;
  verifyAgent(deviceId: string, agentId: string): Promise<AgentVerification>;
  agentInstalls(deviceId: string): Promise<AgentInstallState[]>;
  cancelAgentInstall(deviceId: string, agentId: string): Promise<void>;
  installAgent(deviceId: string, agentId: string): Promise<void>;
}
