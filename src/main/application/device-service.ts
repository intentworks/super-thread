import { interactiveLoginShellCommand } from "../runtime/login-shell";
import { powerShellArgs, windowsPowerShell } from "../runtime/windows-powershell";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
import type {
  AddRemoteDeviceInput, AppSnapshot, BrowseDirectoryInput, DeleteTerminalPresetInput, Device, DeviceConnection, DeviceInitialization, DeviceInitializationStep,
  DirectoryListing, GitTrackingSetupAction, SaveTerminalPresetInput, SetDeviceCodexRecordingInput, SshTunnelConfig, SshTunnelRuntime, UpdateRemoteDeviceInput
} from "../../shared/domain";
import { tunnelConflicts } from "../../shared/ssh-tunnels";
import type { SshCredentialStore } from "../persistence/ssh-credential-store";
import type { CodexDeviceInstaller } from "../runtime/codex-recording";
import type { CommandRunner } from "../runtime/command-runner";
import { canonicalName, errorMessage, id, now, requireConnection, requireDevice, type RecordStore } from "./records";

export interface WorkspaceDirectoryRuntime {
  list(path?: string): Promise<DirectoryListing>;
}

export interface DeviceTunnelRuntime {
  statuses?(): SshTunnelRuntime[];
  onChanged?(listener: () => void): void;
  sync(connections: DeviceConnection[], managed?: ReadonlyMap<string, SshTunnelConfig>): void;
  setManagedSuspended?(suspended: boolean): void;
  reconnectAll(): void;
  retryManaged?(deviceId: string): void;
  setReconnectEnabled(enabled: boolean): void;
  stop(): void;
}

interface DeviceDependencies {
  tunnels: DeviceTunnelRuntime;
  directory(device: Device, connection: DeviceConnection): WorkspaceDirectoryRuntime;
  runner(connection: DeviceConnection): CommandRunner;
  codexInstaller?: CodexDeviceInstaller;
  prepareWindowsTerminal?(): Promise<void>;
  usesPowerShell?(connection: DeviceConnection): boolean;
  prepareTerminal?(connection: DeviceConnection): Promise<void>;
  prepareGitTracking?(connection: DeviceConnection): Promise<unknown>;
  startMcp?(): Promise<void>;
  credentials?: Pick<SshCredentialStore, "prepare" | "remove">;
  documentPort(): number | undefined;
  tunnelsChanged(): void;
  changed(): void;
}

interface DeviceSetup {
  connection: string;
  state: DeviceInitialization;
  completion: Promise<void>;
}

const MCP_TUNNEL_TIMEOUT_MS = 12_000;

export class DeviceService {
  private deviceWrites: Promise<unknown> = Promise.resolve();
  private windowOpen = true;
  private readonly recordingSetups = new Map<string, symbol>();
  private readonly documentTunnels = new Map<string, SshTunnelConfig>();
  private readonly planningSkillChecks = new Map<string, { connection: string; promise: Promise<void> }>();
  private readonly deviceSetups = new Map<string, DeviceSetup>();
  private readonly connectionProbes = new Map<string, Promise<void>>();
  private activeTunnelDevices = new Set<string>();
  private stopped = false;

  constructor(private readonly store: RecordStore, private readonly deps: DeviceDependencies) {
    deps.tunnels.onChanged?.(() => {
      for (const runtime of deps.tunnels.statuses?.() ?? []) {
        if (runtime.managed && runtime.status === "active" && this.documentTunnels.has(runtime.deviceId)) {
          this.documentTunnels.set(runtime.deviceId, runtime.tunnel);
        }
      }
      deps.tunnelsChanged();
      if (!deps.codexInstaller) return;
      const active = new Set(deps.tunnels.statuses?.().filter(tunnel => tunnel.status === "active").map(tunnel => tunnel.deviceId));
      const connected = [...active].filter(id => !this.activeTunnelDevices.has(id));
      this.activeTunnelDevices = active;
      this.checkDevicesInBackground(connected);
    });
  }

  reconcile(draft: AppSnapshot): void {
    const local = draft.devices.find((device) => device.type === "local");
    if (!local) {
      const deviceId = "dev_local";
      draft.devices.push({ id: deviceId, name: hostname(), type: "local", status: "online", createdAt: now(), codexRecordingEnabled: true });
      draft.connections.push({ deviceId, transport: "local", config: {} });
    } else {
      local.status = "online";
    }
  }

