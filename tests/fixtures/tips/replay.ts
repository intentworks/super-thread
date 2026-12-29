import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Assistant, context } from "../../../src/main/application/assistant";
import {
  candidates,
  selectBrief,
} from "../../../src/main/application/briefing";
import type { AppSnapshot, WorkThread } from "../../../src/shared/domain";
import type { Memory, Brief } from "../../../src/shared/assistant";
import { scenes, type Choice } from "./fixtures";

type Options = ReturnType<typeof candidates>;
export type Mode = "state" | "flat" | "excerpt" | "memory";
export const modes: Mode[] = ["state", "flat", "excerpt", "memory"];
type Prediction = Choice | "wrongSource";
export function prediction(brief: Brief, basis: string[]): Prediction {
  const first = brief.suggestions[0];
  if (!first) return "silent";
  return basis.includes(first.source) ? first.kind : "wrongSource";
}
export type Row = {
  id: string;
  expected: Choice;
  answers: Record<Mode, Prediction>;
  calls: number;
};

// Format of the synthetic corpus only. No scores or expected actions are
// available to this reader. All arms use the same first-choice policy.
function parseCue(text: string) {
  if (text.includes(" ± "))
    return {
      kind: "question",
      trigger: "verify",
      condition: "Conflicting notes",
    } as const;
  if (text.includes(" → "))
    return {
      kind: "intention",
      trigger: "afterTodo",
      afterTodo: 0,
      target: 1,
    } as const;
  if (text.includes("? ")) return { kind: "question", trigger: "now" } as const;
  return undefined;
}
function reply(options: Options) {
  const target = options.findIndex((o) => !o.source.startsWith("Waiting: "));
  const item = options[target];
  return {
    progress: "Replay",
    related: [],
    suggestions: item
      ? [
          {
            target,
            kind: item.kind,
            action: item.source,
            why: "Fixture evidence",
          },
        ]
      : [],
  };
}
function baseline(
  mode: Exclude<Mode, "memory">,
  thread: WorkThread,
  snapshot: AppSnapshot,
  flat: Memory[],
  forgotten: boolean,
): Brief {
  const work = context(snapshot, thread);
  const notes: Memory[] = [];
  if (mode !== "state" && !forgotten) {
    const query = thread.name.toLowerCase();
    // B approximates the former flat text path. C directly retrieves saved
    // paragraphs. Both readers see at most 18k characters and 12 matches.
    const inputs =
      mode === "flat"
        ? [thread.document?.slice(0, 18000) ?? "", ...flat.map((m) => m.text)]
        : work.parts
            .filter((p) => p.ref.kind === "document")
            .map((p) => p.text);
    let remaining = 18000;
    for (const text of inputs) {
      if (!text.toLowerCase().includes(query)) continue;
      const value = text.slice(0, remaining);
      remaining -= value.length;
      const parsed = parseCue(value);
      if (!parsed) continue;
      const goal =
        parsed.trigger === "afterTodo"
          ? { ...parsed, afterTodo: work.todos[0], target: work.todos[1] }
          : parsed;
      notes.push({
        id: "ref",
        key: "cue",
        scope: "thread",
        source: thread.id,
        updated: thread.updatedAt,
        inactive: false,
        text: value,
        goal,
      });
      if (notes.length >= 12 || !remaining) break;
    }
  }
  const options = candidates(work, notes, false);
  return selectBrief(reply(options), options, notes);
}

