import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Download, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { agentSettingsSchema, customAgentOwner, formatLaunch, type AgentSettingsInput, type ConfiguredAgent } from "@/shared/plugins/agent-settings";
import { Modal } from "../workspace/components/Modal";
import { useAgents } from "./use-agents";
import { pluginError } from "./use-plugins";
import type { AgentInstallState } from "@/shared/plugins/contract";

const running = (job?: AgentInstallState) => job?.stage === "Installing" || job?.stage === "Verifying";
const preferences = (agent: ConfiguredAgent): AgentSettingsInput => ({
  ...(agent.pluginId === customAgentOwner && { name: agent.name }),
  agentId: agent.id, pluginId: agent.pluginId, launch: formatLaunch(agent), install: agent.installCommand, enabled: agent.enabled
});

function InstallProgress({ job, cancel }: { job: AgentInstallState; cancel: () => void }) {
  const log = useRef<HTMLPreElement>(null);
  const [, tick] = useState(0);
  const active = running(job);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [job.output]);
  const seconds = Math.floor((Date.now() - job.startedAt) / 1000);
  return <div className="agent-progress">
    {active && <div className="plugin-controls">
      <span role="status">{job.stage} · {seconds}s elapsed</span>
      <button type="button" className="button" onClick={cancel}>Cancel installation</button>
    </div>}
    {job.stage === "Cancelled" && <div role="status">Installation cancelled</div>}
    {job.error && <div role="alert" className="field-error">{job.error}</div>}
    {job.output ? <pre ref={log}>{job.output.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "")}</pre> :
      active && <div className="settings-hint">{job.stage === "Installing" ? "Waiting for installer output…" : "Checking the installed version…"}</div>}
  </div>;
}