  async start(): Promise<void> {
    this.syncTunnels();
    if (!this.deps.codexInstaller) return;
    const snapshot = this.store.snapshot();
    this.checkDevicesInBackground(snapshot.devices.filter(device => device.type === "remote").map(device => device.id));
    const local = snapshot.devices.find(device => device.type === "local");
    if (!local) return;
    await Promise.all([
      this.checkPlanningSkillInBackground(requireConnection(snapshot, local.id)),
      local.codexRecordingEnabled && !local.codexRecordingSetup ? this.setupCodexRecording(local.id) : undefined
    ]);
  }

  shutdown(): void {
    this.stopped = true;
    this.deviceSetups.clear();
    this.deps.tunnels.stop();
  }

  initializationStates(snapshot: AppSnapshot): DeviceInitialization[] {
    return snapshot.connections.flatMap(connection => {
      const setup = this.deviceSetups.get(connection.deviceId);
      return setup?.connection === this.initializationKey(connection) ? [setup.state] : [];
    });
  }

  private initializationKey(connection: DeviceConnection): string {
    return JSON.stringify([connection, !!this.deps.usesPowerShell?.(connection)]);
  }

  initializeDevice(deviceId: string, action: GitTrackingSetupAction = "check"): Promise<void> {
    const snapshot = this.store.snapshot();
    requireDevice(snapshot, deviceId);
    const connection = requireConnection(snapshot, deviceId);
    const signature = this.initializationKey(connection);
    const existing = this.deviceSetups.get(deviceId);
    const state = existing?.connection === signature ? existing.state : undefined;
    if (action === "skip" && !(state?.status === "failed" && state.step === "git-hook")) {
      throw new Error("Git commit tracking can only be skipped after its initialization fails.");
    }
    if (state?.status === "failed" && state.step === "git-hook" && action === "check") return existing!.completion;
    if (existing?.connection === signature && (existing.state.status === "initializing" || (action === "check" &&
      (existing.state.status === "ready" && (connection.transport === "local" || !this.deps.startMcp || this.managedTunnel(deviceId)?.status === "active"))))) {
      return existing.completion;
    }
    const warning = action === "skip" && state?.status === "failed" ? state.error :
      action === "check" && state?.status === "ready" ? state.gitTrackingWarning : undefined;
    const setup: DeviceSetup = {
      connection: signature,
      state: { deviceId, status: "initializing", step: "connection" },
      completion: Promise.resolve().then(() => this.runInitialization(connection, setup, warning))
    };
    this.deviceSetups.set(deviceId, setup);
    return setup.completion;
  }

  private async runInitialization(connection: DeviceConnection, setup: DeviceSetup, gitTrackingWarning?: string): Promise<void> {
    const { deviceId, transport } = connection;
    const { prepareWindowsTerminal, prepareTerminal, startMcp, codexInstaller } = this.deps;
    const nativeShell = this.deps.usesPowerShell?.(connection);
    const steps: [DeviceInitializationStep, () => Promise<void>][] = [];
    if (transport === "ssh") steps.push(["connection", () => this.probeConnection(connection)]);
    if (transport === "local" && prepareWindowsTerminal) steps.push(["windows-terminal", prepareWindowsTerminal]);
    if (!nativeShell && prepareTerminal) steps.push(["terminal", () => prepareTerminal(connection)]);
    const prepareGit = this.deps.prepareGitTracking;
    if (transport === "ssh" && prepareGit && !gitTrackingWarning) steps.push(["git-hook", async () => { await prepareGit(connection); }]);
    if (!nativeShell && codexInstaller) steps.push(["skill", () => this.ensurePlanningSkill(connection)]);
    if (startMcp) steps.push(["mcp", async () => {
      await startMcp();
      if (transport === "ssh") await this.waitForMcpTunnel(deviceId, setup);
    }]);
    const assertCurrent = () => {
      const current = this.store.snapshot().connections.find(item => item.deviceId === deviceId);
      if (this.stopped || this.deviceSetups.get(deviceId) !== setup || !current || this.initializationKey(current) !== setup.connection) {
        throw new Error("The device connection changed during initialization. Retry with the current connection.");
      }
    };
    let step: DeviceInitializationStep = "connection";
    try {
      for (const [name, run] of steps) {
        step = name;
        assertCurrent();
        setup.state = { deviceId, status: "initializing", step };
        this.deps.changed();
        await run();
      }
      assertCurrent();
      setup.state = { deviceId, status: "ready", ...(gitTrackingWarning ? { gitTrackingWarning } : {}) };
    } catch (error) {
      setup.state = { deviceId, status: "failed", step, error: errorMessage(error) };
      throw error;
    } finally {
      if (!this.stopped && this.deviceSetups.get(deviceId) === setup) this.deps.changed();
    }
  }

