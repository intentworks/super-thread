import { z } from "zod";
import { createPlannedWorkThreadsSchema, plannedThreadBatchLimits, type AgentThreadChange, type CreatedPlannedWorkThread } from "../../shared/contract";
import type { AppSnapshot, SaveWorkThreadDocumentResult, WorkThread, WorkThreadDocumentVersion } from "../../shared/domain";
import { waitingThreads } from "../../shared/work-thread-plan";
import type { DocumentEdit } from "./thread-content-service";
import { canonicalName, requireWorkThread } from "./records";

export interface WorkToolBackend {
  read(threadId: string): WorkThreadDocumentVersion & { name: string };
  edit(threadId: string, baseRevision: number, edit: DocumentEdit, authorized: () => boolean): Promise<SaveWorkThreadDocumentResult>;
  listWorkThreads(afterId?: string): WorkThread[];
  createPlannedThreads(scope: CodexWorkThreadScope, input: unknown, authorized: () => boolean): Promise<CreatedPlannedWorkThread[]>;
}

export type CodexWorkThreadScope = { workThreadId: string } | { workspaceId: string };

export const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const revision = z.number().int().nonnegative().safe();
const readArgs = z.object({ offset: z.number().int().nonnegative().max(2_000_000).default(0), revision: revision.optional() }).strict();
const markdown = z.string().max(65_536);
const documentEdit = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("append"), markdown: markdown.min(1) }).strict(),
    z.object({ kind: z.literal("replace"), original: markdown.min(1), markdown }).strict()
  ]);
const updateArgs = z.object({ baseRevision: revision, edit: documentEdit }).strict();

export function batchSchema(terminal: boolean) {
  return {
    type: "object", required: ["threads"], additionalProperties: false,
    properties: {
      threads: {
        type: "array", minItems: 1, maxItems: plannedThreadBatchLimits.threads,
        items: {
          type: "object", required: ["key", "name", "content"], additionalProperties: false,
          properties: {
            key: { type: "string", pattern: plannedThreadBatchLimits.keyPattern, description: "Unique batch key. The value 'current' is reserved." },
            name: { type: "string", minLength: 1, maxLength: 80, description: "Unique Work Thread name." },
            content: { type: "string", minLength: 1, maxLength: plannedThreadBatchLimits.content, description: "A short user-facing Markdown guide with the goal and a concrete finish point. Omit implementation details." },
            predecessor: { type: "string", pattern: plannedThreadBatchLimits.keyPattern, description: terminal ? "An earlier batch key or 'current'. Omit for a standalone plan." : "An earlier batch key." },
            ...(terminal ? { activation: { type: "string", enum: ["manual", "automatic"], description: "Applies when there is a predecessor. Defaults to manual." } } : {}),
            todos: {
              type: "array", maxItems: plannedThreadBatchLimits.todos, description: "Include only when the user explicitly requests native Todos.",
              items: {
                type: "object", required: ["title"], additionalProperties: false,
                properties: {
                  title: { type: "string", minLength: 1, maxLength: 500 },
                  date: { type: "string", format: "date", description: "Optional due date (YYYY-MM-DD)." }
                }
              }
            }
          }
        }
      }
    }
  };
}

export function toolError(error: unknown) {
  return error instanceof z.ZodError ? "Invalid SuperThread tool arguments."
    : error instanceof Error ? error.message : "SuperThread operation failed.";
}

const clip = (value: string, length: number) => value.slice(0, length).replace(/[\uD800-\uDBFF]$/, "");

function documentPage(doc: WorkThreadDocumentVersion & { name: string }, args: z.infer<typeof readArgs>, size: number) {
  const { name, content, revision } = doc;
  if (args.revision !== undefined && args.revision !== revision) return { status: "conflict", revision };
  const markdown = clip(content.slice(args.offset), size);
  const end = args.offset + markdown.length;
  return { name, markdown, revision, nextOffset: end < content.length ? end : null };
}

export function readTaskContext(thread: WorkThread, name: string, raw: unknown) {
  const { id: workThreadId, name: threadName, status } = thread;
  const identity = { workThreadId, name: threadName };
  if (name === "get_current_work_thread") {
    z.object({}).strict().parse(raw);
    return { ...identity, status };
  }
  if (name === "read_document") {
    const page = documentPage({ name: threadName, content: thread.document ?? "", revision: thread.documentRevision ?? 0 },
      readArgs.parse(raw), 12_000);
    return { workThreadId, ...page };
  }
  if (name === "list_todos") {
    const { state, offset, limit } = z.object({
      state: z.enum(todoStates).default("all"),
      offset: z.number().int().nonnegative().safe().default(0),
      limit: z.number().int().min(1).max(50).default(20),
    }).strict().parse(raw);
    const items = (thread.todos ?? []).filter(t => state === "all" || !!t.completedAt === (state === "completed"));
    const todos = items.slice(offset, offset + limit).map(({ id, title, date, completedAt }) =>
      ({ id, title, date, done: !!completedAt, completedAt }));
    const end = offset + todos.length;
    return { ...identity, todos, total: items.length, nextOffset: end < items.length ? end : null };
  }
  throw Error("Unknown task tool.");
}

