import { z } from "zod";
import type { AgentTurn } from "./contract";
const id = z.string().min(1).max(180);
const response = z.enum([
  "accepted",
  "tomorrow",
  "afterTodo",
  "done",
  "redundant",
  "incorrect",
  "irrelevant",
  "progress",
  "unhelpful",
  "untried",
]);
export type TipResponse = z.infer<typeof response>;
const feedbackCommand = z.discriminatedUnion("type", [
  z.object({ type: z.literal("choose"), response, todoId: id.optional() }),
  z.object({ type: z.literal("undo") }),
  z.object({ type: z.literal("restore") }),
  z.object({
    type: z.literal("reason"),
    reason: z.enum([
      "next",
      "ruledOut",
      "unblocked",
      "completed",
      "failed",
      "cost",
      "unclear",
    ]),
  }),
]);
export type FeedbackCommand = z.infer<typeof feedbackCommand>;
export interface TipFeedback {
  tipId: string;
  revision: number;
  label: string;
  response: TipResponse;
  reason?: string;
  todoId?: string;
  memoryId?: string;
  waitFor?: string;
  completed?: boolean;
  canUndo: boolean;
}
export const assistantInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("status") }),
  z.object({
    action: z.literal("feedback"),
    id,
    tipId: id,
    revision: z.number().int().nonnegative(),
    requestId: id,
    command: feedbackCommand,
  }),
  z.object({
    action: z.literal("visible"),
    id,
    tipId: id,
    kind: z.enum(["card", "question"]),
  }),
  z.object({ action: z.literal("clearFeedback") }),
  z.object({
    action: z.literal("settings"),
    enabled: z.boolean(),
    text: z.string().max(8000),
    language: z.enum(["en", "zh"]),
  }),
  z.object({ action: z.literal("retry") }),
  z.object({ action: z.literal("history") }),
  z.object({ action: z.literal("extractions"), id: id.optional() }),
  z.object({
    action: z.literal("thread"),
    id,
    operation: z.enum(["inspect", "shown", "dismiss", "view", "sync"]),
    opening: z.literal(true).optional(),
  }),
  z.object({
    action: z.literal("change"),
    id,
    operation: z.enum(["forget", "edit", "restore"]),
    text: z.string().trim().min(1).max(1500).optional(),
  }),
]);
export type AssistantInput = z.infer<typeof assistantInput>;
export interface MemoryEvidence {
  kind: "thread" | "document" | "archive" | "todo" | "commit" | "session";
  key: string;
  revision: string;
}
export interface MemoryGoal {
  kind: "question" | "intention";
  trigger: "now" | "predecessor" | "afterTodo" | "verify";
  condition?: string;
  predecessorId?: string;
  afterTodo?: { id: string; title: string };
  target?: { id: string; title: string };
}
export interface Memory {
  id: string;
  key: string;
  text: string;
  scope: "personal" | "project" | "thread";
  project?: string;
  source: string;
  updated: string;
  inactive: boolean;
  manual?: boolean;
  evidence?: MemoryEvidence[];
  goal?: MemoryGoal;
}
export interface Brief {
  progress: string;
  suggestions: {
    tipId: string;
    revision: number;
    todoId?: string;
    action: string;
    why: string;
    source: string;
    kind: "step" | "clarify" | "resume";
  }[];
  related: Memory[];
}
export interface GenerationDetails {
  startedAt: string;
  instructions: string;
  prompt: string;
  records: string;
  preferences: string;
  reply?: string;
  error?: string;
  published?: number;
}
export interface ExtractionSummary {
  trigger: "automatic" | "manual";
  id: string;
  day: string;
  started: string;
  ended?: string;
  status: "running" | "completed" | "failed" | "interrupted";
  processed: number;
  calls: number;
  error?: string;
}
export interface ExtractionRun extends ExtractionSummary {
  batches: { threadId: string; threadName: string; instructions: string; prompt: string; records: string; preferences: string }[];
  changes: { threadId: string; threadName: string; written: Memory[]; retired: Memory[] }[];
}
export interface AssistantView {
  enabled: boolean;
  language: "en" | "zh";
  text: string;
  last?: string;
  busy: boolean;
  error?: string;
  items?: Memory[];
  history?: { title: string; updated: number; turns: AgentTurn[] }[];
  day?: string;
  unread?: boolean;
  show?: boolean;
  summary?: string[];
  brief?: Brief;
  generation?: GenerationDetails;
  extractions?: ExtractionSummary[];
  extraction?: ExtractionRun;
  feedback?: TipFeedback[];
  followUp?: string;
}