  private managedTunnel(deviceId: string): SshTunnelRuntime | undefined {
    return this.deps.tunnels.statuses?.().find(tunnel => tunnel.deviceId === deviceId && tunnel.managed === "codex-document");
  }

  private async waitForMcpTunnel(deviceId: string, setup: DeviceSetup): Promise<void> {
    this.syncTunnels();
    if (!this.documentTunnels.has(deviceId)) throw new Error("Could not allocate a port for the SuperThread MCP tunnel.");
    this.deps.tunnels.retryManaged?.(deviceId);
    const deadline = Date.now() + MCP_TUNNEL_TIMEOUT_MS;
    while (Date.now() < deadline && this.deviceSetups.get(deviceId) === setup) {
      if (this.managedTunnel(deviceId)?.status === "active") return;
      await delay(150);
    }
    throw new Error(this.managedTunnel(deviceId)?.error ?? "Timed out establishing the SuperThread MCP tunnel.");
  }

  private probeConnection(connection: DeviceConnection): Promise<void> {
    const key = JSON.stringify(connection);
    const current = this.connectionProbes.get(key);
    if (current) return current;
    const probe = this.deps.runner(connection).run("true", [], { timeoutMs: 8_000 }).then(() => {}).finally(() => this.connectionProbes.delete(key));
    this.connectionProbes.set(key, probe);
    return probe;
  }

  documentPort(device: Device): number | undefined {
    return device.type === "remote" ? this.documentTunnels.get(device.id)?.sourcePort : this.deps.documentPort();
  }

  tunnelStatuses(): SshTunnelRuntime[] { return this.deps.tunnels.statuses?.() ?? []; }

  private syncTunnels(): void {
    const { connections } = this.store.snapshot();
    const port = this.deps.documentPort();
    if (port) {
      const remoteIds = new Set(connections.filter((connection) => connection.transport === "ssh").map((connection) => connection.deviceId));
      for (const deviceId of this.documentTunnels.keys()) {
        if (!remoteIds.has(deviceId)) this.documentTunnels.delete(deviceId);
      }
      const occupied = new Set(connections.flatMap(({ config }) => (config.tunnels ?? [])
        .filter((tunnel) => tunnel.direction === "remote-to-local").map((tunnel) => tunnel.sourcePort)));
      for (const tunnel of this.documentTunnels.values()) occupied.add(tunnel.sourcePort);
      let nextPort = 47_000;
      for (const deviceId of remoteIds) {
        if (this.documentTunnels.has(deviceId)) continue;
        while (nextPort <= 65_535 && occupied.has(nextPort)) nextPort++;
        if (nextPort > 65_535) break;
        this.documentTunnels.set(deviceId, { direction: "remote-to-local", sourcePort: nextPort, destinationHost: "127.0.0.1", destinationPort: port });
        occupied.add(nextPort);
      }
    }
    this.deps.tunnels.sync(connections, this.documentTunnels);
  }

