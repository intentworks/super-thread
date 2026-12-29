import { desktopError } from "../desktop-error";
import { RemoteSshFields, useRemoteSshForm } from "./RemoteSshFields";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRightLeft, FolderGit2, Laptop, Pencil, Plus, RefreshCw, Server, TerminalSquare, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { toast } from "sonner";
import type { AppSnapshot, Device, DeviceConnection, SshTunnelConfig, SshTunnelRuntime } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Field, Modal } from "./Modal";
import { sameTunnel, tunnelBinding, tunnelConflicts } from "@/shared/ssh-tunnels";
import { SshTunnelFields, SuperThreadMcpTunnel, TunnelMapping, TunnelStatus } from "./SshTunnelFields";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";
import { CodexRecordingField, CodexRecordingHelp } from "./CodexRecordingField";

export function DeviceList({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const client = useQueryClient();
  const { data: runtimes = [] } = useQuery({ queryKey: ["tunnel-statuses"], queryFn: () => window.desktop.tunnelStatuses() });
  const openDialog = useWorkbenchStore((state) => state.openDialog);
  const [checking, setChecking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const recordingHelpId = useId();
  const editing = snapshot.devices.find((device) => device.id === editingId && device.type === "remote");
  const editingConnection = snapshot.connections.find((connection) => connection.deviceId === editingId);

  const checkConnections = async (): Promise<void> => {
    setChecking(true);
    try {
      await window.desktop.pingDevices();
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success("Device status refreshed");
    } catch (error) { toast.error(desktopError(error)); }
    finally { setChecking(false); }
  };

  const remove = async (device: Device): Promise<void> => {
    if (!confirm(`Delete the device “${device.name}”?\n\nIts SSH connection settings will be removed.`)) return;
    setBusyId(device.id);
    try {
      await window.desktop.deleteDevice(device.id);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success(`${device.name} deleted`);
    } catch (error) { toast.error(desktopError(error)); }
    finally { setBusyId(null); }
  };

  return (
    <main className="device-page">
      <header className="device-page-header drag">
        <SidebarReopenButton />
        <div><h1>Devices</h1><p>Manage the machines that own project checkouts, workspaces, and terminal runtimes.</p></div>
        <div className="device-header-actions no-drag">
          <button className="button" disabled={checking} onClick={() => void checkConnections()}><RefreshCw className={checking ? "spinning" : ""} size={14} /> {checking ? "Checking…" : "Check connections"}</button>
          <button className="button primary" onClick={() => openDialog("device")}><Plus size={14} /> Add Device</button>
        </div>
      </header>
      <section className="device-page-body no-drag">
        <div className="device-summary">
          <span><strong>{snapshot.devices.length}</strong> devices</span>
          <span><i className="status-dot online" /><strong>{snapshot.devices.filter((device) => device.status === "online").length}</strong> online</span>
          <span><i className="status-dot offline" /><strong>{snapshot.devices.filter((device) => device.status === "offline").length}</strong> offline</span>
        </div>
        <div className="device-recording-help"><CodexRecordingHelp id={recordingHelpId} /></div>
        <div className="device-cards">
          {snapshot.devices.map((device) => {
            const connection = snapshot.connections.find((item) => item.deviceId === device.id);
            const checkouts = snapshot.checkouts.filter((checkout) => checkout.deviceId === device.id);
            const workspaces = snapshot.workspaces.filter((workspace) => workspace.deviceId === device.id);
            const busy = busyId === device.id;
            const initialization = snapshot.deviceInitializations?.find(state => state.deviceId === device.id);
            const gitWarning = initialization?.status === "ready" ? initialization.gitTrackingWarning :
              initialization?.status === "failed" && initialization.step === "git-hook" ? initialization.error : undefined;
            const address = device.type === "local"
              ? window.desktop.platform === "win32" ? "This PC" : "This Mac"
              : `${connection?.config.user ? `${connection.config.user}@` : ""}${connection?.config.host || "Not configured"}${connection?.config.port && connection.config.port !== 22 ? `:${connection.config.port}` : ""}`;
            return (
              <article className="device-card" key={device.id}>
                <div className={`device-card-icon ${device.status}`}>{device.type === "local" ? <Laptop size={19} /> : <Server size={19} />}</div>
                <div className="device-card-content">
                  <div className="device-card-title"><strong>{device.name}</strong><span className={`device-status ${device.status}`}><i />{device.status}</span>{device.type === "local" && <span className="device-kind">Local</span>}</div>
                  <code>{address}</code>
                  <div className="device-usage"><span><FolderGit2 size={12} /> {checkouts.length} {checkouts.length === 1 ? "project checkout" : "project checkouts"}</span><span><TerminalSquare size={12} /> {workspaces.length} {workspaces.length === 1 ? "workspace" : "workspaces"}</span>{device.type === "remote" && <span><ArrowRightLeft size={12} /> {1 + (connection?.config.tunnels?.length ?? 0)} {connection?.config.tunnels?.length ? "tunnels" : "tunnel"}</span>}</div>
                  {gitWarning && <p className="workspace-change-warning">Main commit tracking unavailable. {gitWarning}</p>}
                  {device.type === "remote" && <DeviceTunnels connection={connection} runtimes={runtimes} />}
                  {device.type === "local" && window.desktop.platform === "win32"
                    ? <p className="device-recording-status">Codex recording is available on macOS and SSH devices.</p>
                    : <DeviceCodexRecording key={device.id} device={device} helpId={recordingHelpId} />}
                </div>
                <div className="device-card-actions">
                  {gitWarning && <button type="button" className="button" onClick={() =>
                    useWorkbenchStore.setState({ deviceInitializationId: device.id })}>Set up Git tracking</button>}
                  {device.type === "remote" && <button className="button" disabled={busy} onClick={() => setEditingId(device.id)}><Pencil size={13} /> Edit</button>}
                  <button className="icon-button danger-button" disabled={device.type === "local" || busy || checkouts.length > 0 || workspaces.length > 0} title={device.type === "local" ? "The local device is managed by SuperThread" : checkouts.length > 0 || workspaces.length > 0 ? "Remove project checkouts and workspaces before deleting this device" : "Delete device"} onClick={() => void remove(device)}><Trash2 size={14} /></button>
                </div>
              </article>
            );
          })}
        </div>
      </section>
      {editing && editingConnection && <EditDeviceDialog key={editing.id} device={editing} connection={editingConnection} snapshot={snapshot} runtimes={runtimes} onClose={() => setEditingId(null)} />}
    </main>
  );
}

function DeviceCodexRecording({ device, helpId }: { device: Device; helpId: string }): React.ReactNode {
  const client = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const restoreToggleFocus = useRef(false);
  const [enabled, setEnabled] = useState(device.codexRecordingEnabled === true);
  const [busy, setBusy] = useState(false);
  const changed = enabled !== !!device.codexRecordingEnabled;
  const setupError = device.codexRecordingEnabled && device.codexRecordingSetup?.status === "error" ? device.codexRecordingSetup.message : null;
  useEffect(() => setEnabled(device.codexRecordingEnabled === true), [device.codexRecordingEnabled]);
  useEffect(() => {
    if (!busy && restoreToggleFocus.current) {
      form.current?.querySelector<HTMLInputElement>("input")?.focus();
      restoreToggleFocus.current = false;
    }
  }, [busy]);
  const save = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    try {
      await window.desktop.setDeviceCodexRecording({ deviceId: device.id, enabled });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      restoreToggleFocus.current = !enabled;
      toast.success("Codex recording settings saved");
    } catch (error) { toast.error(desktopError(error)); }
    finally { setBusy(false); }
  };
  return <form ref={form} className="device-codex-recording" aria-label={`${device.name} Codex recording`} onSubmit={save}>
    <CodexRecordingField enabled={enabled} onChange={setEnabled} disabled={busy} helpId={helpId} />
    <span className="device-recording-status" role="status">{changed ? "Unsaved changes" : !device.codexRecordingEnabled ? "Off" : setupError ? "Setup failed" : device.codexRecordingSetup?.status === "installed" ? "Collector installed" : "Installs on next terminal"}</span>
    {(changed || device.codexRecordingEnabled) && <button className="button" type="submit" disabled={busy}>{busy ? "Saving…" : changed ? "Save recording setting" : "Reinstall collector"}</button>}
    {setupError && <p className="field-error" role="status">{setupError}</p>}
  </form>;
}

function DeviceTunnels({ connection, runtimes }: { connection?: DeviceConnection; runtimes: SshTunnelRuntime[] }): React.ReactNode {
  const deviceRuntimes = runtimes.filter((item) => item.deviceId === connection?.deviceId);
  const managed = deviceRuntimes.find((item) => item.managed === "codex-document");
  const customRuntimes = deviceRuntimes.filter((item) => !item.managed);
  const customTunnels = [...(connection?.config.tunnels ?? [])]
    .sort((a, b) => a.sourcePort - b.sourcePort || a.direction.localeCompare(b.direction));
  const active = customRuntimes.filter((item) => item.status === "active").length;
  const retrying = customRuntimes.filter((item) => item.status === "retrying").length;
  return <section className="device-tunnels" aria-label="SSH tunnels">
    <SuperThreadMcpTunnel runtime={managed} />
    {customTunnels.length > 0 && <details>
      <summary><span>{active}/{customTunnels.length} custom tunnels active{retrying > 0 && ` · ${retrying} retrying`}</span><span className="tunnel-port-preview">{customTunnels.slice(0, 4).map((tunnel) => <code key={tunnelBinding(tunnel)}>{tunnel.direction === "local-to-remote" ? "Local" : "Remote"} :{tunnel.sourcePort}</code>)}{customTunnels.length > 4 && <span>+{customTunnels.length - 4}</span>}</span></summary>
      <div className="device-tunnel-list">
        {customTunnels.map((tunnel) => {
          const runtime = customRuntimes.find((item) => sameTunnel(item.tunnel, tunnel));
          return <div className="device-tunnel-item" key={tunnelBinding(tunnel)}><div className="tunnel-row"><TunnelMapping tunnel={tunnel} /><TunnelStatus runtime={runtime} /></div>{runtime?.error && <div className="tunnel-error">{runtime.error}{runtime.status === "retrying" && " · Reconnects automatically"}</div>}</div>;
        })}
      </div>
    </details>}
  </section>;
}

function EditDeviceDialog({ device, connection, snapshot, runtimes, onClose }: { device: Device; connection: DeviceConnection; snapshot: AppSnapshot; runtimes: SshTunnelRuntime[]; onClose(): void }): React.ReactNode {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [codexRecordingEnabled, setCodexRecordingEnabled] = useState(device.codexRecordingEnabled === true);
  const [name, setName] = useState(device.name);
  const [host, setHost] = useState(connection.config.host || "");
  const ssh = useRemoteSshForm(connection.config);
  const [tunnels, setTunnels] = useState<SshTunnelConfig[]>(() => structuredClone(connection.config.tunnels ?? []));
  const draft: DeviceConnection = { ...connection, config: { host, ...ssh.config, tunnels } };
  const conflicts = tunnelConflicts(draft, snapshot.connections);
  const managed = runtimes.find((item) => item.managed === "codex-document" && item.deviceId === device.id);
  const usesManagedPort = tunnels.some((tunnel) => tunnel.direction === "remote-to-local" && tunnel.sourcePort === managed?.tunnel.sourcePort);
  const destinationChanged = host !== connection.config.host || ssh.config.user !== connection.config.user || ssh.config.port !== connection.config.port;

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (conflicts.length || usesManagedPort) return;
    setBusy(true);
    try {
      await window.desktop.updateDevice({ id: device.id, name, host, ...ssh.input, tunnels, codexRecordingEnabled });
      const checked = await window.desktop.pingDevices();
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      await client.invalidateQueries({ queryKey: ["tunnel-statuses"] });
      if (checked.devices.find((item) => item.id === device.id)?.status === "online") {
        toast.success(`${name.trim()} connected. Settings saved.`);
        useWorkbenchStore.setState({ deviceInitializationId: device.id });
      } else {
        toast.warning(`${name.trim()} saved, but SSH connection failed. Check the host and authentication settings.`);
      }
      onClose();
    } catch (error) { toast.error(desktopError(error)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open title="Edit remote device" description="Save changes, apply tunnels, and check SSH connectivity. The device status updates after the check." busy={busy} submitDisabled={conflicts.length > 0 || usesManagedPort || !ssh.valid(host)} submitLabel="Save & Connect" onClose={onClose} onSubmit={submit}>
      <div className="form-grid two"><Field label="Name"><input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} /></Field><Field label="Host"><input value={host} onChange={(event) => setHost(event.target.value)} required /></Field></div>
      <RemoteSshFields form={ssh} host={host} disabled={busy} />
      <SshTunnelFields value={tunnels} onChange={setTunnels} connection={draft} connections={snapshot.connections} devices={snapshot.devices} saved={destinationChanged ? [] : connection.config.tunnels} runtimes={destinationChanged ? runtimes.filter((runtime) => runtime.managed) : runtimes} />
      <CodexRecordingField enabled={codexRecordingEnabled} onChange={setCodexRecordingEnabled} disabled={busy} />
    </Modal>
  );
}
