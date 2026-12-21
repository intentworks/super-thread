import type { WorkspaceChangeInspection, WorkspaceDeletionRecovery } from "./workspace-changes";

export type WorkThreadFinishOutcome = "completed" | "cancelled";
export const MAX_WORK_THREAD_FINISH_NOTE_LENGTH = 5000;

export type WorkspaceCleanupStep = "recheck" | "summary" | "terminals" | "worktree" | "metadata";
export type WorkThreadFinishProgress =
  | { step: "finish" }
  | { step: "inspect" | "validate" | WorkspaceCleanupStep; name: string; position: number; total: number };
export type ReportFinishProgress = (progress: WorkThreadFinishProgress) => void;

export interface WorkThreadCompletion {
  outcome: WorkThreadFinishOutcome;
  note: string;
  finishedAt: string;
  /** Workspaces present at the start of this successful Finish. */
  workspaceIds?: string[];
}

export interface FinishWorkThreadInput {
  id: string;
  workspaceIds: string[];
  forceWorkspaceIds: string[];
  startThreadIds?: string[];
  outcome?: WorkThreadFinishOutcome;
  note?: string;
}

export interface WorkspaceDeleteInspection {
  workspaceId: string;
  name: string;
  projectName: string;
  deviceName: string;
  path: string;
  branch: string;
  keepsDirectory: boolean;
  gitSkipped?: boolean;
  runningSessionCount: number;
  risks: string[];
  checkedAt?: string;
  changes?: WorkspaceChangeInspection;
  recovery?: WorkspaceDeletionRecovery;
  error?: string;
}

export interface WorkThreadFinishInspection {
  threadId: string;
  workspaces: WorkspaceDeleteInspection[];
}