  private assertTunnelBindings(snapshot: AppSnapshot, connection: DeviceConnection): void {
    const connections = snapshot.connections.map((other) => {
      const managed = this.documentTunnels.get(other.deviceId);
      return managed ? { ...other, config: { ...other.config, tunnels: [...(other.config.tunnels ?? []), managed] } } : other;
    });
    const own = this.documentTunnels.get(connection.deviceId);
    if (own && connection.config.tunnels?.some((tunnel) => tunnel.direction === "remote-to-local" && tunnel.sourcePort === own.sourcePort)) {
      throw new Error(`Remote port ${own.sourcePort} is reserved for the SuperThread MCP tunnel`);
    }
    const conflict = tunnelConflicts(connection, connections)[0];
    if (!conflict) return;
    const tunnel = connection.config.tunnels![conflict.index]!;
    const owner = snapshot.devices.find((device) => device.id === conflict.deviceId)?.name ?? conflict.deviceId;
    throw new Error(`${tunnel.direction === "local-to-remote" ? "Local" : "Remote"} port ${tunnel.sourcePort} already has a tunnel on ${owner}`);
  }

  private writeDevice<T>(operation: () => Promise<T>): Promise<T> {
    const write = this.deviceWrites.then(operation);
    this.deviceWrites = write.then(() => {}, () => {});
    return write;
  }

  addDevice(input: AddRemoteDeviceInput): Promise<string> { return this.writeDevice(() => this.addRemoteDevice(input)); }

  private async addRemoteDevice(input: AddRemoteDeviceInput): Promise<string> {
    const deviceId = id("dev");
    const config = await this.deviceAuthentication(input);
    try {
      await this.store.update((draft) => {
        draft.devices.push({ id: deviceId, name: input.name, type: "remote", status: "unknown", createdAt: now(), codexRecordingEnabled: input.codexRecordingEnabled ?? true });
        draft.connections.push({
          deviceId,
          transport: "ssh",
          config: {
            ...config,
            ...(input.tunnels?.length ? { tunnels: input.tunnels } : {})
          }
        });
        this.assertTunnelBindings(draft, draft.connections[draft.connections.length - 1]!);
      });
    } catch (error) { await this.deps.credentials?.remove(config.credentialId); throw error; }
    this.syncTunnels();
    if (input.codexRecordingEnabled !== false) await this.setupCodexRecording(deviceId);
    await this.pingDevices();
    return deviceId;
  }

  updateDevice(input: UpdateRemoteDeviceInput): Promise<void> { return this.writeDevice(() => this.updateRemoteDevice(input)); }

  private async updateRemoteDevice(input: UpdateRemoteDeviceInput): Promise<void> {
    const snapshot = this.store.snapshot();
    const device = requireDevice(snapshot, input.id);
    if (device.type === "local") throw new Error("The local device is managed by SuperThread");
    const currentConnection = requireConnection(snapshot, input.id);
    const config = await this.deviceAuthentication(input, currentConnection.config);
    const tunnelConfig = input.tunnels ?? currentConnection.config.tunnels;
    try {
      await this.store.update((draft) => {
        const item = draft.devices.find((candidate) => candidate.id === input.id);
        const connection = draft.connections.find((candidate) => candidate.deviceId === input.id);
        const destinationChanged = connection && (connection.config.host !== input.host || connection.config.user !== input.user || connection.config.port !== input.port || connection.config.auth !== config.auth || connection.config.identityFile !== config.identityFile || connection.config.credentialId !== config.credentialId);
        if (item) Object.assign(item, { name: input.name, ...(input.codexRecordingEnabled !== undefined ? { codexRecordingEnabled: input.codexRecordingEnabled } : {}), ...(destinationChanged ? { status: "unknown" } : {}) });
        if (item && destinationChanged) delete item.codexRecordingSetup;
        if (connection) Object.assign(connection, {
          transport: "ssh",
          config: {
            ...config,
            ...(tunnelConfig !== undefined ? { tunnels: tunnelConfig } : {})
          }
        });
        if (connection) this.assertTunnelBindings(draft, connection);
      });
    } catch (error) {
      if (config.credentialId !== currentConnection.config.credentialId) await this.deps.credentials?.remove(config.credentialId);
      throw error;
    }
    if (config.credentialId !== currentConnection.config.credentialId) await this.deps.credentials?.remove(currentConnection.config.credentialId);
    this.syncTunnels();
    if (requireDevice(this.store.snapshot(), input.id).codexRecordingEnabled) await this.setupCodexRecording(input.id);
    this.deps.changed();
  }

