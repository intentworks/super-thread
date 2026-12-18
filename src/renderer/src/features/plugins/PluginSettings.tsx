import { useState } from "react";
import { FolderPlus, Puzzle } from "lucide-react";
import type { BundledPluginManifest, ImportPreview } from "@/shared/plugins/contract";
import { FILE_PREVIEW_PLUGIN_ID } from "@/shared/plugins/file-preview";
import { actionPermissions, type PageManifest, type PluginManifest, type PluginPermission } from "@/shared/plugins/manifest";
import { Modal } from "../workspace/components/Modal";
import { pluginError, usePlugins } from "./use-plugins";
import { PluginConfiguration } from "./PluginConfiguration";
import guide from "../../../../../docs/plugin-development.md?raw";

const permissionLabel: Record<PluginPermission, string> = {
  "workspace.read": "Workspace details and counts",
  "input.markdown": "One Markdown file you choose",
  "input.paste": "Text you paste"
};

const pagePermissionLabel: Record<PageManifest["permissions"][number], string> = {
  "workspace.read": "Workspace details and counts",
  "files.read": "Read files and folders you authorize",
  "files.write": "Create and write files you authorize",
  network: "Send HTTP(S) requests to declared or configured services",
  "terminal.input": "Request a confirmed paste into a workspace terminal",
  storage: "Save private plugin data"
};

type SettingsManifest = PluginManifest | BundledPluginManifest;

function Details({ manifest }: { manifest: SettingsManifest }) {
  return <>
    <div className="settings-hint selectable">{manifest.id} · v{manifest.version}</div>
    {manifest.description && <div>{manifest.description}</div>}
    {manifest.apiVersion === "native" ? <div className="settings-hint">Included with SuperThread · Workspace + · Tab</div> : manifest.apiVersion === 1 ? <ul className="settings-hint">
      {manifest.contributes.workspaceActions.map(action => <li key={action.id}>
        {action.title} · {actionPermissions(action).map(permission => permissionLabel[permission]).join(" / ")}
      </li>)}
    </ul> : <ul className="settings-hint">
      <li>{manifest.display === "modal" ? "Workspace menu · Dialog" : "Workspace + · Tab"}</li>
      {manifest.permissions.map(permission => <li key={permission}>{pagePermissionLabel[permission]}</li>)}
      {manifest.network?.origins.map(origin => <li key={origin}>{origin}</li>)}
      {manifest.env.some(field => field.secret) && <li>Plugin code can read the secret variables you provide.</li>}
    </ul>}
  </>;
}

export function PluginSettings() {
  const { data, error, isLoading } = usePlugins();
  const [preview, setPreview] = useState<ImportPreview>();
  const [remove, setRemove] = useState<SettingsManifest>();
  const [configure, setConfigure] = useState<PageManifest>();
  const [removeData, setRemoveData] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const plugins = window.desktop.plugins;
  const perform = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setFailure("");
    setNotice("");
    try { await operation(); }
    catch (cause) { setFailure(pluginError(cause)); }
    finally { setBusy(false); }
  };
  const choose = (expectedId?: string) => perform(async () => {
    const next = await plugins.importFromFolder();
    if (!next) return;
    if (expectedId && next.manifest.id !== expectedId) throw new Error("Select a folder with the same plugin ID to update.");
    setPreview(next);
  });
  const confirm = () => perform(async () => {
    if (preview) {
      try {
        await plugins.confirmInstall(preview.token);
        setNotice(preview.previousVersion ? "Plugin updated" : "Plugin installed");
      } finally { setPreview(undefined); }
    } else if (remove) {
      try { await plugins.uninstall(remove.id, removeData); }
      finally { setRemove(undefined); }
    }
  });

  return <div className="settings-form">
    <section className="settings-group">
      <button type="button" className="button primary" disabled={busy || !!error || isLoading} onClick={() => void choose()}><FolderPlus size={15} /> Import Plugin</button>
      {notice && <div role="status" className="settings-hint">{notice}</div>}
      {(failure || error) && <div className="field-error selectable" role="alert">{failure || pluginError(error)}</div>}
      {isLoading && <span role="status">Loading plugins…</span>}
      {data && !data.some(item => item.manifest.id === FILE_PREVIEW_PLUGIN_ID) && <button type="button" className="button" disabled={busy || !!error}
        onClick={() => void perform(async () => {
          await plugins.restoreBundled(FILE_PREVIEW_PLUGIN_ID);
          setNotice("File Preview restored");
        })}>Restore File Preview</button>}
      {data?.length === 0 && <div className="settings-hint">No plugins installed. Choose a local plugin folder containing manifest.json.</div>}
      <details className="plugin-guide"><summary>Development guide</summary><pre className="plugin-text selectable">{guide}</pre></details>
    </section>
    {data?.map(({ manifest, enabled, error: problem }) => <section key={manifest.id} className="settings-group plugin-card">
      <h3><Puzzle size={16} /> {manifest.name} <span className="settings-hint">{problem ? "Unavailable" : enabled ? "Enabled" : "Disabled"}</span></h3>
      <Details manifest={manifest} />
      {problem && <div className="field-error">{problem}</div>}
      <div className="plugin-controls">
        <button type="button" className="button" disabled={busy || !!problem} onClick={() => void perform(() => plugins.setEnabled(manifest.id, !enabled))}>{enabled ? "Disable" : "Enable"}</button>
        {manifest.apiVersion !== "native" && <button type="button" className="button" disabled={busy} onClick={() => void choose(manifest.id)}>Update…</button>}
        {manifest.apiVersion === 2 && <button type="button" className="button" disabled={busy} onClick={() => setConfigure(manifest)}>Configure…</button>}
        <button type="button" className="button" disabled={busy} onClick={() => { setRemoveData(false); setRemove(manifest); }}>Remove…</button>
      </div>
    </section>)}
    {preview && <Modal open busy={busy} title={preview.previousVersion ? "Update plugin?" : "Install plugin?"}
      description={preview.previousVersion ? `Replace v${preview.previousVersion} with v${preview.manifest.version}. The enabled state is preserved.` : "The plugin will be enabled. Code runs only when you choose an action."}
      submitLabel={preview.previousVersion ? "Update" : "Install"} onClose={() => setPreview(undefined)} onSubmit={e => { e.preventDefault(); void confirm(); }}>
      <div className="plugin-details"><strong>{preview.manifest.name}</strong><Details manifest={preview.manifest} /></div>
    </Modal>}
    {configure && <PluginConfiguration manifest={configure} close={() => setConfigure(undefined)} />}
    {remove && <Modal open busy={busy} title="Remove plugin?" submitLabel="Remove" onClose={() => setRemove(undefined)} onSubmit={e => { e.preventDefault(); void confirm(); }}>
      <div className="plugin-details">{remove.apiVersion === "native"
        ? "Remove File Preview and close its workspace tabs? You can restore it from Plugins settings."
        : `Remove the installed copy of ${remove.name} (${remove.id})? Your original folder will be kept.`}</div>
      {remove.apiVersion === 2 && <>
        <p className="settings-hint">Saved secrets and additional network origins are removed.</p>
        <label><input type="checkbox" checked={removeData} disabled={busy} onChange={event => setRemoveData(event.target.checked)} /> Also remove plugin settings and saved data</label>
      </>}
    </Modal>}
  </div>;
}
