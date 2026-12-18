import { WorkThreadPlanFields } from "./WorkThreadPlanFields";
import type { WorkThreadPlan } from "@/shared/work-thread-plan";
import { useId, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { MAX_WORK_THREAD_PENDING_NOTE_LENGTH } from "@/shared/contract";
import { threadCheckouts, type ThreadEnvironment } from "@/shared/thread-environment";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Modal } from "./Modal";
import { EnvironmentFields, environmentError } from "./ThreadEnvironment";

export function PendingWorkThreadDialog({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const { pendingThreadId, editingPlan, closeDialog } = useWorkbenchStore();
  const thread = snapshot.workThreads.find((item) => item.id === pendingThreadId);
  return thread ? <PendingForm key={thread.id} thread={thread} snapshot={snapshot} editing={editingPlan} close={closeDialog} /> : null;
}

function PendingForm({ thread, snapshot, editing, close }: { thread: WorkThread; snapshot: AppSnapshot; editing: boolean; close(): void }): React.ReactNode {
  const id = thread.id;
  const planned = thread.status === "planned";
  const editingPlanned = editing && planned;
  const [plan, setPlan] = useState<WorkThreadPlan | null>(thread.plan ?? null);
  const [note, setNote] = useState(editing ? thread.lastPending?.note ?? "" : "");
  const [environment, setEnvironment] = useState<ThreadEnvironment>(() => ({
    checkoutIds: threadCheckouts(snapshot, thread),
    workspaces: thread.environment?.workspaces ?? []
  }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const trigger = useRef(document.activeElement);
  const fieldId = useId();
  const client = useQueryClient();
  return <Modal open title={editingPlanned ? "Edit plan" : editing ? "Edit start plan" : "Pending work thread"}
    description={editing ? thread.name : "Pause elapsed time and move to Pending. Workspaces and terminals are kept; running programs continue."}
    busy={busy} submitLabel={editing ? "Save changes" : "Pending"} onClose={close} onCloseAutoFocus={(event) => {
      if (trigger.current?.isConnected) return;
      // Pending can remove its invoking row from the Active list or Pinned section.
      event.preventDefault();
      const target = [...document.querySelectorAll<HTMLButtonElement>('.thread-state-actions button, button[aria-controls="sidebar-pending"], .thread-status-filter button')].find((button) => button.offsetParent !== null);
      target?.focus();
    }} onSubmit={async (event) => {
      event.preventDefault();
      if (submitting.current) return;
      const issue = editingPlanned ? environmentError(snapshot, environment, id) : undefined;
      if (issue) { setError(issue); return; }
      submitting.current = true;
      setBusy(true); setError("");
      try {
        if (editingPlanned) await window.desktop.configureThread({ id, action: "save", environment, general: { name: thread.name, plan } });
        else if (editing) await window.desktop.setWorkThreadPlan({ id, plan, note });
        else await window.desktop.pendingWorkThread({ id, note, plan: plan ?? undefined });
        await client.invalidateQueries({ queryKey: ["snapshot"] });
        close();
        toast.success(editing ? "Start plan saved" : "Moved to Pending. Elapsed time is paused.", editing || plan ? undefined : {
          action: { label: "Continue", onClick: () => { void window.desktop.continueWorkThread(id).catch((cause) => toast.error(String(cause))); } }
        });
      } catch (cause) {
        setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': /, "") : String(cause));
      } finally { submitting.current = false; setBusy(false); }
    }}>
    <WorkThreadPlanFields threads={snapshot.workThreads} id={id} value={plan} onChange={setPlan} disabled={busy} />
    {editingPlanned && <EnvironmentFields snapshot={snapshot} value={environment} onChange={(value) => { setEnvironment(value); setError(""); }}
      busy={busy} previousId={plan?.predecessorId} threadId={id} collapseProjects />}
    {!planned && <div className="field">
      <label htmlFor={fieldId}>What are you waiting for? (optional)</label>
      <small id={`${fieldId}-hint`}>For example: waiting for the API release, then continue integration.</small>
      <textarea id={fieldId} name="pendingNote" className="pending-note" aria-describedby={`${fieldId}-hint${error ? ` ${fieldId}-error` : ""}`} maxLength={MAX_WORK_THREAD_PENDING_NOTE_LENGTH} rows={4} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} autoFocus />
    </div>}
    {error && <p id={`${fieldId}-error`} className="creation-error" role="alert">{error}</p>}
  </Modal>;
}