  async setDeviceCodexRecording(input: SetDeviceCodexRecordingInput): Promise<void> {
    this.recordingSetups.delete(input.deviceId);
    await this.store.update((draft) => {
      requireDevice(draft, input.deviceId).codexRecordingEnabled = input.enabled;
    });
    this.deps.changed();
    if (input.enabled) await this.setupCodexRecording(input.deviceId);
  }

  private async deviceAuthentication(input: AddRemoteDeviceInput, current?: DeviceConnection["config"]): Promise<DeviceConnection["config"]> {
    if (this.deps.credentials) return this.deps.credentials.prepare(input, current);
    if (input.auth && input.auth !== "ssh-config") throw new Error("SSH credential storage is unavailable.");
    return { host: input.host, user: input.user, port: input.port, ...(input.auth ? { auth: input.auth } : {}) };
  }

  private async setupCodexRecording(deviceId: string): Promise<void> {
    if (!this.deps.codexInstaller) return;
    const snapshot = this.store.snapshot();
    const device = requireDevice(snapshot, deviceId);
    if (!device.codexRecordingEnabled) return;
    const connection = requireConnection(snapshot, deviceId);
    if (this.deps.usesPowerShell?.(connection)) return;
    const operation = Symbol();
    this.recordingSetups.set(deviceId, operation);
    let setup: NonNullable<Device["codexRecordingSetup"]>;
    try {
      const message = await this.deps.codexInstaller.installRecording(connection);
      setup = { status: "installed", message };
    } catch (error) {
      setup = { status: "error", message: errorMessage(error) };
    }
    await this.store.update((draft) => {
      const current = draft.devices.find((item) => item.id === deviceId);
      if (current?.codexRecordingEnabled && this.recordingSetups.get(deviceId) === operation &&
        JSON.stringify(draft.connections.find((item) => item.deviceId === deviceId)) === JSON.stringify(connection)) {
        current.codexRecordingSetup = setup;
      }
    });
    if (this.recordingSetups.get(deviceId) === operation) this.recordingSetups.delete(deviceId);
    this.deps.changed();
  }

  private ensurePlanningSkill(connection: DeviceConnection): Promise<void> {
    const installer = this.deps.codexInstaller;
    if (!installer || this.deps.usesPowerShell?.(connection)) return Promise.resolve();
    const deviceId = connection.deviceId;
    const signature = JSON.stringify(connection);
    const current = this.planningSkillChecks.get(deviceId);
    if (current?.connection === signature) return current.promise;
    const promise = installer.installPlanningSkill(connection).catch((error) => {
      if (this.planningSkillChecks.get(deviceId)?.promise === promise) this.planningSkillChecks.delete(deviceId);
      throw error;
    });
    this.planningSkillChecks.set(deviceId, { connection: signature, promise });
    return promise;
  }

  private checkPlanningSkillInBackground(connection: DeviceConnection): Promise<void> {
    return this.ensurePlanningSkill(connection).catch(error => console.error(`Could not install the SuperThread planning skill on device ${connection.deviceId}`, error));
  }

  deleteDevice(deviceId: string): Promise<void> { return this.writeDevice(() => this.deleteRemoteDevice(deviceId)); }

  private async deleteRemoteDevice(deviceId: string): Promise<void> {
    let credentialId: string | undefined;
    await this.store.update((draft) => {
      const device = requireDevice(draft, deviceId);
      if (device.type === "local") throw new Error("The local device cannot be deleted");
      if (draft.checkouts.some(item => item.deviceId === deviceId) || draft.workspaces.some(item => item.deviceId === deviceId)) {
        throw new Error("Remove this device’s project checkouts and workspaces before deleting it");
      }
      credentialId = draft.connections.find(item => item.deviceId === deviceId)?.config.credentialId;
      draft.connections = draft.connections.filter((connection) => connection.deviceId !== deviceId);
      draft.devices = draft.devices.filter((item) => item.id !== deviceId);
    });
    this.planningSkillChecks.delete(deviceId);
    this.deviceSetups.delete(deviceId);
    this.syncTunnels();
    await this.deps.credentials?.remove(credentialId);
    this.deps.changed();
  }

  private checkDevicesInBackground(deviceIds: string[]): void {
    if (!deviceIds.length) return;
    void this.pingDevices(new Set(deviceIds)).catch(error => console.error("Could not check device connectivity", error));
  }

