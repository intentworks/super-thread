import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Brief, Memory, MemoryGoal } from "../../shared/assistant";
import type { Todo, WorkThread } from "../../shared/domain";

const note = z.string().trim().min(1).max(1500);
const index = z.number().int().nonnegative();
export const goalInput = z.object({
  kind: z.enum(["question", "intention"]),
  trigger: z.enum(["now", "predecessor", "afterTodo", "verify"]),
  condition: note.optional(),
  afterTodo: index.optional(),
  target: index.optional(),
});

type Work = {
  header: Pick<WorkThread, "status" | "plan"> & {
    dependency?: "ready" | "waiting" | "cancelled";
    pending?: WorkThread["lastPending"];
  };
  todos: Todo[];
};

export function bindGoal(
  input: z.infer<typeof goalInput>,
  work: Work,
): MemoryGoal {
  const { trigger, kind, condition } = input;
  function bind(i: number | undefined) {
    const item = i === undefined ? undefined : work.todos[i];
    if (!item) throw Error("Unknown Todo");
    return { id: item.id, title: item.title };
  }
  if (trigger === "predecessor" && !work.header.plan)
    throw Error("Unknown dependency");
  if (trigger === "verify" && !condition) throw Error("Missing condition");
  if (
    (trigger === "afterTodo") !== (input.afterTodo !== undefined) ||
    (input.afterTodo !== undefined && input.target === input.afterTodo)
  )
    throw Error("Invalid Todo condition");
  return {
    kind,
    trigger,
    condition,
    ...(trigger === "predecessor" && {
      predecessorId: work.header.plan!.predecessorId,
    }),
    ...(trigger === "afterTodo" && { afterTodo: bind(input.afterTodo) }),
    ...(input.target !== undefined && { target: bind(input.target) }),
  };
}

export function goalCurrent(g: MemoryGoal, work: Work) {
  const matches = (ref: NonNullable<MemoryGoal["target"]>) =>
    work.todos.find((t) => t.id === ref.id && t.title === ref.title);
  if (g.target) {
    const target = matches(g.target);
    if (!target || target.completedAt) return false;
  }
  if (g.trigger === "predecessor")
    return (
      !!g.predecessorId && work.header.plan?.predecessorId === g.predecessorId
    );
  if (g.trigger === "afterTodo") return !!g.afterTodo && !!matches(g.afterTodo);
  return true;
}

export type Candidate = {
  todoId?: string;
  kind: Brief["suggestions"][number]["kind"];
  source: string;
  memoryId?: string;
  condition?: string;
};

// Only the host can offer targets. A model may choose none, even when one is ready.
export function candidates(
  work: Work,
  memories: Memory[],
  zh: boolean,
): Candidate[] {
  const { status, dependency, pending } = work.header;
  if (status === "finished" || dependency === "waiting") return [];
  if (dependency === "cancelled")
    return [
      {
        kind: "clarify",
        source: zh
          ? "前置线程已取消，请核对依赖"
          : "Cancelled predecessor · review dependency",
      },
    ];
  const blocker =
    status === "pending" && !pending?.endedAt && pending?.note.trim();
  if (blocker) return [{ kind: "clarify", source: blocker }];
  if (status === "pending" || status === "planned") {
    if (dependency !== "ready") return [];
    const goal = memories.find(
      (m) => m.goal?.trigger === "predecessor" && goalCurrent(m.goal, work),
    );
    return [
      {
        kind: "resume",
        source: goal?.text ?? (zh ? "前置线程已完成" : "Predecessor completed"),
        memoryId: goal?.id,
      },
    ];
  }
  const result: Candidate[] = [];
  // Reserve conditional targets even when a prerequisite has disappeared.
  const linked = new Set(
    memories.flatMap((m) => (m.goal?.target ? [m.goal.target.id] : [])),
  );
  for (const m of memories) {
    const g = m.goal;
    if (!g || !goalCurrent(g, work)) continue;

    if (
      g.trigger === "afterTodo" &&
      !work.todos.some((t) => t.id === g.afterTodo?.id && t.completedAt)
    )
      continue;
    if (g.trigger === "predecessor" && dependency !== "ready") continue;
    result.push({
      kind: g.trigger === "verify" ? "clarify" : "step",
      source: m.text,
      todoId: g.target?.id,
      memoryId: m.id,
      condition: g.condition,
    });
  }
  for (const t of work.todos) {
    if (!t.completedAt && !linked.has(t.id))
      result.push({ kind: "step", source: t.title, todoId: t.id });
  }
  return result;
}

const suggestion = z.object({
  target: index,
  kind: z.enum(["step", "clarify", "resume"]),
  action: note,
  why: note,
});
const resultSchema = z.object({
  progress: note,
  suggestions: z.array(z.unknown()).max(3),
  related: z.array(z.string()).max(5),
});

export function selectBrief(
  raw: unknown,
  options: Candidate[],
  memories: Memory[],
  register?: (target: number, tipId: string) => void,
): Brief {
  const result = resultSchema.parse(raw);
  const cited = new Set(result.related);
  const used = new Set<number>();
  const suggestions: Brief["suggestions"] = [];
  for (const value of result.suggestions) {
    const choice = suggestion.safeParse(value);
    if (!choice.success) continue;
    const { target, kind, action, why } = choice.data;
    const option = options[target];
    if (!option || option.kind !== kind || used.has(target)) continue;
    used.add(target);
    if (option.memoryId) cited.add(option.memoryId);
    const tipId = randomUUID();
    register?.(target, tipId);
    suggestions.push({
      tipId,
      revision: 0,
      ...(option.todoId && { todoId: option.todoId }),
      kind,
      action,
      why,
      source: option.source,
    });
  }
  return {
    progress: result.progress,
    suggestions,
    related: memories.filter((m) => cited.has(m.id)),
  };
}
