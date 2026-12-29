import { z } from "zod";

export const serverCommand = z
  .object({
    action: z.enum(["status", "check", "upload", "activate", "local", "use-server-copy", "run-thread", "cancel-thread"]),
    deviceId: z.string().min(1).max(180).optional(),
    host: z
      .string()
      .regex(/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9_][\w.-]*$/)
      .max(255)
      .optional(),
    zone: z
      .string()
      .max(100)
      .refine((value) => {
        try {
          new Intl.DateTimeFormat("en", { timeZone: value });
          return true;
        } catch {
          return false;
        }
      })
      .optional(),
    workThreadId: z.string().min(1).max(180).optional(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.action === "run-thread" || value.action === "cancel-thread") && !value.workThreadId)
      context.addIssue({ code: "custom", path: ["workThreadId"], message: "A Work Thread is required." });
  });

export type ServerCommand = z.infer<typeof serverCommand>;
export interface RunStatus {
  day: string;
  started: string;
  completed?: string;
  processed: number;
  error?: string;
}
export interface ModeStatus {
  mode: "local" | "activating" | "server" | "returning";
  host?: string;
  deviceId?: string;
  zone: string;
  uploaded?: number;
  online?: boolean;
  codex?: string;
  run?: RunStatus;
  autonomousRuns?: AutonomousRun[];
  pendingConflict?: boolean;
  pendingBackup?: string;
  error?: string;
}

export interface AutonomousRun {
  taskId?: string;
  codexSessionId?: string;
  projectId?: string;
  taskVersion?: number;
  task?: import("./tasks").TaskText;
  batchId?: string;
  result?: import("./tasks").TaskResult;
  id: string;
  workThreadId: string;
  status: "queued" | "running" | "succeeded" | "blocked" | "failed" | "cancelled";
  trigger: "scheduled" | "manual" | "retry";
  startedAt: string;
  documentRevision?: number;
  workspaceId?: string;
  deviceId?: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
}

export const deploymentCommand = z
  .object({
    action: z.enum(["deploy", "status", "logs"]),
    deviceId: z.string().min(1).max(180),
  })
  .strict();
export type DeploymentCommand = z.infer<typeof deploymentCommand>;
export interface DeploymentStatus {
  deviceId: string;
  phase: "idle" | "running" | "ready" | "failed";
  step: string;
  log: string;
  serviceLog?: string;
  startedAt?: number;
  finishedAt?: number;
}
