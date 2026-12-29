import { threadDocumentAutosave } from "../document-autosave";
import { LoaderCircle } from "lucide-react";
import { waitingThreads } from "@/shared/work-thread-plan";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import type { AppSnapshot } from "@/shared/domain";
import { MAX_WORK_THREAD_FINISH_NOTE_LENGTH, type WorkThreadFinishProgress, type WorkThreadFinishOutcome } from "@/shared/work-thread-finish";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Modal } from "./Modal";
import { WorkspaceChangeDetails } from "./WorkspaceChangeDetails";

const steps = {
  inspect: "Checking workspace",
  validate: "Verifying cleanup risks",
  recheck: "Rechecking before cleanup",
  summary: "Saving change summary",
  terminals: "Stopping terminals",
  worktree: "Cleaning up Git worktree",
  metadata: "Removing workspace from thread",
  finish: "Saving thread outcome"
};

function FinishProgress({ progress, checking }: { progress: WorkThreadFinishProgress | null; checking: boolean }): ReactNode {
  return <div className="finish-progress" role="status" aria-atomic="true">
    <LoaderCircle className="spinning" size={14} aria-hidden="true" />
    <span>{progress ? steps[progress.step] : checking ? "Checking workspaces" : "Preparing to finish"}…</span>
    {progress && progress.step !== "finish" && <>
      <span>{progress.position} of {progress.total}</span>
      <span title={progress.name}>{progress.name}</span>
    </>}
  </div>;
}

const message = (error: unknown): string => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': /, "") : String(error);

