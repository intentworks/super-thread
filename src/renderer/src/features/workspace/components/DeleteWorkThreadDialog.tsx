import { useState } from "react";
import { toast } from "sonner";
import type { WorkThread } from "@/shared/domain";
import { desktopError } from "../desktop-error";
import { Modal } from "./Modal";

export function DeleteWorkThreadDialog({ thread, onClose, onDeleted }: {
  thread: WorkThread;
  onClose(): void;
  onDeleted?(): void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Modal open title="Delete work thread?" description={thread.name} busy={busy} onClose={onClose}
    onSubmit={async event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      setError("");
      try {
        await window.desktop.deleteWorkThread(thread.id);
        toast.success(`${thread.name} deleted`);
        onClose();
        onDeleted?.();
      } catch (cause) { setError(desktopError(cause)); }
      finally { setBusy(false); }
    }}
    footer={<>
      <button type="button" className="button" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="button danger-button" disabled={busy}>{busy ? "Deleting…" : "Delete work thread"}</button>
    </>}>
    <p>This permanently deletes the thread, its document, and its todos.</p>
    {thread.status === "planned" && <p>Any threads waiting for this plan will be able to start independently.</p>}
    {error && <p role="alert" className="field-error selectable">{error}</p>}
  </Modal>;
}
