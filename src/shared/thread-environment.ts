import type { WorkThreadPlan } from "./work-thread-plan";
import type { AppSnapshot, WorkThread } from "./domain";
import type { WorkThreadCreationInput } from "./work-thread-creation";

export interface ThreadEnvironment {
  checkoutIds: string[];
  workspaces: WorkThreadCreationInput["workspaces"];
}

export interface Provisioning {
  completed: number;
  currentId?: string;
  error?: string;
}

export interface InsertBefore {
  id: string;
  expectedStatus: "planned" | "pending" | "active";
  mode: "manual" | "automatic";
}

export interface ConfigureThread {
  id: string;
  environment?: ThreadEnvironment;
  general?: { name: string; ongoing?: boolean; plan?: WorkThreadPlan | null };
  action: "save" | "retry" | "discard";
}

export function threadCheckouts(snapshot: AppSnapshot, thread: WorkThread): string[] {
  return [...new Set([
    ...(thread.environment?.checkoutIds ?? []),
    ...snapshot.workspaces.filter(w => w.workThreadId === thread.id).map(w => w.checkoutId)
  ])];
}
