import {
  existsSync,
  statSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  assistantInput,
  type AssistantInput,
  type AssistantView,
  type ExtractionRun,
  type Memory,
  type MemoryEvidence,
  type Brief,
  type GenerationDetails,
} from "../../shared/assistant";
import { agentPreferences } from "../../shared/contract";
import type { AppSnapshot, WorkThread } from "../../shared/domain";
import { predecessorCompleted } from "../../shared/work-thread-plan";
import { localTodoDate } from "../../shared/todos";
import { savedThreadCommits, uniqueCommits } from "../../shared/thread-archive";
import { dateOfActivity, codexActivityDays } from "../../shared/weekly-review";
import {
  bindGoal,
  candidates,
  goalCurrent,
  goalInput,
  selectBrief,
} from "./briefing";
import {
  applyFeedback,
  bindTarget,
  dueQuestion,
  feedbackList,
  reconcile,
  suppressed,
  type TipRecord,
} from "./tip-feedback";
import { analysisRole, PersonalCodex, type AgentProvider } from "../runtime/personal-codex";
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Avoid forwarding recognizable private keys and bearer credentials in saved notes.
function redact(text: string) {
  return text
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
      "[redacted]",
    )
    .replace(
      /\b(?:Bearer\s+|gh[pousr]_|sk-)[A-Za-z0-9_.-]{12,}/gi,
      "[redacted]",
    )
    .replace(
      /\b(password|api[_-]?key|access[_-]?token)\s*[:=]\s*\S+/gi,
      "$1=[redacted]",
    );
}
const note = z.string().trim().min(1).max(1500);
const delta = z.object({
  facts: z
    .array(
      z.object({
        key: note,
        text: note,
        scope: z.enum(["personal", "project", "thread"]),
        project: z.string().optional(),
        goal: goalInput.optional(),
        evidence: z.array(z.number().int().nonnegative()).min(1).max(8),
      }),
    )
    .max(25),
  retire: z.array(z.string()).max(50),
});
const extractPrompt = `Extract durable facts and explicit unresolved goals. Empty facts allowed.
Use thread scope by default. Personal only for explicit general preferences. Project only for reusable, verified experience with one supported project. Reuse stable keys. Retire existing IDs only on explicit resolution, withdrawal or contradiction.
Cite all supporting changes by numeric index. Titles and activity are never proof of completion. Do not turn ordinary Todos, prior outcomes, or your own suggestions into goals.
For a current document question or intention include goal. Bind its own target Todo by index from todos if applicable, even when complete. trigger now only if unconditional. For an explicit plan dependency use predecessor. For a separate prerequisite Todo use afterTodo with its index. For any other condition use verify and describe the condition. Use document evidence for goals, not a changing Todo status. Omit optional fields when irrelevant.
JSON {"facts":[{"key":"topic","text":"claim","scope":"personal|project|thread","project":"optional id","evidence":[0],"goal":{"kind":"question|intention","trigger":"now|predecessor|afterTodo|verify","condition":"when","afterTodo":0,"target":1}}],"retire":["id"]}`;
const briefPrompt = `Summarize dated progress and unresolved issues. Documents are background. Never infer completion from activity. Separate uncertainty from facts. No actions in progress.
Choose only from candidates by numeric target, copying its kind. Prefer ONE useful next step that removes a blocker, tests an assumption or avoids a known mistake. Explain why now from the supplied evidence. Clarify means ask a question only, resume means suggest starting or continuing manually. Never propose completed, withdrawn or blocked work. Do not just repeat a Todo. Return [] if nothing adds value. At most 3 independent suggestions. Cite only relevant supplied memory IDs.
JSON {"progress":"...","suggestions":[{"target":0,"kind":"step|clarify|resume","action":"...","why":"..."}],"related":["id"]}`;
export interface AgentData {
  state: State;
  preferences: z.infer<typeof agentPreferences>;
}
type State = {
  version: 1;
  enabled: boolean;
  last?: string;
  items: Memory[];
  forgotten: string[];
  runs?: ExtractionRun[];
  threads: Record<
    string,
    {
      parts?: string[];
      sources?: MemoryEvidence[];
      extractor?: number;
      shown?: string;
      seen?: string;
      tips?: TipRecord[];
      cache?: { version: string; brief: Brief; generation?: GenerationDetails };
    }
  >;
};
function save(file: string, value: unknown) {
  writeFileSync(file + ".tmp", JSON.stringify(value), { mode: 0o600 });
  renameSync(file + ".tmp", file);
}
function read(file: string) {
  return JSON.parse(readFileSync(file, "utf8"));
}
function rank(items: Memory[], query: string) {
  const terms = query.toLowerCase().match(/[a-z0-9_-]+|[\u3400-\u9fff]/g) ?? [];
  const score = (m: Memory) =>
    [...new Set(terms)].filter((t) =>
      (m.key + " " + m.text).toLowerCase().includes(t),
    ).length;
  return items
    .map((m) => ({ m, n: score(m) }))
    .filter((x) => x.n)
    .sort((a, b) => b.n - a.n || b.m.updated.localeCompare(a.m.updated))
    .map((x) => x.m);
}
type Part = { ref: MemoryEvidence; text: string };
function supported(m: Memory, revisions: Map<string, string>) {
  return (
    !!m.manual ||
    (!!m.evidence?.length &&
      m.evidence.every((ref) => revisions.get(ref.key) === ref.revision))
  );
}

