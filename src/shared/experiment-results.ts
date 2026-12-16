import { z } from "zod";

export const EXPERIMENT_RESULTS_DATABASE_PATHS = [
  "/home/anka.zhao/develop/llm-eval-pipeline/web_data/experiments.sqlite3",
  "/workspace/web_data/experiments.sqlite3"
] as const;

export const listExperimentResultsSchema = z.object({ deviceId: z.string().min(1) }).strict();
export const experimentResultSelectionSchema = z.object({
  recordId: z.number().int().positive(),
  fileIndex: z.number().int().nonnegative(),
  benchmarkIndex: z.number().int().nonnegative()
}).strict();
export const sendExperimentResultsToCodexSchema = z.object({
  workspaceId: z.string().min(1),
  sourceDeviceId: z.string().min(1),
  terminalId: z.string().min(1),
  selections: z.array(experimentResultSelectionSchema).min(1).max(100),
  request: z.string().trim().min(1).max(4000)
}).strict();

export type ExperimentResultRecord = Record<string, unknown> & { __superthread_id: number };
export interface ExperimentResultsInput { deviceId: string; }
export interface SendExperimentResultsToCodexInput {
  workspaceId: string;
  sourceDeviceId: string;
  terminalId: string;
  selections: Array<{ recordId: number; fileIndex: number; benchmarkIndex: number }>;
  request: string;
}
export interface ExperimentResultsSnapshot {
  records: ExperimentResultRecord[];
  databasePath: string;
  readAt: string;
}
export interface ExperimentContextSendResult { recordCount: number; contextPath: string; }