export function AgentSettings(): React.ReactNode {
  const client = useQueryClient();
  const snapshot = useQuery({ queryKey: ["snapshot"], queryFn: () => window.desktop.snapshot() });
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<AgentSettingsInput>();
  const [remove, setRemove] = useState<ConfiguredAgent>();
  const [expanded, setExpanded] = useState("");
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const devices = snapshot.data?.devices ?? [];
  const device = selected ? devices.find(item => item.id === selected) : devices.find(item => item.type === "local") ?? devices[0];
  const { rows, loading, error: listError } = useAgents(device?.id, true, true);

  const installs = useQuery({
    queryKey: ["agent-installs", device?.id],
    enabled: !!device,
    queryFn: () => window.desktop.plugins.agentInstalls(device!.id),
    refetchInterval: query => query.state.data?.some(running) ? 500 : false,
    retry: false
  });

  const save = async (settings: AgentSettingsInput) => {
    if (!device || busy) return;
    setBusy(settings.agentId);
    setError("");
    try {
      const result = agentSettingsSchema.safeParse(settings);
      if (!result.success) throw new Error(result.error.issues[0]!.message);
      await window.desktop.plugins.saveAgent(device.id, result.data);
      await client.invalidateQueries({ queryKey: ["agents", device.id] });
      void client.invalidateQueries({ queryKey: ["agent-installs", device.id] });
      setDraft(undefined);
      if (draft) setFilter("");
    } catch (cause) { setError(pluginError(cause)); }
    finally { setBusy(""); }
  };

  const removeAgent = async () => {
    if (!device || !remove || busy) return;
    setBusy(remove.id);
    setError("");
    try {
      await window.desktop.plugins.removeCustomAgent(device.id, remove.id);
      await client.invalidateQueries({ queryKey: ["agents", device.id] });
      setRemove(undefined);
      setDraft(undefined);
      if (draft) setFilter("");
    } catch (cause) { setError(pluginError(cause)); }
    finally { setBusy(""); }
  };

  const install = async (agent: ConfiguredAgent) => {
    if (!device) return;
    const queryKey = ["agent-installs", device.id];
    setError("");
    await client.cancelQueries({ queryKey });
    client.setQueryData<AgentInstallState[]>(queryKey, previous => [
      ...(previous ?? []).filter(job => job.agentId !== agent.id),
      { agentId: agent.id, startedAt: Date.now(), stage: "Installing", output: "" }
    ]);
    try {
      await window.desktop.plugins.installAgent(device.id, agent.id);
    } catch (cause) { setError(pluginError(cause)); }
    finally {
      void client.invalidateQueries({ queryKey });
      void client.invalidateQueries({ queryKey: ["agents", device.id] });
      void client.invalidateQueries({ queryKey: ["agent-verification", device.id, agent.pluginId, agent.id] });
    }
  };

  const editing = rows.find(({ agent }) => agent.id === draft?.agentId && agent.pluginId === draft.pluginId);
  if (draft) return <form className="settings-form" onSubmit={event => { event.preventDefault(); void save(draft); }}>
    <section className="settings-group">
      <h3>{editing ? `Edit ${editing.agent.name}` : "Add Agent"} · {device?.name}</h3>
      {draft.pluginId === customAgentOwner && <label className="field">Name
        <input autoFocus required maxLength={80} value={draft.name} disabled={!!busy}
          onChange={event => setDraft({ ...draft, name: event.target.value })} />
      </label>}
      <label className="field">Launch command
        <input autoFocus={draft.pluginId !== customAgentOwner} required spellCheck={false} value={draft.launch} disabled={!!busy}
          onChange={event => setDraft({ ...draft, launch: event.target.value })} />
      </label>
      <div className="settings-hint">Enter an executable and arguments. Quote paths containing spaces. A new executable is checked with --version.</div>
      <label className="field">Install command
        <input spellCheck={false} maxLength={4096} value={draft.install} disabled={!!busy} placeholder="Manual installation"
          onChange={event => setDraft({ ...draft, install: event.target.value })} />
      </label>
      {error && <div className="field-error" role="alert">{error}</div>}
      <div className="plugin-controls">
        {editing && draft.pluginId === customAgentOwner && <button type="button" className="button" disabled={!!busy}
          onClick={() => setRemove(editing.agent)}>Remove…</button>}
        <button type="button" className="button" disabled={!!busy} onClick={() => { setDraft(undefined); setError(""); }}>Cancel</button>
        <button type="submit" className="button primary" disabled={!!busy || (!editing && draft.pluginId !== customAgentOwner)}>{busy ? "Saving…" : "Save"}</button>
      </div>
    </section>
    {remove && <Modal open busy={!!busy} title={`Remove ${remove.name}?`} submitLabel="Remove"
      onClose={() => setRemove(undefined)} onSubmit={event => { event.preventDefault(); event.stopPropagation(); void removeAgent(); }}>
      <p>Remove this configuration from {device?.name}? The program will stay installed. Saved sessions for this Agent cannot resume.</p>
      {error && <div role="alert" className="field-error">{error}</div>}
    </Modal>}
  </form>;

  const visible = rows.filter(({ agent }) => agent.name.toLowerCase().includes(filter.trim().toLowerCase()));
  return <div className="settings-form agent-settings-list">
    {device ? <div className="plugin-controls">
      <label className="field">Device <select value={device.id} disabled={!!busy} onChange={event => { setSelected(event.target.value); setError(""); setFilter(""); }}>
        {devices.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <button className="button" disabled={!!busy} onClick={() => void client.invalidateQueries({ queryKey: ["agent-verification", device.id] })}>Check again</button>
      <button type="button" className="button primary" disabled={!!busy} onClick={() => {
        setError("");
        setSelected(device.id);
        setDraft({ pluginId: customAgentOwner, agentId: `custom.${crypto.randomUUID()}`, name: "", launch: "", install: "", enabled: true });
      }}><Plus size={14} /> Add Agent</button>
    </div> : !snapshot.isLoading && <div className="settings-hint">Add a Device to configure Agents.</div>}
    {(error || listError || installs.error || snapshot.error) && <div className="field-error" role="alert">{error || pluginError(listError ?? installs.error ?? snapshot.error)}</div>}
    {loading && <div>Loading agents…</div>}
    {(rows.length > 6 || filter) && <label className="field"><input type="search" aria-label="Filter agents"
      placeholder="Filter agents" value={filter} onChange={event => setFilter(event.target.value)} /></label>}
    {filter && !visible.length && <div className="settings-hint">No matching agents</div>}
    <div>
      {visible.map(({ agent, status, message }) => {
        const job = installs.data?.find(item => item.agentId === agent.id);
        const active = running(job);
        const installed = status === "Ready" || status === "Disabled";
        const canInstall = agent.installCommand && (status === "Not installed" || status === "Check failed");
        return <section className="agent-settings-row" key={agent.id}>
          <div className="agent-heading">
            <button type="button" className="agent-summary" aria-expanded={expanded === agent.id}
              onClick={() => setExpanded(expanded === agent.id ? "" : agent.id)}>
              <ChevronRight size={14} />
              <strong title={agent.name}>{agent.name}</strong>
              <span className="agent-status" role="status" data-ready={!active && status === "Ready"}>{active ? job?.stage : status}</span>
              {!active && installed && message && <span className="agent-version" title={message}>{message}</span>}
            </button>
            {!active && <>
              {installed && <label className="agent-toggle" title={`Enable ${agent.name}`}>
                <input type="checkbox" role="switch" aria-label={`Enable ${agent.name}`} checked={agent.enabled}
                  disabled={!!busy} onChange={event => void save({ ...preferences(agent), enabled: event.target.checked })} />
              </label>}
              {canInstall && <button className="button" disabled={!!busy} onClick={() => void install(agent)}>
                <Download size={14} /> {job?.stage === "Failed" ? "Retry" : "Install"}
              </button>}
              <button className="button" disabled={!!busy} onClick={() => {
                setError("");
                setSelected(device!.id);
                setDraft(preferences(agent));
              }}>Edit</button>
            </>}
          </div>
          {expanded === agent.id && <div className="agent-details">
            <div>Launch command <code>{formatLaunch(agent)}</code></div>
            <div>Install command <code>{agent.installCommand || "Manual installation"}</code></div>
            {!active && !installed && message && <div className="settings-hint">{message}</div>}
          </div>}
          {job && job.stage !== "Installed" && (active || !installed) &&
            <InstallProgress job={job} cancel={() => void window.desktop.plugins.cancelAgentInstall(device!.id, agent.id)
              .catch(cause => setError(pluginError(cause)))} />}
        </section>;
      })}
    </div>
  </div>;
}