  async pingDevices(deviceIds?: ReadonlySet<string>): Promise<AppSnapshot> {
    const snapshot = this.store.snapshot();
    const devices = snapshot.devices.filter(device => !deviceIds || deviceIds.has(device.id));
    const statuses = await Promise.all(devices.map(async (device) => {
      const connection = requireConnection(snapshot, device.id);
      if (device.type === "local") return { connection, status: "online" } as const;
      try {
        await this.probeConnection(connection);
        return { connection, status: "online" } as const;
      } catch { return { connection, status: "offline" } as const; }
    }));
    const statusMap = new Map(statuses.map(result => [result.connection.deviceId, result]));
    const result = await this.store.update((draft) => {
      for (const device of draft.devices) {
        const checked = statusMap.get(device.id);
        if (!checked) continue;
        const current = draft.connections.find(connection => connection.deviceId === device.id);
        if (JSON.stringify(current) !== JSON.stringify(checked.connection)) {
          statusMap.delete(device.id);
          continue;
        }
        device.status = checked.status;
      }
    });
    this.deps.changed();
    await Promise.all(result.devices.flatMap(device => {
      const checked = statusMap.get(device.id);
      return checked?.status === "online" ? [this.checkPlanningSkillInBackground(checked.connection)] : [];
    }));
    return result;
  }

  async browseDirectory(input: BrowseDirectoryInput): Promise<DirectoryListing> {
    const snapshot = this.store.snapshot();
    const device = requireDevice(snapshot, input.deviceId);
    try {
      return await this.deps.directory(device, requireConnection(snapshot, device.id)).list(input.path);
    } catch (error) {
      throw new Error(`Unable to list directories on ${device.name}: ${errorMessage(error)}`);
    }
  }

  async runCommand(deviceId: string, command: string, progress: import("../runtime/command-runner").CommandProgress = {}): Promise<string> {
    const snapshot = this.store.snapshot();
    requireDevice(snapshot, deviceId);
    const connection = requireConnection(snapshot, deviceId);
    const runner = this.deps.runner(connection);
    const options = {
      timeoutMs: progress.onOutput ? 600_000 : 30_000, preserveOutput: true,
      signal: progress.signal ?? new AbortController().signal, onOutput: progress.onOutput
    };
    if (this.deps.usesPowerShell?.(connection)) return (await runner.run(windowsPowerShell, powerShellArgs(command), options)).stdout;
    const result = await runner.run("sh", ["-c", interactiveLoginShellCommand(command)], options);
    return result.stdout;
  }

  async saveTerminalPreset(input: SaveTerminalPresetInput): Promise<void> {
    const name = input.name.trim();
    const directory = await this.browseDirectory({ deviceId: input.deviceId, path: input.path });
    await this.store.update((draft) => {
      const device = requireDevice(draft, input.deviceId);
      const presets = device.terminalPresets ?? [];
      const existing = input.id ? presets.find((preset) => preset.id === input.id) : undefined;
      if (input.id && !existing) throw new Error("Custom terminal entry no longer exists on this device");
      if (presets.some((preset) => preset.id !== input.id && canonicalName(preset.name) === canonicalName(name))) {
        throw new Error(`A custom terminal named ${name} already exists on ${device.name}`);
      }
      if (existing) Object.assign(existing, { name, path: directory.path });
      else presets.push({ id: id("terminal"), name, path: directory.path });
      device.terminalPresets = presets;
    });
    this.deps.changed();
  }

  async deleteTerminalPreset(input: DeleteTerminalPresetInput): Promise<void> {
    await this.store.update((draft) => {
      const device = requireDevice(draft, input.deviceId);
      device.terminalPresets = device.terminalPresets?.filter((preset) => preset.id !== input.id);
    });
    this.deps.changed();
  }

  setWindowOpen(open: boolean): void {
    this.windowOpen = open;
    this.deps.tunnels.setReconnectEnabled(open);
  }

  suspendTunnels(): void {
    this.deps.tunnels.setManagedSuspended?.(true);
  }

  reconnectTunnels(): void {
    this.deps.tunnels.setManagedSuspended?.(false);
    if (this.windowOpen) this.deps.tunnels.reconnectAll();
  }
}
