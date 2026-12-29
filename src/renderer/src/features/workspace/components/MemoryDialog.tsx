import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import type { WorkThread, Workspace } from "@/shared/domain";
import { contextText, memoryKinds, type MemoryKind } from "@/shared/contract";
import { threadDocumentAutosave } from "../document-autosave";
import { desktopError } from "../desktop-error";
import { Field, Modal } from "./Modal";
import { SelectionActions } from "./SelectionActions";

export function MemoryDialog({thread, workspace, text, onClose}: {
  thread: WorkThread; workspace: Workspace; text: string; onClose(): void;
}) {
  const document = threadDocumentAutosave(thread);
  const state = useSyncExternalStore(document.subscribe, document.getSnapshot);
  const [baseRevision, setBaseRevision] = useState(document.revision);
  const [kind, setKind] = useState<MemoryKind>("Finding");
  const original = text.replace(/\r\n?/g, "\n");
  const [draft, setDraft] = useState(original);
  const [saving, setSaving] = useState(false);
  const [organizing, setOrganizing] = useState(false);
  const [error, setError] = useState("");
  const valid = contextText.safeParse(draft).success;
  const changed = document.revision !== baseRevision;
  const busy = saving || organizing;
  const canSave = !busy && valid && state.status === "saved" && !changed && thread.status !== "finished";

  async function append() {
    if (!canSave) return;
    setSaving(true);
    try {
      const result = await window.desktop.rememberSelection({id:thread.id, workspaceId:workspace.id, baseRevision, kind, text:draft});
      document.reconcile(result);
      if (result.status === "conflict") return;
      toast.success("Saved to " + thread.name);
      onClose();
    } catch (cause) {
      setError(desktopError(cause));
    } finally { setSaving(false); }
  }

  return <Modal open title="Remember this" description={"Append to " + thread.name + " · From " + workspace.name}
    busy={saving} onClose={onClose} submitDisabled={!canSave} submitLabel="Append to Document"
    onSubmit={event => { event.preventDefault(); void append(); }}>
    {changed && <div role="alert">
      <p>Document changed. Review its latest version before appending.</p>
      <pre className="memory-latest">{state.content || "Empty document"}</pre>
      <button type="button" className="button" disabled={busy || state.status !== "saved"}
        onClick={() => setBaseRevision(document.revision)}>Use latest version</button>
    </div>}
    {state.status !== "saved" && <p role="status">{state.status === "pending" || state.status === "saving" ?
      "Saving your document…" : "Resolve the unsaved document before appending."}</p>}
    <Field label="Note type">
      <select value={kind} disabled={busy} onChange={event => setKind(event.target.value as MemoryKind)}>
        {memoryKinds.map(label => <option key={label}>{label}</option>)}
      </select>
    </Field>
    <Field label="Note" hint="The workspace name and time will be included."
      error={!valid ? "Enter up to 16,384 characters without tabs or control characters." : undefined}>
      <textarea rows={6} className="markdown-input context-draft" value={draft} disabled={busy} onChange={event => setDraft(event.target.value)} />
    </Field>
    <SelectionActions draft={draft} original={original} from={workspace.name} to={thread.name} kind={kind}
      disabled={busy || !valid} organizing={organizing} setOrganizing={setOrganizing} setDraft={setDraft} setError={setError} />
    {error && <p role="alert">{error}</p>}
  </Modal>;
}
