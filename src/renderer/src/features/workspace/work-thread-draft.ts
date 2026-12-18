import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { threadCheckouts } from "@/shared/thread-environment";
import { useWorkbenchStore, type WorkThreadCreationDraft, type WorkThreadPlanDraftKey } from "../../state/workbench-store";
import { initialWorkspaceConfiguration } from "./workspace-configuration";

export function newThreadDraft(snapshot: AppSnapshot, previous?: WorkThread): WorkThreadCreationDraft {
  return {
    operationId: crypto.randomUUID(), name: "", step: 0,
    content: snapshot.settings.workThreadTemplate,
    environment: { checkoutIds: previous ? threadCheckouts(snapshot, previous) : [], workspaces: [] },
    plan: previous ? { predecessorId: previous.id, mode: "manual" } : undefined,
    workspaces: [{ entryId: crypto.randomUUID(), configuration: initialWorkspaceConfiguration(snapshot) }]
  };
}

export function planNextThread(snapshot: AppSnapshot, source: WorkThread, before = false): void {
  if (source.status === "finished") return;
  const store = useWorkbenchStore.getState();
  const key: WorkThreadPlanDraftKey = `${before ? "previous" : "next"}:${source.id}`;
  const draft = store.workThreadPlanDrafts[key] ?? newThreadDraft(snapshot, source);
  store.openWorkThreadPlanDraft(key, before ? {
    ...draft,
    plan: null,
    insertBefore: { id: source.id, expectedStatus: source.status, mode: draft.insertBefore?.mode ?? "manual" }
  } : draft);
}
