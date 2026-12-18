import { ChevronDown, Puzzle } from "lucide-react";
import { useState } from "react";
import { usePlugins } from "./use-plugins";
import { actionPermissions, type PluginPermission } from "@/shared/plugins/manifest";

export interface PluginAction {
  pluginId: string; actionId: string; name: string; title: string;
  revision: string; permissions: readonly PluginPermission[];
}

export function PluginActions({ disabled, onRun }: { disabled: boolean; onRun(action: PluginAction): void }) {
  const { data } = usePlugins();
  const [open, setOpen] = useState(false);
  const enabled = data?.filter(plugin => plugin.enabled && plugin.manifest.apiVersion === 1);
  if (!enabled?.length) return null;
  return <>
    <button aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
      <Puzzle size={14} /> Plugins <ChevronDown size={14} className={open ? "rotated" : ""} />
    </button>
    {open && <div className="plugin-list" role="group" aria-label="Plugin actions">
      {enabled.map(({ manifest, revision }) => <div key={manifest.id}>
        <div className="settings-hint" title={manifest.id}>{manifest.name}</div>
        {manifest.apiVersion === 1 && manifest.contributes.workspaceActions.map(action =>
          <button disabled={disabled} title={action.title} key={action.id} onClick={() => onRun({
            pluginId: manifest.id, actionId: action.id, name: manifest.name, title: action.title, revision,
            permissions: actionPermissions(action)
          })}>
            <span>{action.title}</span>
          </button>)}
      </div>)}
    </div>}
  </>;
}
