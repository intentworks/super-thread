import type { Device } from "../../shared/domain";
import { customAgentOwner, parseLaunch, type ConfiguredAgent } from "../../shared/plugins/agent-settings";
import { quoteShellArgument } from "../runtime/login-shell";
import { powerShellCommand } from "../runtime/windows-powershell";
import { randomUUID } from "node:crypto";
import type { PluginContext } from "../../../plugins/sdk";
import type { BundledPluginManifest, BundledPluginStatus, ImportPreview, InstalledPlugin, RunActionInput } from "../../shared/plugins/contract";
import { pluginAgents } from "../../shared/plugins/contract";
import { actionPermissions, MAX_PLUGIN_INPUT_BYTES } from "../../shared/plugins/manifest";
import { PluginStore, readBundle, type Bundle, type PageBundle, type PluginRecord } from "./plugin-store";
import type { PluginRuntime } from "./plugin-runtime";

interface BundledPlugin {
  manifest: BundledPluginManifest;
  status(): BundledPluginStatus;
  setStatus(status: BundledPluginStatus, expected: BundledPluginStatus): Promise<void>;
}

const builtInAgents: ConfiguredAgent[] = [
  { id: "openai.codex", name: "Codex", command: "codex", args: [], check: "codex --version", installCommand: "npm install -g @openai/codex", installCheck: "codex --version", pluginId: "superthread.agents", pluginRevision: "builtin", enabled: true },
  { id: "feynman", name: "Feynman", command: "feynman", args: [], check: "feynman --version", installCommand: "curl -fsSL https://feynman.is/install | bash", installCheck: "feynman --version", pluginId: "superthread.agents", pluginRevision: "builtin", enabled: true }
];

type Installer = { command: string; check: string };
function installerFor(install: Installer | Partial<Record<"linux" | "darwin" | "win32", Installer>> | undefined, device?: Device) {
  if (!install || "command" in install) return install;
  const platform = device?.type === "remote" ? "linux" : process.platform;
  return install[platform === "darwin" || platform === "win32" ? platform : "linux"];
}

interface Entry { record: PluginRecord; error?: string }
interface WorkspaceInput {
  scope(id: string): string;
  readMarkdown(id: string, path: string, maxBytes: number, signal: AbortSignal): Promise<Buffer>;
}

export class PluginManager {
  private readonly registry = new Map<string, Entry>();
  private pending?: { token: string; bundle: Bundle };
  private readonly ready: Promise<void>;
  private loadError?: Error;
  private changingId?: string;
  private readonly runs = new Set<{
    pluginId: string; workspaceId: string; scope: string; controller: AbortController;
  }>();

  constructor(
    private readonly store: PluginStore,
    private readonly runtime: Pick<PluginRuntime, "execute">,
    private readonly context: (id: string) => PluginContext,
    private readonly changed: (id: string) => void,
    private readonly workspace?: WorkspaceInput,
    private readonly bundled: readonly BundledPlugin[] = [],
    private readonly usesPowerShell: (device?: Device) => boolean = () => false
  ) {
    this.ready = this.restore().catch(error => { this.loadError = error; });
  }

  private async restore() {
    for (const record of await this.store.load()) {
      const entry: Entry = { record };
      try { await this.store.bundle(record); }
      catch { entry.error = "Plugin files missing or modified. Reimport or remove this plugin."; }
      this.registry.set(record.manifest.id, entry);
    }
  }

  async list(): Promise<InstalledPlugin[]> {
    await this.ready;
    if (this.loadError) throw this.loadError;
    const installed: InstalledPlugin[] = [...this.registry.values()]
      .filter(({ record }) => !this.bundledPlugin(record.manifest.id))
      .map(({ record, error }) => ({
        manifest: record.manifest, enabled: record.enabled && !error, revision: record.revision, error
      }));
    for (const plugin of this.bundled) {
      const status = plugin.status();
      if (status !== "removed") installed.push({
        manifest: plugin.manifest, enabled: status === "enabled", revision: plugin.manifest.version
      });
    }
    return installed;
  }

