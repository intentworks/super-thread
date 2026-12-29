import { z } from "zod";
import type { AutonomousRun } from "./server-mode";

export const codexSessionIdSchema = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,159}$/);
const id = z.string().min(1).max(180);
const revision = z.number().int().nonnegative();
export const taskText = z
  .object({
    title: z.string().trim().min(1).max(300),
    description: z.string().max(50000),
    acceptance: z.string().max(10000),
  })
  .strict();
export type TaskText = z.infer<typeof taskText>;
const task = taskText.extend({
  id,
  version: revision,
  createdAt: id,
  updatedAt: id,
  resolvedByUserAt: id.optional(),
  status: z.enum(["draft", "queued", "running", "completed", "blocked", "failed", "cancelled"]),
});
export type WorkThreadTask = z.infer<typeof task>;
const target = { workThreadId: id, revision, id };
export const taskCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list"), workThreadId: id }).strict(),
  z.object({ action: z.literal("create"), workThreadId: id, revision, text: taskText }).strict(),
  z.object({ action: z.literal("edit"), ...target, text: taskText }).strict(),
  z.object({ action: z.literal("resolve"), ...target, outcome: z.enum(["completed", "cancelled"]) }).strict(),
  z.object({ action: z.literal("move"), ...target, to: id }).strict(),
  z.object({ action: z.enum(["delete", "enqueue", "withdraw", "retry", "reopen"]), ...target }).strict(),
]);
export type TaskCommand = z.infer<typeof taskCommand>;
export const taskResult = z
  .object({
    status: z.enum(["completed", "blocked", "failed"]),
    summary: z.string().trim().min(1).max(12000),
    checks: z.array(z.string().max(1000)).max(50),
    reason: z.string().trim().min(1).max(4000).nullable(),
  })
  .strict()
  .refine((r) => r.status === "completed" || !!r.reason);
export type TaskResult = z.infer<typeof taskResult>;

export interface TaskBoard {
  workThreadId: string;
  revision: number;
  // Array order determines FIFO order among queued tasks.
  tasks: WorkThreadTask[];
  runs: AutonomousRun[];
  scheduledDay?: string;
}
export interface TaskView {
  activity?: { runId: string; messages: string[] };
  board: TaskBoard;
  offline?: boolean;
  server: boolean;
}
export function emptyBoard(workThreadId: string): TaskBoard {
  return { workThreadId, revision: 0, tasks: [], runs: [] };
}
const attempt = z
  .object({
    id,
    workThreadId: id,
    taskId: id,
    codexSessionId: codexSessionIdSchema.optional(),
    projectId: id.optional(),
    taskVersion: revision,
    task: taskText,
    batchId: id,
    trigger: z.enum(["manual", "scheduled", "retry"]),
    status: z.enum(["running", "succeeded", "blocked", "failed", "cancelled"]),
    startedAt: id,
    finishedAt: id.optional(),
    documentRevision: revision,
    workspaceId: id,
    deviceId: id,
    result: taskResult.optional(),
    summary: z.string().optional(),
    error: z.string().optional(),
  })
  .strict();

export const boardSchema = z
  .object({
    workThreadId: id,
    revision,
    tasks: z.array(task),
    runs: z.array(attempt),
    scheduledDay: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  .strict()
  .refine((board) => {
    const ids = new Set(board.tasks.map((t) => t.id));
    return (
      ids.size === board.tasks.length &&
      board.runs.every((r) => r.workThreadId === board.workThreadId && ids.has(r.taskId))
    );
  });

export function validateBoards(boards: TaskBoard[], threads: { id: string }[]) {
  const allowed = new Set(threads.map((t) => t.id));
  for (const board of z.array(boardSchema).parse(boards)) {
    if (!allowed.delete(board.workThreadId)) throw Error("Invalid task thread.");
    if (board.tasks.some((t) => t.status === "running") || board.runs.some((r) => r.status === "running"))
      throw Error("Cannot transfer active tasks.");
  }
}

// Both owners apply the same user operations. Only the Server can record execution.
export function changeTasks(
  board: TaskBoard,
  input: Exclude<TaskCommand, { action: "list" }>,
  now: string,
  newId: () => string,
) {
  if (input.workThreadId !== board.workThreadId || input.revision !== board.revision)
    throw Error("Tasks changed. Refresh and try again.");
  const tasks = board.tasks;
  if (input.action === "create") {
    tasks.push({ ...input.text, id: newId(), status: "draft", version: 1, createdAt: now, updatedAt: now });
  } else {
    const index = tasks.findIndex((t) => t.id === input.id);
    const item = tasks[index];
    if (!item) throw Error("Task not found.");
    const status = item.status;
    const retryable = status === "blocked" || status === "failed" || status === "cancelled";
    if (input.action === "move" && status === "queued") {
      const to = tasks.findIndex((t) => t.id === input.to && t.status === "queued");
      if (to < 0) throw Error("Queue changed.");
      tasks.splice(index, 1);
      tasks.splice(to, 0, item);
      // Reordering applies to future batches. It does not replace the authorized task.
    } else {
      if (input.action === "resolve" && (status === "blocked" || status === "failed")) {
        item.status = input.outcome;
        item.resolvedByUserAt = now;
      } else if (input.action === "edit" && status === "draft") Object.assign(item, input.text);
      else if (input.action === "delete" && status === "draft") {
        tasks.splice(index, 1);
        board.runs = board.runs.filter((r) => r.taskId !== item.id);
      } else if ((input.action === "enqueue" && status === "draft") || (input.action === "retry" && retryable)) {
        item.status = "queued";
        tasks.splice(index, 1);
        tasks.push(item);
      } else if (
        (input.action === "withdraw" && status === "queued") ||
        (input.action === "reopen" && (status === "completed" || retryable))
      )
        item.status = "draft";
      else throw Error("This action is unavailable for the current task state.");
      if (input.action !== "resolve") delete item.resolvedByUserAt;
      item.version++;
      item.updatedAt = now;
    }
  }
  board.revision++;
}
