import { createHash } from "node:crypto";
import type {
  AssistantInput,
  Memory,
  TipFeedback,
  TipResponse,
} from "../../shared/assistant";
import type { Todo } from "../../shared/domain";
import { localTodoDate } from "../../shared/todos";
import type { Candidate } from "./briefing";
import type { context } from "./assistant";

type Context = ReturnType<typeof context>;
type Change = Extract<AssistantInput, { action: "feedback" }>;
type Answer = {
  response: TipResponse;
  time: string;
  until?: string;
  waitFor?: string;
  reason?: string;
  asked?: boolean;
  observedDone?: boolean;
};
type Binding = {
  key: string;
  basis: string;
  todoId?: string;
  memoryId?: string;
  dependencyId?: string;
  blocker?: string;
};
export type TipRecord = Binding & {
  tipId: string;
  revision: number;
  created: string;
  seen?: string;
  answer?: Answer;
  previous?: Answer;
  last?: string;
};
const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const retention = 90 * 86400000;
const outcomes: TipResponse[] = ["progress", "unhelpful", "untried"];
const allowedReasons: Record<string, string[]> = {
  progress: ["next", "ruledOut", "unblocked", "completed"],
  unhelpful: ["failed", "cost", "unclear"],
};

// Each thread owns its keys. Both paths to the same Todo share one control.
export function bindTarget(
  option: Candidate,
  c: Context,
  goals: Memory[],
): Binding {
  const { todoId, memoryId } = option;
  const goal = memoryId && goals.find((m) => m.id === memoryId);
  const todo = c.todos.find((t) => t.id === todoId);
  const dependencyId =
    option.kind === "resume" || c.header.dependency === "cancelled"
      ? c.header.plan?.predecessorId
      : undefined;
  const blocker =
    c.header.status === "pending" && !dependencyId
      ? c.header.pending?.startedAt
      : undefined;
  const target = todoId
    ? ["todo", todoId]
    : dependencyId
      ? ["plan", dependencyId]
      : blocker
        ? ["blocker", blocker]
        : ["topic", goal && goal.key];
  const basis = digest([
    target,
    option.kind,
    todo?.title,
    goal && goal.evidence,
    goal && goal.goal,
    dependencyId && c.header.dependency,
    blocker && c.header.pending?.note,
  ]);
  return {
    key: digest(target),
    basis,
    todoId,
    memoryId,
    dependencyId,
    blocker,
  };
}

export function suppressed(binding: Binding, records: TipRecord[]) {
  return records.some((r) => {
    if (!r.answer || r.key !== binding.key) return false;
    switch (r.answer.response) {
      case "irrelevant":
      case "done":
      case "accepted":
      case "afterTodo":
      case "tomorrow":
        return true;
      default:
        return r.basis === binding.basis;
    }
  });
}

export function reconcile(records: TipRecord[], todos: Todo[], now: Date) {
  return records.filter((r) => {
    const a = r.answer;
    // A card without an answer is still addressable while its briefing is cached.
    // Publishing the next briefing drops these handles.
    if (!a) {
      if (r.seen && now.getTime() - Date.parse(r.seen) >= retention)
        delete r.seen;
      return true;
    }
    const old = now.getTime() - Date.parse(a.time) >= retention;
    if (old) {
      delete r.seen;
      delete r.previous;
      if (a.response === "accepted" || outcomes.includes(a.response))
        return false;
    }
    const todo = todos.find((t) => t.id === r.todoId);
    if (a.response === "tomorrow" && a.until && a.until <= localTodoDate(now))
      return false;
    if (
      a.response === "afterTodo" &&
      todos.find((t) => t.id === a.waitFor)?.completedAt
    )
      return false;
    if (a.response === "done" && todo) {
      if (todo.completedAt) a.observedDone = true;
      else if (a.observedDone) return false;
    }
    return true;
  });
}

export function dueQuestion(records: TipRecord[], c: Context, now: Date) {
  if (c.header.status === "finished") return;
  const ready = records.filter(
    (r) => r.answer?.response === "accepted" && !r.answer.asked,
  );
  return (
    ready.find((r) =>
      c.todos.some((t) => t.id === r.todoId && t.completedAt),
    ) ??
    ready.find(
      (r) => localTodoDate(new Date(r.answer!.time)) < localTodoDate(now),
    )
  )?.tipId;
}

export function feedbackList(
  records: TipRecord[],
  c: Context,
  items: Memory[],
): TipFeedback[] {
  return records
    .flatMap((r) => {
      const a = r.answer;
      if (!a) return [];
      const todo = c.todos.find((t) => t.id === r.todoId);
      const m = items.find((m) => m.id === r.memoryId);
      const label =
        todo?.title ??
        m?.text ??
        (r.dependencyId && r.dependencyId === c.header.plan?.predecessorId
          ? "Thread dependency"
          : undefined) ??
        (r.blocker && c.header.pending?.startedAt === r.blocker
          ? c.header.pending.note
          : undefined) ??
        "Previous suggestion";
      return [
        {
          tipId: r.tipId,
          revision: r.revision,
          label,
          response: a.response,
          reason: a.reason,
          todoId: todo?.id,
          completed: !!todo?.completedAt,
          memoryId: m?.id,
          canUndo: !!r.previous,
          waitFor: a.waitFor
            ? (c.todos.find((t) => t.id === a.waitFor)?.title ??
              "Unavailable Todo")
            : undefined,
        },
      ];
    })
    .reverse();
}

export function applyFeedback(
  r: TipRecord,
  input: Change,
  current: boolean,
  c: Context,
  now: Date,
) {
  const { command, revision } = input;
  const signature = digest(input);
  if (r.last === signature) return;
  if (r.revision !== revision)
    throw Error("Feedback changed. Refresh this review.");
  const a = r.answer;
  if (!a && !current) throw Error("Suggestion changed. Refresh this review.");
  const time = now.toISOString();
  switch (command.type) {
    case "restore":
      if (!a) throw Error("Nothing to restore");
      delete r.answer;
      delete r.previous;
      break;
    case "undo":
      if (!a) throw Error("Nothing to undo");
      r.answer = r.previous;
      delete r.previous;
      break;
    case "reason":
      if (!a || !allowedReasons[a.response]?.includes(command.reason))
        throw Error("Invalid outcome reason");
      r.previous = a;
      r.answer = { ...a, reason: command.reason };
      break;
    case "choose": {
      const { response, todoId } = command;
      if (
        a &&
        (!outcomes.includes(response) ||
          !(a.response === "accepted" || outcomes.includes(a.response)))
      )
        throw Error("Restore this suggestion before changing it.");
      if (response !== "afterTodo" && todoId !== undefined)
        throw Error("Unexpected Todo");
      const next: Answer = { response, time };
      if (response === "tomorrow") {
        const tomorrow = new Date(now);
        tomorrow.setDate(tomorrow.getDate() + 1);
        next.until = localTodoDate(tomorrow);
      }
      if (response === "afterTodo") {
        if (
          !todoId ||
          todoId === r.todoId ||
          !c.todos.some((t) => t.id === todoId && !t.completedAt)
        )
          throw Error("Choose another open Todo in this thread.");
        next.waitFor = todoId;
      }
      r.previous = a;
      r.answer = next;
      break;
    }
  }
  r.last = signature;
  r.seen ??= time;
  r.revision++;
}
