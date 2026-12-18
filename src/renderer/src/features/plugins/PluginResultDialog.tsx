import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { Workspace, WorkspaceFileEntry } from "@/shared/domain";
import type { RunActionInput } from "@/shared/plugins/contract";
import { MAX_PLUGIN_INPUT_BYTES, textBytes } from "@/shared/plugins/manifest";
import { assemblePluginSelection, filterPluginItems, selectionLimit } from "@/shared/plugins/selection";
import type { ActionResult, ListResult, PluginResult } from "../../../../../plugins/sdk";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Field, Modal } from "../workspace/components/Modal";
import { WorkspaceFilePicker } from "../workspace/components/WorkspaceFilePicker";
import type { PluginAction } from "./PluginActions";
import { pluginError, usePlugins } from "./use-plugins";

type Input = RunActionInput["input"];

export function usePluginAction(workspace: Workspace, restoreFocus: (event: Event) => void) {
  const [action, setAction] = useState<PluginAction>();
  const settingsOpen = useWorkbenchStore(state => state.settingsOpen);
  const { data } = usePlugins();
  const close = useCallback(() => setAction(undefined), []);
  const installed = data?.find(plugin => plugin.manifest.id === action?.pluginId);
  const available = !settingsOpen && workspace.status === "ready" && !workspace.deletion &&
    installed?.enabled && installed.revision === action?.revision;
  useEffect(() => {
    if (!available) close();
  }, [available, close]);

  return {
    run: setAction,
    dialog: action && available && <PluginActionDialog key={`${workspace.id}:${action.revision}:${action.actionId}`}
      workspace={workspace} action={action} onClose={close} restoreFocus={restoreFocus} />
  };
}

function PluginActionDialog({ workspace, action, onClose, restoreFocus }: {
  workspace: Workspace; action: PluginAction; onClose(): void; restoreFocus(event: Event): void;
}) {
  const canPick = action.permissions.includes("input.markdown");
  const canPaste = action.permissions.includes("input.paste");
  const needsInput = canPick || canPaste;
  const [source, setSource] = useState<"markdown" | "paste">(canPick ? "markdown" : "paste");
  const [file, setFile] = useState<WorkspaceFileEntry>();
  const [paste, setPaste] = useState<string>();
  const [running, setRunning] = useState(!needsInput);
  const [result, setResult] = useState<ActionResult>();
  const [error, setError] = useState("");
  const request = useRef<string>(undefined);
  const showingList = useRef(false);
  const target = useRef<HTMLPreElement>(null);
  const bytes = source === "markdown" ? file?.bytes : paste === undefined ? undefined : textBytes(paste);
  const oversize = bytes !== undefined && bytes > MAX_PLUGIN_INPUT_BYTES;
  const hasInput = source === "markdown" ? !!file : paste !== undefined;

  const cancel = useCallback(() => {
    const id = request.current;
    request.current = undefined;
    if (id) void window.desktop.plugins.cancelAction(id).catch(() => {});
  }, []);

  const execute = useCallback(async (input?: Input) => {
    if (request.current) return;
    const requestId = crypto.randomUUID();
    request.current = requestId;
    setRunning(true);
    setError("");
    try {
      const value = await window.desktop.plugins.runAction({ requestId, pluginId: action.pluginId,
        actionId: action.actionId, revision: action.revision, workspaceId: workspace.id, input });
      if (request.current !== requestId) return;
      showingList.current = value.type === "list";
      setResult(value);
      setFile(undefined);
      setPaste(undefined);
    } catch (cause) {
      if (request.current === requestId) setError(pluginError(cause));
    } finally {
      if (request.current === requestId) {
        request.current = undefined;
        setRunning(false);
      }
    }
  }, [action, workspace.id]);

  useEffect(() => {
    // Deferring the automatic action lets a mount that is immediately torn down skip IPC altogether.
    const timer = needsInput ? undefined : setTimeout(() => void execute(), 0);
    return () => { clearTimeout(timer); cancel(); };
  }, [cancel, execute, needsInput]);

  useEffect(() => {
    if (result?.type === "text") target.current?.focus();
  }, [result]);

  const close = () => { cancel(); onClose(); };
  if (result?.type === "list") return <PluginListDialog result={result} name={action.name} onClose={close} restoreFocus={restoreFocus} />;

  return <Modal open title={result?.title ?? action.title} description={`Plugin · ${action.name}`} onClose={close}
    onCloseAutoFocus={event => { if (showingList.current) event.preventDefault(); else restoreFocus(event); }}
    onSubmit={event => {
      event.preventDefault();
      if (!running && !result && needsInput && hasInput && !oversize) {
        void execute(source === "markdown" ? { type: "markdown", path: file!.path } : { type: "paste", text: paste! });
      }
    }}
    footer={<>
      <button type="button" className="button" onClick={close}>{running || (!result && needsInput) ? "Cancel" : "Close"}</button>
      {result && <CopyButton content={result.content} />}
      {!result && needsInput && <button className="button primary" disabled={running || !hasInput || oversize}>Run</button>}
    </>}>
    {error && <div role="alert" className="field-error selectable">{error}</div>}
    {running ? <div role="status">Running plugin…</div> : result ? <PluginText result={result} target={target} /> : needsInput && <>
      {action.permissions.includes("workspace.read") && <p className="settings-hint">
        This action also receives workspace, project, device and thread details, plus terminal and todo counts.
      </p>}
      {canPick && canPaste && <Field label="Input source">
        <select value={source} onChange={event => {
          setSource(event.target.value === "markdown" ? "markdown" : "paste");
          setFile(undefined);
          setPaste(undefined);
          setError("");
        }}>
          <option value="markdown">Workspace Markdown</option>
          <option value="paste">Paste text</option>
        </select>
      </Field>}
      {source === "markdown" ? <>
        <WorkspaceFilePicker workspace={workspace} initialFilter="markdown" selectedFile={file} onFile={entry => { setFile(entry); setError(""); }} />
        {file && <p className="settings-hint selectable">Selected file · {file.path}</p>}
      </> : <Field label="Text to give this plugin">
        <textarea rows={8} value={paste ?? ""} spellCheck={false}
          onChange={event => { setPaste(event.target.value || undefined); setError(""); }} />
      </Field>}
      <p className={oversize ? "field-error" : "settings-hint"} role={oversize ? "alert" : undefined}>
        {bytes === undefined ? "Up to 1 MiB" : `${bytes.toLocaleString()} bytes · 1 MiB maximum`}
      </p>
    </>}
  </Modal>;
}