export function FinishWorkThreadDialog({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const { finishThreadId, closeDialog } = useWorkbenchStore();
  const thread = snapshot.workThreads.find((item) => item.id === finishThreadId);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [approved, setApproved] = useState<string[]>([]);
  const [outcome, setOutcome] = useState<WorkThreadFinishOutcome>("completed");
  const successors = finishThreadId ? waitingThreads(snapshot.workThreads, finishThreadId) : [];
  const [selected, setSelected] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const fieldId = useId();
  const [progress, setProgress] = useState<WorkThreadFinishProgress | null>(null);
  const inspection = useQuery({
    queryKey: ["finish-work-thread", finishThreadId],
    queryFn: () => {
      setProgress(null);
      return window.desktop.inspectWorkThreadFinish(finishThreadId!, setProgress);
    },
    enabled: Boolean(thread), retry: false, refetchOnWindowFocus: false, refetchOnMount: "always"
  });
  const workspaces = inspection.data?.workspaces ?? [];
  const valid = Boolean(thread && (thread.status === "active" || thread.status === "pending") && inspection.data && !inspection.isFetching && !inspection.error && workspaces.every((item) => !item.error && (item.risks.length === 0 || approved.includes(item.workspaceId))));
  const refresh = async (): Promise<void> => {
    setApproved([]);
    await inspection.refetch();
  };
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (busy || !valid || !finishThreadId) return;
    setBusy(true); setError(""); setProgress(null);
    try {
      if (thread) {
        const document = threadDocumentAutosave(thread);
        await document.flush();
        if (document.getSnapshot().status !== "saved") throw new Error("Save or resolve the document draft before finishing.");
      }
      await window.desktop.finishWorkThread({ id: finishThreadId, workspaceIds: workspaces.map((item) => item.workspaceId), forceWorkspaceIds: approved, startThreadIds: outcome === "completed" ? selected : [], outcome, note }, setProgress);
      for (const workspace of workspaces) useWorkbenchStore.getState().setActiveSession(workspace.workspaceId, null);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      const state = useWorkbenchStore.getState();
      if (state.scope.type === "work-thread" && state.scope.id === finishThreadId) state.setActiveWorkspace(null);
      const started = outcome === "completed" ? successors.filter((next) => next.plan?.mode === "automatic" || selected.includes(next.id)) : [];
      toast.success(`${thread?.name ?? "Work thread"} ${outcome === "completed" ? "completed" : "cancelled"} and finished`, { description: started.length ? `Started ${started.map((item) => item.name).join(", ")}` : undefined });
      closeDialog();
    } catch (error) {
      setError(message(error));
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      await refresh();
    } finally { setBusy(false); }
  };
  return <Modal open title="Finish work thread" description={inspection.data && !workspaces.length ? `Finish “${thread?.name}”. Its document and TODOs are kept.` : `Delete all workspaces in “${thread?.name ?? "this work thread"}”, then finish it. Its document and TODOs are kept.`} busy={busy} onClose={closeDialog} onSubmit={submit} footer={<>
    {(busy || inspection.isFetching) && <FinishProgress progress={progress} checking={inspection.isFetching} />}
    <button type="button" className="button" disabled={busy} onClick={closeDialog}>Go back</button>
    <button type="button" className="button" disabled={busy || inspection.isFetching || !thread} onClick={() => void refresh()}>Refresh checks</button>
    <button type="submit" className="button primary" disabled={busy || !valid}>{busy ? "Finishing…" : "Finish Work Thread"}</button>
  </>}>
    <fieldset className="finish-outcome" disabled={busy} aria-describedby={`${fieldId}-help`}>
      <legend>Completion outcome</legend>
      <div className="finish-outcome-options">
        <label><input type="radio" name="outcome" value="completed" checked={outcome === "completed"} onChange={() => setOutcome("completed")} />Completed</label>
        <label><input type="radio" name="outcome" value="cancelled" checked={outcome === "cancelled"} onChange={() => setOutcome("cancelled")} />Cancelled</label>
      </div>
      <p id={`${fieldId}-help`} className="creation-note">Both outcomes clean up all workspaces and finish the thread. Go back closes this dialog without finishing.</p>
    </fieldset>
    {successors.length > 0 && <fieldset className="finish-outcome" disabled={busy}>
      <legend>Next work threads</legend>
      {outcome === "cancelled" ? <p className="creation-note">All successors will keep waiting. Edit their plans to start them independently.</p> : <>
        <p className="creation-note">Checked threads become Active after successful cleanup. Configured workspaces and terminals will start.</p>
        {successors.map((next) => {
          const automatic = next.plan?.mode === "automatic";
          return <label className="thread-start-option" key={next.id}>
            <input type="checkbox" disabled={automatic} checked={automatic || selected.includes(next.id)}
              onChange={(event) => setSelected(event.target.checked ? [...selected, next.id] : selected.filter((id) => id !== next.id))} />
            <span>{next.name}{next.environment?.workspaces.length ? ` · ${next.environment.workspaces.length} workspace(s)` : ""} · {automatic ? "Automatic" : next.status === "pending" ? "Continue" : "Start"}</span>
          </label>;
        })}
      </>}
    </fieldset>}
    <div className="field">
      <label htmlFor={`${fieldId}-note`}>Note (optional)</label>
      <textarea className="finish-note" id={`${fieldId}-note`} name="note" rows={3} maxLength={MAX_WORK_THREAD_FINISH_NOTE_LENGTH} value={note} disabled={busy} onChange={(event) => setNote(event.target.value)} />
    </div>
    {workspaces.length > 0 && <div className="callout"><span>All workspace terminals will stop and their tabs will be removed. Review the Git cleanup listed for each workspace. Project directories are kept. Deleted worktrees cannot be restored by restoring the work thread.</span></div>}
    {!thread && <p className="field-error" role="alert">This work thread no longer exists.</p>}
    {inspection.error && <p className="field-error" role="alert">{message(inspection.error)}</p>}
    {workspaces.map((item) => <section className="creation-workspace" key={item.workspaceId}>
      <div className="creation-workspace-heading"><strong>{item.name}</strong><span>{item.keepsDirectory ? "Keep directory" : item.recovery === "missing" || item.recovery === "missing-with-changed-registration" ? "Worktree directory missing" : "Delete worktree"}</span></div>
      <p>{item.projectName} · {item.deviceName}</p>
      <p className="selectable">{item.path || "No working directory"}</p>
      {item.recovery === "missing-with-changed-registration" ? <p>Git keeps the changed registration and branches.</p> : !item.keepsDirectory && <p>Delete branch: {item.branch}</p>}
      {item.runningSessionCount > 0 && <p>{item.runningSessionCount} running terminal session(s) will stop.</p>}
      <WorkspaceChangeDetails inspection={item} collapseSubmodules />
      {!busy && inspection.isSuccess && !inspection.isFetching && !item.error && item.risks.length === 0 &&
        <p className="finish-workspace-safe">Safe to delete this workspace.</p>}
      {item.error && <p className="field-error" role="alert">Checks failed: {item.error}</p>}
      {item.risks.length > 0 && <>
        <ul className="finish-workspace-risks">{item.risks.map((risk) => <li key={risk}>{risk}</li>)}</ul>
        <label className="finish-force-confirmation"><input type="checkbox" checked={approved.includes(item.workspaceId)} disabled={busy || inspection.isFetching || Boolean(item.error)} onChange={(event) => setApproved((items) => event.target.checked ? [...items, item.workspaceId] : items.filter((id) => id !== item.workspaceId))} /><span>{item.recovery === "missing" ? "Remove the remaining Git registration and branch, including any unmerged commits listed above." : "Force delete this worktree and branch, discarding these changes and commits."}</span></label>
      </>}
    </section>)}
    {error && <p className="creation-error" role="alert">{error}</p>}
  </Modal>;
}