  async listAgents(device?: Device): Promise<ConfiguredAgent[]> {
    const checkVersion = (command: string) => this.usesPowerShell(device)
      ? powerShellCommand(command, "--version") : `${quoteShellArgument(command)} --version`;
    const contributed = (await this.list()).filter(plugin => plugin.enabled).flatMap(pluginAgents)
      .map(agent => {
        const installer = installerFor(agent.install, device);
        return { ...agent, installCommand: installer?.command ?? "", installCheck: installer?.check ?? agent.check };
      });
    const custom = (device?.agentSettings ?? []).flatMap(saved => {
      if (saved.pluginId !== customAgentOwner || !saved.name) return [];
      const [command, ...args] = parseLaunch(saved.launch);
      if (!command) return [];
      const check = checkVersion(command);
      return [{ id: saved.agentId, name: saved.name, command, args, check, installCheck: check,
        installCommand: saved.install, enabled: saved.enabled, pluginId: customAgentOwner, pluginRevision: "custom" }];
    });
    const agents = builtInAgents.map(agent => agent.id === "feynman" && this.usesPowerShell(device)
      ? { ...agent, installCommand: "irm https://feynman.is/install.ps1 | iex" } : agent);
    agents.push(...custom, ...contributed);
    return agents.filter((agent, index) => agents.findIndex(item => item.id === agent.id) === index).map(agent => {
      if (agent.pluginId === customAgentOwner) return agent;
      const saved = device?.agentSettings?.find(item => item.pluginId === agent.pluginId && item.agentId === agent.id);
      if (!saved) return agent;
      const [command, ...args] = parseLaunch(saved.launch);
      if (!command) return { ...agent, enabled: false };
      const check = command === agent.command ? agent.check : checkVersion(command);
      return { ...agent, enabled: saved.enabled, command, args, check, installCommand: saved.install,
        installCheck: command === agent.command && saved.install === agent.installCommand ? agent.installCheck : check };
    });
  }

  async preview(folder: string): Promise<ImportPreview> {
    await this.ready;
    if (this.loadError) throw this.loadError;
    const bundle = await readBundle(folder);
    if (bundle.manifest.id === customAgentOwner || this.bundledPlugin(bundle.manifest.id)) throw new Error("This plugin ID is reserved by SuperThread");
    if ("source" in bundle) await this.runtime.execute({ source: bundle.source });
    const token = randomUUID();
    this.pending = { token, bundle };
    return { token, manifest: bundle.manifest, previousVersion: this.registry.get(bundle.manifest.id)?.record.manifest.version };
  }

  private async change(id: string, update: (old?: Entry) => Promise<PluginRecord | undefined>) {
    await this.ready;
    if (this.loadError) throw this.loadError;
    if (this.changingId) throw new Error("Another plugin change is in progress");
    this.changingId = id;
    try {
      const entry = this.registry.get(id);
      const old = entry?.record;
      const next = await update(entry);
      const records = [...this.registry.values()].map(entry => entry.record).filter(r => r.manifest.id !== id);
      if (next) records.push(next);
      try { await this.store.save(records); }
      catch (error) {
        if (next && next.revision !== old?.revision) await this.store.discard(next.revision);
        throw error;
      }
      if (next) this.registry.set(id, { record: next });
      else this.registry.delete(id);
      this.cancelPluginRuns(id);
      if (old && old.revision !== next?.revision) await this.store.discard(old.revision);
      this.changed(id);
    } finally { this.changingId = undefined; }
  }

  async confirmInstall(token: string) {
    if (!this.pending || this.pending.token !== token) throw new Error("Import expired. Select your plugin folder again.");
    const { bundle } = this.pending;
    this.pending = undefined;
    await this.change(bundle.manifest.id, async old => this.store.stage(bundle, old?.record.enabled ?? true));
    return bundle.manifest;
  }

  private bundledPlugin(id: string) {
    return this.bundled.find(plugin => plugin.manifest.id === id);
  }

  private async setBundledStatus(plugin: BundledPlugin, status: BundledPluginStatus, restoring = false) {
    const current = plugin.status();
    if ((current === "removed") !== restoring) throw new Error("Plugin unavailable");
    if (current === status) return;
    await plugin.setStatus(status, current);
    this.changed(plugin.manifest.id);
  }

  restoreBundled(id: string) {
    const plugin = this.bundledPlugin(id);
    if (!plugin) throw new Error("Bundled plugin unavailable");
    return this.setBundledStatus(plugin, "enabled", true);
  }