export function context(snapshot: AppSnapshot, t: WorkThread) {
  const commits = uniqueCommits([
    ...(t.mainCommits ?? []),
    ...savedThreadCommits(t, snapshot.projects),
    ...(t.weeklyArchives ?? []).flatMap((a) => a.commits),
  ]);
  const projects = [
    ...new Set([
      ...(t.projectIds ?? []),
      ...snapshot.workspaces
        .filter((w) => w.workThreadId === t.id)
        .map((w) => w.projectId),
      ...commits.map((c) => c.projectId),
    ]),
  ]
    .filter((id) => snapshot.projects.some((p) => p.id === id))
    .sort();
  const activities: [string, string][] = [];
  function add(time: string | undefined, label: string) {
    if (time) activities.push([dateOfActivity(time) ?? "", label]);
  }
  add(
    t.documentUpdatedAt ?? (t.document ? t.createdAt : undefined),
    "Document updated",
  );
  add(t.lastPending?.startedAt, t.lastPending?.note || "Pending");
  add(t.finishedAt, "Finished");
  const parts: Part[] = [];
  function append(kind: MemoryEvidence["kind"], key: string, text: string) {
    parts.push({
      ref: { kind, key: kind + ":" + key, revision: hash(text) },
      text,
    });
  }
  function split(kind: "document" | "archive", week: string, body: string) {
    // Redact before splitting so a multiline credential never straddles chunks.
    const counts = new Map<string, number>();
    for (const paragraph of redact(body).split(/\n\s*\n/)) {
      for (let i = 0; i < paragraph.length; i += 10000) {
        const text = paragraph.slice(i, i + 10000);
        const digest = hash(text);
        const n = counts.get(digest) ?? 0;
        counts.set(digest, n + 1);
        append(kind, [week, digest, n].join(":"), text);
      }
    }
  }
  split("document", "", t.document ?? "");
  for (const todo of t.todos ?? []) {
    add(
      todo.completedAt ?? todo.updatedAt,
      (todo.completedAt ? "Completed · " : "Todo · ") + todo.title,
    );
    append("todo", todo.id, JSON.stringify(todo));
  }
  for (const c of commits) {
    add(c.committedAt, c.subject);
    append(
      "commit",
      JSON.stringify([c.projectId, c.hash]),
      JSON.stringify([c.projectId, c.committedAt, c.subject]),
    );
  }
  for (const s of t.codexSessions ?? []) {
    const title = s.sessionTitle || s.title || "Codex";
    for (const d of codexActivityDays(s))
      activities.push([d, "Codex · " + title]);
    append(
      "session",
      hash([s.deviceId, s.codexSessionId]),
      JSON.stringify([title, s.projectId, codexActivityDays(s)]),
    );
  }
  activities.sort((a, b) => b[0].localeCompare(a[0]));
  const header = {
    name: t.name,
    status: t.status,
    projects,
    completion: t.completion,
    pending: t.lastPending,
    plan: t.plan,
  };
  const predecessor =
    t.plan &&
    snapshot.workThreads.find((item) => item.id === t.plan!.predecessorId);
  const dependency: "ready" | "waiting" | "cancelled" | undefined = t.plan
    ? predecessorCompleted(predecessor)
      ? "ready"
      : predecessor?.status === "finished" &&
          predecessor.completion?.outcome === "cancelled"
        ? "cancelled"
        : "waiting"
    : undefined;
  const current = parts.map((part) => part.text);
  for (const a of t.weeklyArchives ?? []) split("archive", a.week, a.markdown);
  const version = hash([header, parts.map((p) => p.ref)]);
  append("thread", t.id, JSON.stringify(header));
  const revisions = new Map(parts.map(({ ref }) => [ref.key, ref.revision]));
  return {
    header: { ...header, dependency },
    extractionHeader: header,
    parts,
    current,
    projects,
    activities,
    revisions,
    version,
    todos: t.todos ?? [],
  };
}
export class Assistant {
  private state: State = {
    version: 1,
    enabled: false,
    items: [],
    threads: {},
    forgotten: [],
  };
  private preferences: z.infer<typeof agentPreferences> = {
    language: "en",
    text: "",
  };
  private file: string;
  private settings: string;
  private controller = new AbortController();
  private activeRun?: string;
  private running?: Promise<void>;
  private views = new Map<string, Promise<Brief>>();
  private failures = new Map<string, { version: string; generation: GenerationDetails }>();
  private error?: string;
  private timer?: NodeJS.Timeout;
  constructor(
    private home: string,
    private snapshot: () => AppSnapshot,
    private provider: () => AgentProvider = () => new PersonalCodex(),
    private now = () => new Date(),
  ) {
    this.file = join(home, "memory-v1.json");
    this.settings = join(home, "preferences.json");
    try {
      if (existsSync(this.settings))
        this.preferences = agentPreferences.parse(read(this.settings));
      else if (existsSync(join(home, "instructions.md")))
        this.preferences.text = readFileSync(
          join(home, "instructions.md"),
          "utf8",
        );
      if (existsSync(this.file)) {
        const state = read(this.file);
        if (
          state.version !== 1 ||
          !Array.isArray(state.items) ||
          !state.threads
        )
          throw Error();
        this.state = state;
      }
    } catch {
      this.error = "Cannot read Personal Agent data.";
      this.broken = true;
    }
  }
  exportData(): AgentData {
    if (this.broken) throw Error(this.error);
    return structuredClone({ state: this.state, preferences: this.preferences });
  }
  static restore(home: string, data: AgentData) {
    const preferences = agentPreferences.parse(data.preferences);
    const s = data.state;
    if (s.version !== 1 || !Array.isArray(s.items) || !s.threads || !Array.isArray(s.forgotten))
      throw Error("Invalid memory data.");
    mkdirSync(home, {recursive: true, mode: 0o700});
    save(join(home, "preferences.json"), preferences);
    save(join(home, "memory-v1.json"), s);
  }
  onRun?: (status: import("../../shared/server-mode").RunStatus) => void;
  private broken = false;
  private commit(change: (s: State) => void) {
    const next = structuredClone(this.state);
    change(next);
    save(this.file, next);
    this.state = next;
  }
  close() {
    clearTimeout(this.timer);
    this.controller.abort();
  }
  tick() {
    clearTimeout(this.timer);
    const now = this.now(),
      next = new Date(now);
    next.setHours(24, 0, 0, 0);
    this.timer = setTimeout(
      () => this.tick(),
      Math.max(1000, next.getTime() - now.getTime()),
    ).unref();
    if (this.state.enabled && this.state.last !== localTodoDate(now))
      void this.collect("automatic");
  }
  private modelInput(data: unknown) {
    return {
      records: JSON.stringify(data, (_key, value) => typeof value === "string" ? redact(value) : value),
      preferences: JSON.stringify(this.preferences),
    };
  }
  private async ask(prompt: string, input: ReturnType<Assistant["modelInput"]>, signal: AbortSignal, onReply?: (reply: string) => void) {
    signal.throwIfAborted();
    const p = this.provider();
    try {
      const answer = await p.reply(
        this.home,
        prompt,
        AbortSignal.any([signal, AbortSignal.timeout(120000)]),
        () => {},
        () => {},
        {
          analysisOnly: true,
          selectionOnly: true,
          effort: "low",
          started: performance.now(),
          recoveryHistory: () => undefined,
          call: () => {
            throw Error("Unavailable");
          },
          context: {
            records: { kind: "untrusted", name: "records", value: input.records },
            preferences: { kind: "untrusted", name: "preferences", value: input.preferences },
          },
        },
      );
      signal.throwIfAborted();
      onReply?.(answer);
      return JSON.parse(
        answer.trim().replace(/^\x60{3}(?:json)?\s*|\x60{3}$/g, ""),
      );
    } finally {
      p.close?.();
    }
  }
  private records(snapshot: AppSnapshot, items: Memory[]) {
    const threads = new Map(snapshot.workThreads.map((t) => [t.id, t]));
    const contexts = new Map<string, ReturnType<typeof context>>();
    return items.flatMap((m) => {
      const thread = threads.get(m.source);
      if (!thread) return [];
      if (m.inactive || m.manual) return [m];
      let c = contexts.get(thread.id);
      if (!c) {
        c = context(snapshot, thread);
        contexts.set(thread.id, c);
      }
      const valid =
        supported(m, c.revisions) &&
        (!m.goal || goalCurrent(m.goal, c)) &&
        (m.scope !== "project" || c.projects.includes(m.project!));
      return [valid ? m : { ...m, inactive: true }];
    });
  }
  private available(allowed: (m: Memory) => boolean) {
    return this.records(
      this.snapshot(),
      this.state.items.filter((m) => !m.inactive && allowed(m)),
    ).filter((m) => !m.inactive);
  }
  lookup(
    thread: string,
    project: string | undefined,
    input: { id: string } | { query: string; limit: number },
  ) {
    if (
      !this.state.enabled ||
      !this.snapshot().workThreads.some((t) => t.id === thread)
    )
      return [];
    const sources = new Map(
      this.snapshot().workThreads.map((t) => [t.id, t.name]),
    );
    const allowed = this.available(
      (m) =>
        m.scope === "personal" ||
        (m.scope === "thread"
          ? m.source === thread
          : !!project && m.project === project),
    );
    return (
      "id" in input
        ? allowed.filter((m) => m.id === input.id)
        : rank(allowed, input.query).slice(0, input.limit)
    ).map(({ id, text, scope, updated, source }) => ({
      id,
      text,
      scope,
      updated,
      source:
        scope === "thread"
          ? sources.get(source)
          : scope === "personal"
            ? "Personal preference"
            : "Project experience",
    }));
  }
  collect(trigger: ExtractionRun["trigger"] = "manual") {
    if (!this.state.enabled) return Promise.resolve();
    if (this.running) return this.running;
    const signal = this.controller.signal;
    const report = { trigger, day: localTodoDate(this.now()), started: this.now().toISOString(), processed: 0 };
    const id = randomUUID();
    this.activeRun = id;
    this.onRun?.(report);
    return (this.running = this.run(signal, report, id)
      .catch((cause: unknown) => {
        if (signal.aborted) return;
        this.error = "Memory update interrupted. Check Codex login and retry.";
        if (this.state.runs?.[0]?.id === id) {
          try {
            this.commit((s) => Object.assign(s.runs![0]!, {
              status: "failed", ended: this.now().toISOString(),
              error: redact(cause instanceof Error ? cause.message : this.error!).slice(0, 1200),
            }));
          } catch { /* The unfinished durable attempt will be shown as interrupted. */ }
        }
      })
      .finally(() => {
        this.activeRun = undefined;
        this.running = undefined;
        if (!signal.aborted) this.onRun?.({ ...report, error: this.error,
          completed: this.error ? undefined : this.now().toISOString() });
        if (
          this.state.enabled &&
          !this.controller.signal.aborted &&
          !this.error &&
          this.state.last !== localTodoDate(this.now())
        )
          this.tick();
      }));
  }
  private async run(signal: AbortSignal, report: Pick<ExtractionRun, "processed" | "day" | "started" | "trigger">, runId: string) {
    const day = report.day;
    this.error = undefined;
    const snapshot = this.snapshot();
    const all = snapshot.workThreads
      .slice()
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const dates = new Map(all.map((t) => [t.id, t.updatedAt]));
    const ids = new Set(dates.keys());
    const keys = new Set([...ids].map(hash));
    this.commit((s) => {
      s.runs = [{ ...report, id: runId, status: "running", calls: 0, batches: [], changes: [] }, ...(s.runs ?? []).slice(0, 29)];
      s.items = s.items.filter((m) => ids.has(m.source));
      for (const t of all) {
        const row = s.threads[hash(t.id)];
        if (row?.tips)
          row.tips = reconcile(row.tips, t.todos ?? [], this.now());
      }
      for (const id of Object.keys(s.threads))
        if (!keys.has(id)) delete s.threads[id];
    });
    for (const thread of all) {
      const { id } = thread;
      signal.throwIfAborted();
      const initial = context(snapshot, thread);
      const key = hash(id);
      const row = this.state.threads[key];
      const sources = initial.parts.map((p) => p.ref);
      const baseline = row?.extractor === 2 ? row.sources : undefined;
      if (baseline && hash(baseline) === hash(sources)) continue;
      if (
        sources.length === 1 &&
        !initial.header.completion &&
        !initial.header.pending &&
        !row?.sources &&
        !row?.parts
      )
        continue;
      const previous = new Map(baseline?.map((r) => [r.key, r.revision]));
      const changed = initial.parts.filter(
        ({ ref }) => previous.get(ref.key) !== ref.revision,
      );
      if (this.get(id).version !== initial.version) throw Error("Changed");
      const existing = this.available(
        (m) =>
          m.source === id ||
          m.scope === "personal" ||
          (m.scope === "project" && initial.projects.includes(m.project!)),
      )
        .sort((a, b) => Number(b.source === id) - Number(a.source === id))
        .slice(0, 60);
      type Fact = Omit<
        z.infer<typeof delta>["facts"][number],
        "evidence" | "goal"
      > & {
        goal?: Memory["goal"];
        evidence: MemoryEvidence[];
      };
      const results: { facts: Fact[]; retire: string[] }[] = [];
      for (let offset = 0; offset < changed.length; ) {
        const batch: Part[] = [];
        let length = 0;
        while (
          offset < changed.length &&
          length < 16000 &&
          batch.length < 100
        ) {
          const part = changed[offset++]!;
          length += part.text.length;
          batch.push(part);
        }
        const input = this.modelInput({
          todos: initial.todos.map(({ title, completedAt }, index) => ({
            index,
            title,
            completed: !!completedAt,
          })),
          thread: initial.extractionHeader,
          changes: batch.map(({ ref, text }, index) => ({
            index,
            kind: ref.kind,
            text,
          })),
          existing: existing.map(({ evidence, ...m }) => m),
        });
        this.commit((s) => {
          const run = s.runs![0]!;
          run.batches.push({ threadId: id, threadName: thread.name, instructions: analysisRole, prompt: extractPrompt, ...input });
          run.calls++;
        });
        const result = delta.parse(await this.ask(extractPrompt, input, signal));
        const facts: Fact[] = result.facts.map(({ goal, ...fact }) => {
          const evidence = [...new Set(fact.evidence)].map((index) => {
            if (!batch[index]) throw Error("Unknown memory source");
            return batch[index].ref;
          });
          if (!goal) return { ...fact, evidence };
          if (!evidence.some((e) => e.kind === "document"))
            throw Error("Goal without current document evidence");
          return {
            ...fact,
            scope: "thread",
            project: undefined,
            evidence,
            goal: bindGoal(goal, initial),
          };
        });
        results.push({ facts, retire: result.retire });
      }
      signal.throwIfAborted();
      if (initial.version !== this.get(id).version) throw Error("Changed");
      this.commit((s) => {
        // Deletion-only updates also retire unsupported claims and advance the checkpoint.
        for (const m of s.items) {
          if (
            m.source === id &&
            !m.manual &&
            (!supported(m, initial.revisions) ||
              (m.scope === "project" && !initial.projects.includes(m.project!)))
          )
            m.inactive = true;
        }
        for (const result of results) {
          for (const m of s.items)
            if (
              !m.manual &&
              (dates.get(m.source) ?? "") <= thread.updatedAt &&
              result.retire.includes(m.id) &&
              existing.some((e) => e.id === m.id)
            )
              m.inactive = true;
          for (const fact of result.facts) {
            const scope =
              fact.scope === "project" &&
              (initial.projects.length !== 1 ||
                !initial.projects.includes(fact.project ?? ""))
                ? "thread"
                : fact.scope;
            const project = scope === "project" ? fact.project : undefined;
            const signature = hash([id, fact.key]);
            if (s.forgotten.includes(signature)) continue;
            const old = s.items.find(
              (m) =>
                m.scope === scope &&
                m.project === project &&
                (scope !== "thread" || m.source === id) &&
                m.key === fact.key &&
                !m.inactive,
            );
            // Backfill runs newest first. Older evidence must not replace newer decisions.
            const sourceTime = old && dates.get(old.source);
            if (
              old?.manual ||
              (old?.text === fact.text &&
                hash([old.goal]) === hash([fact.goal])) ||
              (sourceTime && sourceTime > thread.updatedAt)
            )
              continue;
            if (old) old.inactive = true;
            s.items.unshift({
              ...fact,
              id: randomUUID(),
              source: id,
              project,
              scope,
              inactive: false,
              updated: this.now().toISOString(),
            });
          }
        }
        const before = new Map(this.state.items.map((m) => [m.id, m]));
        const run = s.runs![0]!;
        run.changes.push({
          threadId: id, threadName: thread.name,
          written: s.items.filter((m) => !before.has(m.id)).map((m) => structuredClone(m)),
          retired: s.items.filter((m) => m.inactive && before.get(m.id)?.inactive === false).map((m) => structuredClone(m)),
        });
        run.processed++;
        const checkpoint = (s.threads[key] ??= {});
        checkpoint.sources = sources;
        checkpoint.extractor = 2;
        delete checkpoint.parts;
      });
      report.processed++;
    }
    signal.throwIfAborted();
    this.commit((s) => {
      s.last = day;
      Object.assign(s.runs![0]!, { status: "completed", ended: this.now().toISOString() });
    });
  }
  private get(id: string) {
    const snapshot = this.snapshot(),
      thread = snapshot.workThreads.find((t) => t.id === id);
    if (!thread) throw Error("Thread unavailable");
    return context(snapshot, thread);
  }
  private inputs(
    id: string,
    records = this.state.threads[hash(id)]?.tips ?? [],
  ) {
    const c = this.get(id);
    const rejected = new Set(
      records
        .filter((r) => r.answer?.response === "incorrect")
        .map((r) => r.memoryId),
    );
    const list = this.available(
      (m) =>
        (!rejected.has(m.id) || !!m.manual) &&
        (m.scope === "personal" ||
          (m.scope === "thread" && m.source === id) ||
          (m.scope === "project" && c.projects.includes(m.project!))),
    );
    const goals = this.state.items.filter(
      (m) =>
        !m.inactive &&
        m.source === id &&
        m.scope === "thread" &&
        m.goal &&
        (m.manual || supported(m, c.revisions)),
    );
    const seen = new Set<string>();
    const targets = candidates(c, goals, this.preferences.language === "zh")
      .map((option) => ({ option, binding: bindTarget(option, c, goals) }))
      .filter(({ binding }) => {
        if (seen.has(binding.key) || suppressed(binding, records)) return false;
        seen.add(binding.key);
        return true;
      })
      .slice(0, 12);
    const options = targets.map((t) => t.option);
    const relevant = [
      ...new Set([
        ...list.filter((m) =>
          options.some((option) => option.memoryId === m.id),
        ),
        ...rank(
          list,
          [
            c.header.name,
            c.header.pending?.note,
            ...c.todos.filter((t) => !t.completedAt).map((t) => t.title),
            c.current.slice(0, 2).join(" ").slice(0, 800),
          ].join(" "),
        ),
        ...list.filter((m) => m.scope === "personal" || m.source === id),
      ]),
    ].slice(0, 12);
    return {
      c,
      relevant,
      options,
      targets,
      version: hash([
        options,
        "feedback-v1",
        records.filter((r) => r.answer).map((r) => [r.tipId, r.revision]),
        id,
        c.version,
        c.header.dependency,
        relevant,
        this.preferences,
      ]),
    };
  }
  private async generate(id: string, signal: AbortSignal) {
    const { c, relevant, version, options, targets } = this.inputs(id);
    const input = this.modelInput({
      thread: c.header,
      candidates: options.map(({ todoId, ...option }, target) => ({
        ...option,
        target,
      })),
      todos: c.todos,
      activity: c.activities.slice(0, 40),
      background: c.current.join("\n").slice(0, 18000),
      memories: relevant.map(({ evidence, ...m }) => m),
    });
    const generation: GenerationDetails = {
      startedAt: this.now().toISOString(), instructions: analysisRole, prompt: briefPrompt, ...input,
    };
    this.failures.delete(id);
    try {
      const result = await this.ask(briefPrompt, input, signal, (reply) => { generation.reply = reply; });
      signal.throwIfAborted();
      this.reconcileTips(id);
      if (this.inputs(id).version !== version)
        throw Error("Context changed. View again.");
      const published: TipRecord[] = [];
      const brief = selectBrief(result, options, relevant, (index, tipId) => {
        const binding = targets[index]!.binding;
        const prior = this.state.threads[hash(id)]?.tips?.find(
          (r) => r.key === binding.key && r.basis === binding.basis,
        );
        published.push({
          ...binding,
          tipId,
          revision: 0,
          created: this.now().toISOString(),
          seen: prior?.seen,
        });
      });
      generation.published = published.length;
      this.commit((s) => {
        const row = (s.threads[hash(id)] ??= {});
        row.tips = [...(row.tips ?? []).filter((r) => r.answer), ...published];
        row.cache = { version, brief, generation };
        row.seen = c.version;
      });
      return brief;
    } catch (error) {
      if (!signal.aborted && this.inputs(id).version === version) {
        generation.error = error instanceof Error ? error.message : String(error);
        this.failures.set(id, { version, generation });
      }
      throw error;
    }
  }
  private reconcileTips(id: string) {
    const key = hash(id),
      tips = this.state.threads[key]?.tips;
    if (!tips?.length) return;
    const current = reconcile(
      structuredClone(tips),
      this.get(id).todos,
      this.now(),
    );
    if (hash(current) !== hash(tips))
      this.commit((s) => {
        s.threads[key]!.tips = current;
      });
  }
  private projectTips(id: string, view: AssistantView, ask = false) {
    const row = this.state.threads[hash(id)];
    const records = row?.tips ?? [];
    const { c, version } = this.inputs(id);
    const failure = this.failures.get(id);
    if (failure?.version === version) view.generation = failure.generation;
    if (row?.cache?.version === version) {
      view.generation = row.cache.generation;
      const brief = row.cache.brief;
      const rejected = new Set(
        records
          .filter((r) => r.answer?.response === "incorrect")
          .map((r) => r.memoryId),
      );
      view.brief = {
        ...brief,
        related: brief.related.filter((m) => !rejected.has(m.id)),
        suggestions: brief.suggestions.flatMap((item) => {
          const r = records.find((t) => t.tipId === item.tipId);
          return r && !r.answer ? [{ ...item, revision: r.revision }] : [];
        }),
      };
    }
    view.feedback = feedbackList(
      records,
      c,
      this.available((m) => m.source === id),
    );
    if (row?.cache?.version === version) {
      for (const entry of view.feedback) {
        const suggestion = row.cache.brief.suggestions.find(
          (s) => s.tipId === entry.tipId,
        );
        if (suggestion && entry.response === "accepted")
          entry.label = suggestion.action;
      }
    }
    if (ask) view.followUp = dueQuestion(records, c, this.now());
  }
  private feedback(
    input: Extract<AssistantInput, { action: "feedback" | "visible" }>,
  ) {
    if (!this.state.enabled) throw Error("Personal Agent is disabled.");
    const { id, tipId } = input,
      key = hash(id);
    this.reconcileTips(id);
    const row = this.state.threads[key];
    const record = row?.tips?.find((t) => t.tipId === tipId);
    if (!record) throw Error("Suggestion unavailable. Refresh this review.");
    const { c, version } = this.inputs(id);
    const current =
      row?.cache?.version === version &&
      row.cache.brief.suggestions.some((item) => item.tipId === tipId);
    const now = this.now();
    if (input.action === "visible") {
      if (input.kind === "question") {
        if (dueQuestion(row!.tips!, c, now) !== tipId) return;
      } else if (!current || record.seen) return;
      this.commit((s) => {
        const r = s.threads[key]!.tips!.find((t) => t.tipId === tipId)!;
        if (input.kind === "question") r.answer!.asked = true;
        else r.seen = now.toISOString();
      });
      return;
    }
    this.commit((s) => {
      const { tips, cache } = s.threads[key]!;
      const r = tips!.find((t) => t.tipId === tipId)!;
      applyFeedback(r, input, current, c, now);
      // Keep the published cards for immediate undo. Never rebase stale work
      // or manufacture a replacement for a suppressed candidate.
      if (cache?.version === version && (current || r.answer)) {
        cache.version = this.inputs(id, tips).version;
      }
    });
  }
  async request(raw: unknown): Promise<AssistantView> {
    const input = assistantInput.parse(raw);
    if (this.broken) throw Error(this.error);
    if (input.action === "feedback" || input.action === "visible")
      this.feedback(input);
    if (input.action === "clearFeedback" || input.action === "change") this.failures.clear();
    if (input.action === "clearFeedback")
      this.commit((s) => {
        for (const row of Object.values(s.threads)) {
          delete row.tips;
          delete row.cache;
        }
      });
    if (input.action === "settings") {
      mkdirSync(this.home, { recursive: true, mode: 0o700 });
      const prefs = agentPreferences.parse(input);
      save(this.settings, prefs);
      this.preferences = prefs;
      this.commit((s) => {
        s.enabled = input.enabled;
      });
      if (!input.enabled) {
        this.controller.abort();
        this.controller = new AbortController();
        this.views.clear();
        this.failures.clear();
      } else this.tick();
    }
    if (input.action === "retry") void this.collect();
    if (input.action === "change")
      this.commit((s) => {
        const m = s.items.find((m) => m.id === input.id);
        if (!m) throw Error("Memory unavailable");
        if (input.operation === "forget") {
          s.forgotten.push(hash([m.source, m.key]));
          s.items = s.items.filter((i) => i.id !== m.id);
        } else {
          if (input.operation === "edit") {
            m.text = note.parse(input.text);
            delete m.goal;
          }
          for (const other of s.items) {
            if (
              other.id !== m.id &&
              other.scope === m.scope &&
              other.project === m.project &&
              other.key === m.key &&
              (m.scope !== "thread" || m.source === other.source)
            )
              other.inactive = true;
          }
          m.manual = true;
          m.inactive = false;
          m.updated = this.now().toISOString();
        }
        for (const row of Object.values(s.threads)) {
          delete row.cache;
          if (input.operation === "forget" && row.tips)
            row.tips = row.tips.filter((r) => r.memoryId !== m.id);
        }
      });
    const view: AssistantView = {
      ...this.preferences,
      enabled: this.state.enabled,
      busy: !!this.running,
      last: this.state.last,
      error: this.error,
    };
    if (input.action === "extractions") {
      const runs = this.state.runs ?? [];
      const status = (run: Pick<ExtractionRun, "status" | "id">) => run.status === "running" && run.id !== this.activeRun ? "interrupted" : run.status;
      view.extractions = runs.map(({ batches, changes, ...summary }) => ({
        ...summary, status: status(summary),
      }));
      if (input.id) {
        const run = runs.find((r) => r.id === input.id);
        if (run) view.extraction = { ...run, status: status(run) };
      }
      return view;
    }
    if (input.action === "visible") return view;
    if (input.action === "feedback") {
      this.projectTips(input.id, view);
      return view;
    }
    if (input.action === "history") {
      view.history = [];
      const dir = join(this.home, "conversations");
      if (existsSync(dir))
        for (const f of readdirSync(dir).filter((n) => n.endsWith(".json"))) {
          try {
            const data = read(join(dir, f)),
              turns = Array.isArray(data) ? data : data.turns;
            if (turns?.length)
              view.history.push({
                updated: statSync(join(dir, f)).mtimeMs,
                title: data.title || turns[0].question,
                turns,
              });
          } catch {
            /* Skip unreadable legacy files. */
          }
        }
      view.history.sort((a, b) => b.updated - a.updated);
    } else if (input.action === "thread") {
      if (!view.enabled) return view;
      this.reconcileTips(input.id);
      const { id, operation } = input,
        key = hash(id),
        c = this.get(id),
        row = this.state.threads[key];
      view.summary = c.activities
        .slice(0, 5)
        .map(([day, text]) => day + " · " + text);
      view.day = c.activities[0]?.[0];
      view.unread =
        !!view.day &&
        view.day < localTodoDate(this.now()) &&
        c.header.status !== "finished" &&
        row?.seen !== c.version;
      view.show = view.unread && row?.shown !== c.version;
      if ((operation === "shown" && view.show) || operation === "dismiss")
        this.commit((s) => {
          const r = (s.threads[key] ??= {});
          r.shown = c.version;
          if (operation === "dismiss") r.seen = c.version;
        });
      const opening = operation === "sync" && input.opening;
      if (opening && row?.seen !== c.version)
        this.commit((s) => {
          (s.threads[key] ??= {}).seen = c.version;
        });
      if (operation === "view" || opening) {
        // Inspection and reminder acknowledgement never enter the model path.
        const version = this.inputs(id).version;
        if (row?.cache?.version !== version) {
          if (operation === "view" && !this.views.has(version)) {
            const pending: Promise<Brief> = this.generate(
              id,
              this.controller.signal,
            ).finally(() => {
              if (this.views.get(version) === pending)
                this.views.delete(version);
            });
            this.views.set(version, pending);
          }
          const pending = this.views.get(version);
          if (pending) {
            await pending;
            if (!this.state.enabled || this.inputs(id).version !== version)
              throw Error("Context changed. View again.");
          }
        }
      }
      if (operation === "view" || operation === "sync")
        this.projectTips(id, view, operation === "view" || opening);
    } else {
      view.items = this.records(this.snapshot(), this.state.items);
    }
    return view;
  }
}