function threadSummary({ id, name, status, plan }: WorkThread) {
  return { id, name, status, predecessorId: plan?.predecessorId ?? null };
}

export function parseProposal(raw: unknown) {
  const plan = createPlannedWorkThreadsSchema.parse(raw);
  const names = new Set<string>();
  for (const thread of plan.threads) {
    const name = canonicalName(thread.name);
    if (thread.activation || thread.predecessor === "current" || names.has(name)) {
      throw new Error("Use unique names, manual starts and earlier keys only.");
    }
    names.add(name);
  }
  return plan;
}

const id = { type: "string", maxLength: 160 };
const limit = { type: "integer", minimum: 1, maximum: 20 };
const statuses = ["active", "pending", "planned", "finished"] as const;
const todoStates = ["open", "completed", "all"] as const;
function query(name: string, description: string, properties: object, required = ["threadId"]) {
  return { type: "function", name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

const threadChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("update"), threadId, name: z.string().trim().min(1).max(80).optional(), edit: documentEdit.optional(), baseRevision: revision.optional() }).strict(),
  z.object({ kind: z.literal("delete"), threadId }).strict()
]);

export function proposeThreadChange(snapshot: AppSnapshot, raw: unknown): AgentThreadChange {
  const change = threadChange.parse(raw);
  const thread = requireWorkThread(snapshot, change.threadId);
  const common = { threadId: thread.id, threadName: thread.name, updatedAt: thread.updatedAt, baseRevision: thread.documentRevision ?? 0 };
  if (change.kind === "delete") {
    if (snapshot.workspaces.some(workspace => workspace.workThreadId === thread.id)) {
      throw new Error("Remove every workspace from this work thread before deleting it.");
    }
    const successors = waitingThreads(snapshot.workThreads, thread.id).map(({id, name}) => ({id, name}));
    if (successors.length && thread.status !== "planned") throw new Error("Unlink waiting work threads before deleting this thread.");
    return { ...common, kind: "delete", successors };
  }
  if (!change.name && !change.edit) throw new Error("Provide a new name or a document edit.");
  if (change.edit && change.baseRevision !== common.baseRevision) throw new Error("Read the current document revision before proposing an edit.");
  return { ...common, kind: "update", name: change.name, edit: change.edit };
}

export const agentTools = [
  query("search_work_threads", "Find threads by keyword or status. Returns IDs and names, newest first.",
    { query: { type: "string", maxLength: 128 }, status: { type: "string", enum: statuses }, limit }, []),
  query("get_work_thread", "Get one thread's status, dependency and notes.", { threadId: id }),
  query("read_document", "Read a saved document page. Pass its revision and nextOffset as offset for subsequent pages.",
    { threadId: id, offset: { type: "integer", minimum: 0 }, revision: { type: "integer", minimum: 0 } }),
  query("list_todos", "List open Todos by default. Omit threadId for standalone Todos.",
    { threadId: id, state: { type: "string", enum: todoStates }, limit }, []),
  query("get_progress", "Get Todo counts, recent commits and Codex session titles for one thread.", { threadId: id }),
  query("request_preview_confirmation", "Mark a summary for confirmation. Ask the user whether to draft a preview in your reply.", { includeTodos: { type: "boolean", description: "True only when the user explicitly asked to create native Todos." } }, []),
  { type: "function", name: "propose_work_threads", description: "Submit one preview only after the user approves drafting it. Creates nothing.",
    inputSchema: batchSchema(false) },
  query("propose_work_thread_change", "Preview a requested rename, Doc edit, or deletion. The user must apply it in SuperThread. Read the document first for Doc edits.",
    {
      threadId: id, kind: { type: "string", enum: ["update", "delete"] },
      name: { type: "string", maxLength: 80 }, baseRevision: { type: "integer", minimum: 0 },
      edit: { type: "object", required: ["kind", "markdown"], additionalProperties: false, properties: {
        kind: { type: "string", enum: ["append", "replace"] }, original: { type: "string", description: "Exact unique passage for a replacement." },
        markdown: { type: "string" }
      } }
    }, ["threadId", "kind"])
];