function PluginText({ result, target }: { result: PluginResult; target: React.Ref<HTMLPreElement> }) {
  return <pre className="plugin-text selectable" tabIndex={0} ref={target}>{result.content}</pre>;
}

function CopyButton({ content }: { content: string }) {
  return <button type="button" className="button primary" onClick={() => void window.desktop.writeClipboard(content)
    .then(() => toast.success("Copied")).catch(error => toast.error(pluginError(error)))}>Copy</button>;
}

function PluginListDialog({ result, name, onClose, restoreFocus }: {
  result: ListResult; name: string; onClose(): void; restoreFocus(event: Event): void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [preview, setPreview] = useState<string>();
  const [error, setError] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const output = useRef<HTMLPreElement>(null);
  const visible = filterPluginItems(result, query);
  const limit = selectionLimit(result);
  const allVisibleSelected = visible.length > 0 && visible.every(item => selected.has(item.id));
  useEffect(() => { if (preview === undefined) search.current?.focus(); else output.current?.focus(); }, [preview]);

  const update = (ids: string[], checked: boolean) => {
    const next = new Set(selected);
    for (const id of ids) {
      if (checked) next.add(id);
      else next.delete(id);
    }
    if (next.size > limit) {
      setError(`Choose up to ${limit} items. Clear some selections or narrow the search.`);
      return;
    }
    setSelected(next);
    setError("");
  };

  return <Modal open title={result.title} description={`Plugin · ${name}`} onClose={onClose} onCloseAutoFocus={restoreFocus}
    onSubmit={event => event.preventDefault()}
    footer={preview === undefined ? <>
      <button type="button" className="button" disabled={!selected.size} onClick={() => { setSelected(new Set()); setError(""); }}>Clear selection</button>
      <button type="button" className="button primary" disabled={!selected.size} onClick={() => {
        try { setPreview(assemblePluginSelection(result, selected)); setError(""); }
        catch (cause) { setError(pluginError(cause)); }
      }}>Preview result</button>
    </> : <>
      <button type="button" className="button" onClick={() => setPreview(undefined)}>Back to selection</button>
      <CopyButton content={preview} />
    </>}>
    {preview === undefined ? <>
      <Field label="Search items"><input ref={search} type="search" value={query} onChange={event => { setQuery(event.target.value); setError(""); }} /></Field>
      <div className="plugin-selection-toolbar">
        <label><input type="checkbox" checked={allVisibleSelected} disabled={!visible.length}
          onChange={event => update(visible.map(item => item.id), event.target.checked)} /> Select visible items</label>
        <span className="settings-hint" role="status">{selected.size} / {limit} selected</span>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
      <ul className="plugin-selection-list">
        {visible.map(item => <li key={item.id}><label>
          <input type="checkbox" checked={selected.has(item.id)} onChange={event => update([item.id], event.target.checked)} />
          <span><span>{item.label}</span>{item.description && <small className="settings-hint">{item.description}</small>}</span>
        </label></li>)}
      </ul>
      {!visible.length && <p className="settings-hint">{result.items.length ? "No matching items" : "No items returned"}</p>}
    </> : <pre className="plugin-text selectable" tabIndex={0} ref={output}>{preview}</pre>}
  </Modal>;
}