  setEnabled(id: string, enabled: boolean) {
    const plugin = this.bundledPlugin(id);
    if (plugin) return this.setBundledStatus(plugin, enabled ? "enabled" : "disabled");
    return this.change(id, async old => {
      if (!old || old.error) throw new Error("Plugin unavailable");
      if (enabled) await this.store.bundle(old.record);
      return { ...old.record, enabled };
    });
  }

  uninstall(id: string, beforeRemove?: (manifest: PluginRecord["manifest"]) => Promise<void>) {
    const plugin = this.bundledPlugin(id);
    if (plugin) return this.setBundledStatus(plugin, "removed");
    return this.change(id, async old => {
      if (!old) throw new Error("Plugin unavailable");
      await beforeRemove?.(old.record.manifest);
      return undefined;
    });
  }

  pageAvailable(id: string, revision: string): boolean {
    const entry = this.registry.get(id);
    return !this.bundledPlugin(id) && this.changingId !== id && !!entry?.record.enabled && !entry.error && entry.record.revision === revision && entry.record.manifest.apiVersion === 2;
  }

  async page(id: string, revision: string): Promise<PageBundle> {
    await this.ready;
    const entry = this.registry.get(id);
    if (!entry || !this.pageAvailable(id, revision)) {
      throw new Error("Plugin page unavailable");
    }
    const bundle = await this.store.bundle(entry.record);
    if (!("assets" in bundle) || this.registry.get(id) !== entry) throw new Error("Plugin page changed");
    return bundle;
  }

  private scope(id: string): string {
    if (this.workspace) return this.workspace.scope(id);
    this.context(id);
    return id;
  }

  reconcileWorkspaces() {
    for (const run of this.runs) {
      try {
        if (this.scope(run.workspaceId) === run.scope) continue;
      } catch { /* Workspace is no longer available. */ }
      run.controller.abort();
    }
  }

  private cancelPluginRuns(id: string) {
    for (const run of this.runs) if (run.pluginId === id) run.controller.abort();
  }

  async runAction({ pluginId, actionId, workspaceId, input, revision }: RunActionInput, signal?: AbortSignal) {
    await this.ready;
    const entry = this.registry.get(pluginId);
    const manifest = entry?.record.manifest;
    const action = manifest?.apiVersion === 1 && manifest.contributes.workspaceActions.find(item => item.id === actionId);
    if (this.bundledPlugin(pluginId) || !entry?.record.enabled || entry.error || !action || (revision && revision !== entry.record.revision)) {
      throw new Error("Plugin action unavailable");
    }
    const permissions = actionPermissions(action);
    const needsInput = permissions.includes("input.markdown") || permissions.includes("input.paste");
    if (input ? !permissions.includes(`input.${input.type}`) : needsInput) {
      throw new Error("Select an input allowed by this plugin action");
    }
    const controller = new AbortController();
    const run = { pluginId, workspaceId, scope: this.scope(workspaceId), controller };
    const abortSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    const verify = () => {
      if (abortSignal.aborted) throw new Error("Plugin action cancelled");
      if (this.registry.get(pluginId) !== entry || entry.error || this.scope(workspaceId) !== run.scope) {
        throw new Error("Plugin action no longer available");
      }
    };
    this.runs.add(run);
    try {
      verify();
      const source = await this.store.source(entry.record).catch(error => {
        if (this.registry.get(pluginId) === entry) {
          entry.error = "Plugin files missing or modified. Reimport or remove this plugin.";
          this.cancelPluginRuns(pluginId);
          this.changed(pluginId);
        }
        throw error;
      });
      verify();
      let text: string | undefined;
      if (input?.type === "paste") text = input.text;
      if (input?.type === "markdown") {
        if (!this.workspace) throw new Error("Workspace file access is unavailable");
        const bytes = await this.workspace.readMarkdown(workspaceId, input.path, MAX_PLUGIN_INPUT_BYTES, abortSignal);
        if (bytes.length > MAX_PLUGIN_INPUT_BYTES) throw new Error("Input exceeds 1 MiB");
        try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
        catch { throw new Error("Choose a UTF-8 Markdown file"); }
      }
      verify();
      const result = await this.runtime.execute({ source, invocation: {
        actionId,
        context: permissions.includes("workspace.read") ? this.context(workspaceId) : undefined,
        input: text === undefined ? undefined : { text }
      } }, abortSignal);
      verify();
      if (!result) throw new Error("Plugin returned no result");
      return result;
    } finally {
      this.runs.delete(run);
    }
  }
}
