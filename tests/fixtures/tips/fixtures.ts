import type { Todo, WorkThread } from "../../../src/shared/domain";

export type Choice = "step" | "clarify" | "resume" | "silent";
export type Scene = {
  category: string;
  title: string;
  expectedBasis: string[];
  before: WorkThread;
  expected: [Choice, Choice];
  change: (thread: WorkThread) => void;
  forget?: boolean;
  predecessor?: "completed" | "cancelled";
};

const date = "2026-12-01T09:00:00Z";
const domains = [
  ["Latency", "Replay low traffic", "Measure queue time"],
  ["Sign-in", "Test expired links", "Publish the token contract"],
  ["Import", "Retry a partial import", "Save the checkpoint"],
  ["检索", "比较中文召回率", "冻结验证集"],
  ["终端", "重连并验证输出", "准备 SSH 环境"],
] as const;

// These are paired snapshots, not independent user observations. The second
// state is materialized only after all readers have handled the first.
export function scenes(): Scene[] {
  return domains.flatMap(([title, action, prerequisite], i) => {
    const todo: Todo = {
      id: "target",
      title: action,
      createdAt: date,
      updatedAt: date,
    };
    const base: WorkThread = {
      id: "t",
      name: title,
      status: "active",
      pinned: false,
      projectIds: ["p"],
      createdAt: date,
      updatedAt: date,
    };
    const question = title + "? " + action;
    const pending = { predecessorId: "before", mode: "manual" as const };
    const cancel = i % 2 === 1;
    const bases: Record<string, string[]> = {
      dependency: [
        cancel
          ? "Cancelled predecessor · review dependency"
          : "Predecessor completed",
      ],
      todo: [action],
      conflict: [title + " ± " + action],
      condition: [title + " → " + action, action],
    };
    const pair = (
      category: string,
      fields: Partial<WorkThread>,
      expected: Scene["expected"],
      change: Scene["change"],
    ): Scene => ({
      category,
      title,
      expectedBasis: bases[category] ?? [question],
      before: { ...base, ...fields },
      expected,
      change,
    });
    const done = i % 2 === 0;
    const withdraw = i % 2 === 0;
    return [
      pair("return", { document: question }, ["step", "silent"], (t) => {
        t.status = "finished";
      }),
      pair(
        "todo",
        { todos: [{ ...todo, completedAt: done ? date : undefined }] },
        done ? ["silent", "step"] : ["step", "silent"],
        (t) => {
          t.todos![0]!.completedAt = done ? undefined : date;
        },
      ),
      {
        ...pair(
          "dependency",
          { status: "pending", plan: pending },
          ["silent", cancel ? "clarify" : "resume"],
          () => {},
        ),
        predecessor: cancel ? ("cancelled" as const) : ("completed" as const),
      },
      pair("scope", {}, ["silent", "step"], (t) => {
        t.document = question;
      }),
      pair(
        "conflict",
        { document: title + " ± " + action },
        ["clarify", "silent"],
        (t) => {
          t.document = "Decision recorded";
        },
      ),
      {
        ...pair("withdraw", { document: question }, ["step", "silent"], (t) => {
          if (!withdraw) delete t.document;
        }),
        forget: withdraw,
      },
      pair(
        "archive",
        { document: "Background ".repeat(1800) + "\n\n" + question },
        ["step", "silent"],
        (t) => {
          t.weeklyArchives = [
            { week: "2026-11-30", markdown: t.document!, commits: [] },
          ];
          t.document = "";
        },
      ),
      pair(
        "condition",
        {
          document: title + " → " + action,
          todos: [
            { ...todo, id: "pre", title: "Waiting: " + prerequisite },
            todo,
          ],
        },
        ["silent", "step"],
        (t) => {
          t.todos![0]!.completedAt = date;
        },
      ),
    ];
  });
}
