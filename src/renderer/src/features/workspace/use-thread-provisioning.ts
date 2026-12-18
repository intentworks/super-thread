import { useEffect, useRef } from "react";
import { toast } from "sonner";
import type { WorkThread } from "@/shared/domain";
import { useWorkbenchStore } from "../../state/workbench-store";

export function provisioningNotice(previous: WorkThread | undefined, current: WorkThread): "paused" | "ready" | undefined {
  if (current.provisioning?.error && previous?.provisioning?.error !== current.provisioning.error) return "paused";
  if (!previous || current.status !== "active" || current.provisioning) return;
  const wasRunning = previous.provisioning && !previous.provisioning.error;
  const startedPlan = previous.status === "planned" && previous.environment?.workspaces.length;
  return wasRunning || startedPlan ? "ready" : undefined;
}

export function useThreadProvisioning(threads?: readonly WorkThread[]): void {
  const previous = useRef(threads);
  useEffect(() => {
    if (!threads || threads === previous.current) return;
    const byId = new Map(previous.current?.map(thread => [thread.id, thread]));
    previous.current = threads;
    for (const thread of threads) {
      const notice = provisioningNotice(byId.get(thread.id), thread);
      if (notice === "paused") {
        toast.error(`${thread.name} · Workspace setup paused`, {
          action: { label: "Review", onClick: () => useWorkbenchStore.getState().setWorkThreadFilter(thread.id) }
        });
      } else if (notice === "ready") {
        toast.success(`${thread.name} · Workspaces ready`);
      }
    }
  }, [threads]);
}
