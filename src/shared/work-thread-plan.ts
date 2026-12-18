import type { WorkThread } from "./domain";

export interface WorkThreadPlan {
  predecessorId: string;
  mode: "manual" | "automatic";
}

export interface SetWorkThreadPlanInput {
  id: string;
  plan: WorkThreadPlan | null;
  note?: string;
}

export function predecessorCompleted(thread: WorkThread | undefined): boolean {
  return thread?.status === "finished" && thread.completion?.outcome === "completed";
}

export function waitingThreads(threads: readonly WorkThread[], id: string): WorkThread[] {
  return threads.filter((thread) => thread.plan?.predecessorId === id && (thread.status === "planned" || thread.status === "pending"));
}

export function validatePredecessor(threads: readonly WorkThread[], id: string, predecessorId: string): void {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const seen = new Set([id]);
  let current: string | undefined = predecessorId;
  while (current) {
    if (seen.has(current)) throw new Error("A work thread cannot wait for itself, directly or indirectly.");
    seen.add(current);
    const thread = byId.get(current);
    if (!thread) throw new Error("The previous work thread no longer exists. Choose another thread.");
    current = thread.plan?.predecessorId;
  }
}