export async function replay() {
  const rows: Row[] = [];
  for (const scene of scenes()) {
    const thread = structuredClone(scene.before);
    const previous: WorkThread = {
      id: "before",
      name: "Setup",
      pinned: false,
      status: "active",
      createdAt: thread.createdAt,
      updatedAt: thread.updatedAt,
    };
    const other: WorkThread = {
      ...previous,
      id: "other",
      name: thread.name,
      projectIds: ["other"],
      document: thread.name + "? FOREIGN_ONLY",
    };
    const snapshot = {
      workThreads: [thread, previous, other],
      projects: [{ id: "p" }, { id: "other" }],
      workspaces: [],
    } as unknown as AppSnapshot;
    const home = mkdtempSync(join(tmpdir(), "st-replay-"));
    let calls = 0;
    let leak = false;
    const app = new Assistant(
      home,
      () => snapshot,
      () => ({
        check: async () => "offline",
        reply: async (_, prompt, _signal, _progress, _phase, session) => {
          const data = JSON.parse(session.context.records!.value);
          if (prompt.startsWith("Extract")) {
            const facts = data.changes.flatMap(
              (part: { kind: string; text: string; index: number }) => {
                const goal = part.kind === "document" && parseCue(part.text);
                if (!goal) return [];
                return [
                  {
                    scope: "thread",
                    key: "cue",
                    text: part.text,
                    evidence: [part.index],
                    goal,
                  },
                ];
              },
            );
            return JSON.stringify({ facts, retire: [] });
          }
          calls++;
          if (JSON.stringify(data).includes("FOREIGN_ONLY")) leak = true;
          return JSON.stringify(reply(data.candidates));
        },
      }),
      () => new Date(2026, 11, 2, 12),
    );
    try {
      await app.request({
        action: "settings",
        language: "en",
        enabled: true,
        text: "",
      });
      for (const index of [0, 1] as const) {
        const forgotten = index === 1 && !!scene.forget;
        if (index === 1) {
          scene.change(thread);
          if (scene.predecessor) {
            previous.status = "finished";
            previous.completion = {
              outcome: scene.predecessor,
              note: "",
              finishedAt: previous.createdAt,
            };
          }
          if (forgotten) {
            const item = (await app.request({ action: "status" })).items!.find(
              (m) => m.source === "t",
            )!;
            await app.request({
              action: "change",
              operation: "forget",
              id: item.id,
            });
          }
        }
        await app.collect();
        const state = await app.request({ action: "status" });
        if (state.error) throw Error(scene.category + " " + state.error);
        const flat = state.items!.filter(
          (m) => !m.inactive && m.source === thread.id,
        );
        const before = calls;
        const view = await app.request({
          action: "thread",
          id: "t",
          operation: "view",
        });
        if (leak) throw Error("Foreign source in briefing");
        const read = (mode: Exclude<Mode, "memory">) =>
          prediction(
            baseline(mode, thread, snapshot, flat, forgotten),
            scene.expectedBasis,
          );
        rows.push({
          id: [scene.category, scene.title, index].join("/"),
          expected: scene.expected[index],
          calls: calls - before,
          answers: {
            state: read("state"),
            flat: read("flat"),
            excerpt: read("excerpt"),
            memory: prediction(view.brief!, scene.expectedBasis),
          },
        });
      }
    } finally {
      app.close();
      rmSync(home, { recursive: true, force: true });
    }
  }
  return rows;
}

export function scores(rows: Row[], mode: Mode) {
  const count = (test: (r: Row) => boolean) => rows.filter(test).length;
  const right = (r: Row) => r.answers[mode] === r.expected;
  const reference = (r: Row) => r.answers.excerpt === r.expected;
  const offered = count((r) => r.answers[mode] !== "silent");
  const silent = count((r) => r.expected === "silent");
  const helped = count((r) => right(r) && !reference(r));
  const harmed = count((r) => !right(r) && reference(r));
  const ratio = (n: number, d: number) => (d ? +(n / d).toFixed(3) : null);
  return {
    mode,
    total: rows.length,
    correct: count(right),
    wrongSource: count((r) => r.answers[mode] === "wrongSource"),
    firstPrecision: ratio(
      count((r) => right(r) && r.expected !== "silent"),
      offered,
    ),
    coverage: ratio(
      count((r) => r.expected !== "silent" && r.answers[mode] !== "silent"),
      rows.length - silent,
    ),
    falsePromptRate: ratio(
      count((r) => r.expected === "silent" && !right(r)),
      silent,
    ),
    helped,
    harmed,
    netVsExcerpt: ratio(helped - harmed, rows.length),
  };
}
