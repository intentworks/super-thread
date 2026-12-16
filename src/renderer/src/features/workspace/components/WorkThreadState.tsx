import { predecessorCompleted } from "@/shared/work-thread-plan";
import { planDescription } from "./WorkThreadPlanFields";
import { CalendarClock, Pause, Play, RotateCcw } from "lucide-react";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { WorkThread } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { WorkThreadAge, WorkThreadPendingTime } from "./WorkThreadAge";

export function WorkThreadContinueButton({ thread, threads, onSuccess }: { thread: WorkThread; threads: WorkThread[]; onSuccess?(): void }): React.ReactNode {
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const client = useQueryClient();
  if (thread.status === "active") return null;
  const pending = thread.status === "pending";
  const planned = thread.status === "planned";
  const blocked = thread.plan && !predecessorCompleted(threads.find((item) => item.id === thread.plan?.predecessorId));
  const Icon = planned || pending ? Play : RotateCcw;
  return <button type="button" className="button" disabled={busy || blocked} title={blocked ? planDescription(thread, threads) : undefined} onClick={async () => {
    if (submitting.current) return;
    submitting.current = true; setBusy(true);
    try {
      if (planned) await window.desktop.startWorkThread(thread.id);
      else if (pending) await window.desktop.continueWorkThread(thread.id);
      else await window.desktop.reopenWorkThread(thread.id);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      onSuccess?.();
      toast.success(planned ? "Work thread started." : pending ? "Continued. Elapsed time is running." : "Reopened. Create a workspace to continue working.");
    } catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
    finally { submitting.current = false; setBusy(false); }
  }}><Icon size={14} aria-hidden="true" />{planned ? "Start" : pending ? "Continue" : "Reopen"}</button>;
}

export function WorkThreadStateBanner({ thread, threads }: { thread: WorkThread; threads: WorkThread[] }): React.ReactNode {
  const planned = thread.status === "planned";
  if (!planned && thread.status !== "pending") return null;
  const description = planDescription(thread, threads);
  return <div className="thread-state-banner no-drag">
    <div>
      {planned ? <strong><CalendarClock size={14} aria-hidden="true" /> Planned · not started</strong>
        : <strong><Pause size={14} aria-hidden="true" /> Pending · elapsed time paused</strong>}
      {description && <p className="selectable">{description}</p>}
      {!planned && thread.lastPending?.note && <p className="selectable">{thread.lastPending.note}</p>}
      {!planned && <small><WorkThreadAge thread={thread} /> · <WorkThreadPendingTime thread={thread} /></small>}
    </div>
    <div className="thread-state-actions">
      <WorkThreadContinueButton thread={thread} threads={threads} />
      <button type="button" className="button" onClick={() => useWorkbenchStore.getState().openPendingWorkThread(thread.id, true)}>{planned ? "Edit plan" : "Edit note & plan"}</button>
    </div>
  </div>;
}
