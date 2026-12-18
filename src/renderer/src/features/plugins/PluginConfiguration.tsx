import { useEffect, useState } from "react";
import type { PageManifest } from "@/shared/plugins/manifest";
import type { PluginConfiguration as Configuration } from "@/shared/plugins/page-contract";
import { Field, Modal } from "../workspace/components/Modal";
import { pluginError } from "./use-plugins";

interface Row { id: number; key: string; value: string; secret: boolean; saved: boolean; declared?: PageManifest["env"][number] }

export function PluginConfiguration({ manifest, close }: { manifest: PageManifest; close(): void }) {
  const [data, setData] = useState<Configuration>();
  const [rows, setRows] = useState<Row[]>([]);
  const [origins, setOrigins] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [clearing, setClearing] = useState(false);
  const api = window.desktop.plugins;

  const load = async () => {
    const result = await api.configuration(manifest.id);
    setData(result);
    setOrigins(result.origins.join("\n"));
    const saved = new Map(result.values.map(item => [item.key, item]));
    const fields = manifest.env.map((field, id): Row => {
      const stored = saved.get(field.key);
      saved.delete(field.key);
      return { id, key: field.key, value: stored?.value ?? field.default ?? "",
        secret: !!field.secret || !!stored?.secret, saved: !!stored, declared: field };
    });
    setRows([...fields, ...[...saved.values()].map((item, index) => ({
      id: fields.length + index, key: item.key, value: item.value ?? "", secret: item.secret, saved: true
    }))]);
  };

  useEffect(() => { void load().catch(cause => setError(pluginError(cause))); }, [manifest.id]);
  const run = async (operation: () => Promise<void>) => {
    setError("");
    setBusy(true);
    try { await operation(); }
    catch (cause) { setError(pluginError(cause)); }
    finally { setBusy(false); }
  };
  const change = (id: number, patch: Partial<Row>) => setRows(items => items.map(item => item.id === id ? { ...item, ...patch } : item));
  const save = () => run(async () => {
    await api.configure(manifest.id, {
      values: rows.filter(row => row.key && (row.saved || row.value || !row.declared)).map(row => ({
        key: row.key, secret: row.secret, value: row.secret && !row.value && row.saved ? null : row.value
      })),
      origins: origins.split(/\r?\n/).map(value => value.trim()).filter(Boolean)
    });
    close();
  });

  return <Modal open title={`Configure ${manifest.name}`} busy={busy} submitLabel="Save"
    submitDisabled={!data || data.retained || clearing} onClose={close}
    onSubmit={event => { event.preventDefault(); if (data && !data.retained && !clearing) void save(); }}>
    {error && <p role="alert" className="field-error selectable">{error}</p>}
    {!data && !error && <p role="status">Loading plugin settings…</p>}
    {data?.retained ? <div className="plugin-details">
      <p>This plugin ID has settings and data from a previous installation.</p>
      <div className="plugin-controls">
        <button className="button" type="button" disabled={busy} onClick={() => void run(async () => { await api.restoreData(manifest.id, true); await load(); })}>Restore saved data</button>
        <button className="button danger" type="button" disabled={busy} onClick={() => void run(async () => { await api.restoreData(manifest.id, false); await load(); })}>Discard saved data</button>
      </div>
    </div> : data && <div className="settings-form">
      <p className="settings-hint">This plugin can read its own variables, including secret values.</p>
      {rows.map(row => <div className="plugin-env-row" key={row.id}>
        {!row.declared && <Field label="Variable name"><input value={row.key} disabled={busy}
          onChange={event => change(row.id, { key: event.target.value, saved: row.saved && event.target.value === row.key })} placeholder="API_KEY" /></Field>}
        <Field label={row.declared?.label ?? "Value"} hint={row.declared?.description ?? (row.secret && row.saved ? "Leave blank to keep the saved secret." : undefined)}>
          <input type={row.secret ? "password" : "text"} autoComplete="off" disabled={busy} value={row.value}
            onChange={event => change(row.id, { value: event.target.value })} />
        </Field>
        {!row.declared?.secret && <label><input type="checkbox" checked={row.secret} disabled={busy}
          onChange={event => change(row.id, { secret: event.target.checked, saved: false })} /> Secret</label>}
        <button type="button" className="button" disabled={busy || (!row.saved && !row.value && !!row.declared)}
          onClick={() => row.declared ? change(row.id, { saved: false, value: "" }) : setRows(items => items.filter(item => item.id !== row.id))}>
          {row.declared ? "Clear value" : "Remove variable"}
        </button>
      </div>)}
      <button type="button" className="button" disabled={busy || rows.length >= 64} onClick={() => setRows(items => [
        ...items, { id: Math.max(-1, ...items.map(item => item.id)) + 1, key: "", value: "", secret: false, saved: false }
      ])}>Add variable</button>
      {manifest.permissions.includes("network") && <>
        {!!manifest.network?.origins.length && <p className="settings-hint">Declared services · {manifest.network.origins.join(", ")}</p>}
        <Field label="Additional HTTP(S) origins" hint="One origin per line. Include the port for a local service when required.">
          <textarea value={origins} disabled={busy} onChange={event => setOrigins(event.target.value)} rows={4} spellCheck={false} />
        </Field>
      </>}
      <div className="plugin-controls">
        <span className="settings-hint">Storage · {data.storageBytes.toLocaleString()} bytes</span>
        {clearing ? <>
          <button type="button" className="button danger" disabled={busy} onClick={() => void run(async () => {
            await api.clearStorage(manifest.id);
            setData(current => current && { ...current, storageBytes: 2 });
            setClearing(false);
          })}>Confirm clear</button>
          <button type="button" className="button" disabled={busy} onClick={() => setClearing(false)}>Cancel</button>
        </> : <button type="button" className="button" disabled={busy || data.storageBytes <= 2} onClick={() => setClearing(true)}>Clear storage…</button>}
      </div>
    </div>}
  </Modal>;
}