const target = z.object({ threadId }).strict();
const count = z.number().int().min(1).max(20).default(10);
const search = z.object({ query: z.string().trim().max(128).default(""), status: z.enum(statuses).optional(), limit: count }).strict();
const todos = z.object({ threadId: threadId.optional(), state: z.enum(todoStates).default("open"), limit: count }).strict();
const page = readArgs.extend({ threadId });

export function queryWork(snapshot: AppSnapshot, tool: string, raw: unknown) {
  if (tool === "search_work_threads") {
    const { query, status, limit } = search.parse(raw);
    const word = query.toLowerCase();
    const threads = snapshot.workThreads.filter(t => (!status || t.status === status) &&
      (!word || [t.name, t.document, t.lastPending?.note, t.completion?.note, ...t.todos?.map(x => x.title) ?? []]
        .some(field => field?.toLowerCase().includes(word))))
      .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt));
    return { total: threads.length, threads: threads.slice(0, limit).map(({id,name,status}) => ({id,name,status})) };
  }
  if (tool === "list_todos") {
    const { threadId, state, limit } = todos.parse(raw);
    const items = threadId ? requireWorkThread(snapshot, threadId).todos ?? [] : snapshot.standaloneTodos;
    const filtered = items.filter(t => state === "all" || !!t.completedAt === (state === "completed"));
    return { total: filtered.length, todos: filtered.slice(0, limit).map(({title,date,completedAt}) =>
      ({ title: clip(title, 500), date, done: !!completedAt })) };
  }
  if (tool === "read_document") {
    const args = page.parse(raw);
    const t = requireWorkThread(snapshot, args.threadId);
    return documentPage({ name: t.name, content: t.document ?? "", revision: t.documentRevision ?? 0 }, args, 4000);
  }
  const t = requireWorkThread(snapshot, target.parse(raw).threadId);
  if (tool === "get_work_thread") return { ...threadSummary(t), updatedAt: t.updatedAt,
    pending: t.lastPending && clip(t.lastPending.note, 800), completion: t.completion && clip(t.completion.note, 800) };
  if (tool === "get_progress") return { status: t.status, total: t.todos?.length ?? 0,
    completed: t.todos?.filter(x => x.completedAt).length ?? 0,
    commits: t.workspaceChanges?.slice(-4).flatMap(w => w.changes?.repository?.commits.slice(0, 5).map(c => clip(c.subject, 200)) ?? []),
    codex: t.codexSessions?.slice(-5).map(c => clip(c.sessionTitle ?? c.title ?? "", 200)) };
  throw new Error("Unknown tool");
}

// The transport supplies the authorized scope. Tool arguments cannot select a different document.
export async function callTerminalTool(backend: WorkToolBackend, scope: CodexWorkThreadScope,
  call: { name: string; arguments?: unknown }, authorized: () => boolean) {
  const workThreadId = "workThreadId" in scope ? scope.workThreadId : undefined;
  const outcome = (data: unknown, isError = false) => ({ data, isError });
  if (call.name === "read_document") {
    if (!workThreadId) throw new Error("This Workspace has no current Work Thread Document.");
    const args = readArgs.parse(call.arguments ?? {});
    const page = documentPage(backend.read(workThreadId), args, 12_000);
    return outcome(page, "status" in page);
  }
  if (call.name === "update_document") {
    if (!workThreadId) throw new Error("This Workspace has no current Work Thread Document.");
    const { baseRevision, edit } = updateArgs.parse(call.arguments);
    const { status, revision } = await backend.edit(workThreadId, baseRevision, edit, authorized);
    return outcome({ status, revision }, status === "conflict");
  }
  if (call.name === "list_work_threads") {
    const { afterId } = z.object({ afterId: threadId.optional() }).strict().parse(call.arguments ?? {});
    const pageSize = 25;
    const page = backend.listWorkThreads(afterId).slice(0, pageSize + 1);
    const threads = page.slice(0, pageSize).map(thread => ({
      ...threadSummary(thread),
      documentExcerpt: clip(thread.document ?? "", 800)
    }));
    return outcome({ currentWorkThreadId: workThreadId ?? null, threads, nextAfterId: page.length > pageSize ? threads.at(-1)?.id : null });
  }
  if (call.name === "create_work_threads") {
    try {
      const threads = await backend.createPlannedThreads(scope, call.arguments, authorized);
      return outcome({ threads });
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error;
      const issues = error.issues.slice(0, 10).map(({ path, message }) => ({ path, message }));
      return outcome({ error: "Invalid Work Thread batch arguments.", issues }, true);
    }
  }
  return undefined;
}
