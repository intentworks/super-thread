import { useEffect, useState } from "react";
import type { AppSnapshot, Session, Workspace } from "@/shared/domain";
import { contextText } from "@/shared/contract";
import { availableForContext } from "@/shared/terminal-activity";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { pluginPasteModes } from "../../plugins/PluginPrompts";
import { activityEntries } from "../activity-entries";
import { desktopError } from "../desktop-error";
import { SelectionActions } from "./SelectionActions";
import { Field, Modal } from "./Modal";

interface Props {
  snapshot: AppSnapshot;
  source: Session;
  workspace: Workspace;
  text: string;
  onClose(): void;
}

export function ContextDialog({ snapshot, source, workspace, text, onClose }: Props) {
  const original = text.replace(/\r\n?/g, "\n");
  const [draft, setDraft] = useState(original);
  const [filter, setFilter] = useState("");
  const [version, setVersion] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [pasting, setBusy] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const busy = pasting || organizing;
  const entries = activityEntries(snapshot).filter(row => row.live && row.terminal.id !== source.id);
  const rank = (row: typeof entries[number]) =>
    (workspace.workThreadId && row.workspace.workThreadId === workspace.workThreadId ? 2 : 0) +
    Number(availableForContext(snapshot, row.live!));
  entries.sort((a,b) => rank(b) - rank(a));
  const matches = entries.filter(row => (row.title + " " + row.context).toLowerCase().includes(filter.trim().toLowerCase()));
  const selected = entries.find(row => row.live?.idleVersion === version);
  const target = selected?.live;
  const available = target && availableForContext(snapshot, target);
  const valid = contextText.safeParse(draft).success;
  const from = [source.name, workspace.name, snapshot.devices.find(d => d.id === workspace.deviceId)?.name,
    snapshot.projects.find(p => p.id === workspace.projectId)?.name].join(" · ");

  useEffect(() => {
    if (!version || !available || !target) return;
    let disposed = false;
    let prepared: string | undefined;
    const cancel = () => {
      if (prepared) void window.desktop.contextTransfer({action:"cancel", token:prepared});
    };
    const { terminalId, runId, codexSessionId } = target;
    void window.desktop.contextTransfer({ action:"prepare", target:{ terminalId, runId, codexSessionId, version } })
      .then(result => {
        prepared = result;
        if (disposed) cancel();
        else if (result) setToken(result);
      }).catch(e => { if (!disposed) { setVersion(""); setError(desktopError(e)); } });
    return () => { disposed = true; cancel(); };
  }, [version, available, target?.terminalId, target?.runId, target?.codexSessionId]);

  async function paste() {
    if (!selected || !available || !valid || !token || busy) return;
    if (!pluginPasteModes.get(selected.terminal.id)?.()) {
      setError("This terminal is not ready for bracketed paste. Choose another idle Codex session.");
      return;
    }
    setBusy(true);
    try {
      await window.desktop.contextTransfer({ action:"paste", token, text:draft, bracketedPaste:true });
      onClose();
      const store = useWorkbenchStore.getState();
      store.setActiveSession(selected.workspace.id, selected.terminal.id);
      store.openWorkspace(selected.workspace);
    } catch (cause) {
      setToken(""); setVersion(""); setError(desktopError(cause)); setBusy(false);
    }
  }

  return <Modal open title="Send context to…" description={"From " + from} busy={pasting}
    onClose={onClose} footer={<>
      <button type="button" className="button" onClick={onClose} disabled={pasting}>Cancel</button>
      <button type="button" className="button primary" disabled={busy || !available || !token || !valid}
        onClick={() => void paste()}>Paste into terminal</button>
    </>} onSubmit={event => event.preventDefault()}>
    <label className="field"><input type="search" placeholder="Find a Codex session…" aria-label="Find a Codex session" value={filter}
      disabled={busy} onChange={e => setFilter(e.target.value)} /></label>
    <div className="context-targets" role="group" aria-label="Destination">
      {!matches.length && <small>{entries.length ? "No matching sessions." : "Open another recorded Codex session in a terminal to send context."}</small>}
      {matches.map(row => {
        const live = row.live!;
        const ready = availableForContext(snapshot, live);
        return <button type="button" key={row.key} className="context-target" disabled={busy || !ready}
          aria-pressed={version === live.idleVersion}
          onClick={() => {
            if (!live.idleVersion || version === live.idleVersion) return;
            setError("");
            setToken("");
            setVersion(live.idleVersion);
          }}>
          <span>{row.title}</span>
          <small>{ready ? "Ready to paste" : "Unavailable"} · {row.context}</small>
        </button>;
      })}
    </div>
    {version && (!available || !selected) && <p role="alert">Destination changed. Select an idle session again.</p>}
    {selected && <small className="context-destination">To {selected.title} · {selected.context}</small>}
    <Field label="Context" error={!valid ? draft.length > 16384 ? "Shorten to 16,384 characters." : "Enter plain text without tabs or control characters." : undefined}
      hint="Paste only. Review the text and submit it in the destination terminal.">
      <textarea className="markdown-input context-draft" value={draft} disabled={busy} rows={6} onChange={e => setDraft(e.target.value)} />
    </Field>
    <SelectionActions draft={draft} original={original} from={from} to={selected?.title}
      disabled={busy || !available || !valid} organizing={organizing} setOrganizing={setOrganizing}
      setDraft={setDraft} setError={setError} />
    {error && <p role="alert">{error}</p>}
  </Modal>;
}
