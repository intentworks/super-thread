import { randomBytes, createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { plannedThreadBatchLimits, type CreatedPlannedWorkThread } from "../../shared/contract";
import type { SaveWorkThreadDocumentResult, WorkThread, WorkThreadDocumentVersion } from "../../shared/domain";

export type DocumentEdit =
  | { kind: "overwrite"; content: string }
  | { kind: "append"; markdown: string }
  | { kind: "replace"; original: string; markdown: string };

interface DocumentBackend {
  read(threadId: string): WorkThreadDocumentVersion & { name: string };
  edit(threadId: string, baseRevision: number, edit: DocumentEdit, authorized: () => boolean): Promise<SaveWorkThreadDocumentResult>;
  listWorkThreads(afterId?: string): WorkThread[];
  createPlannedThreads(scope: CodexWorkThreadScope, input: unknown, authorized: () => boolean): Promise<CreatedPlannedWorkThread[]>;
}

export type CodexWorkThreadScope = { workThreadId: string } | { workspaceId: string };

function sameScope(left: CodexWorkThreadScope, right: CodexWorkThreadScope): boolean {
  if ("workThreadId" in left) return "workThreadId" in right && left.workThreadId === right.workThreadId;
  return "workspaceId" in right && left.workspaceId === right.workspaceId;
}

export interface CodexDocumentTerminal {
  port: number;
  id: string;
  secret: string;
}

interface Grant {
  token: string;
  scope: CodexWorkThreadScope;
  holders: Set<string>;
  codexId?: string;
  resumeId?: string;
  preparedAt: number;
}

const threadId = z.string().regex(/^[A-Za-z0-9_-]{1,160}$/);
const opaque = z.string().regex(/^[a-f0-9]{64}$/);
const revision = z.number().int().nonnegative().safe();
const readArgs = z.object({ offset: z.number().int().nonnegative().max(2_000_000).default(0), revision: revision.optional() }).strict();
const markdown = z.string().max(65_536);
const updateArgs = z.object({
  baseRevision: revision,
  edit: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("append"), markdown: markdown.min(1) }).strict(),
    z.object({ kind: z.literal("replace"), original: markdown.min(1), markdown }).strict()
  ])
}).strict();
const prepare = z.object({ action: z.enum(["start", "resume", "fork"]), codexId: threadId.optional() }).strict();
const confirm = z.object({ action: z.literal("confirm"), token: opaque, codexId: threadId }).strict();

const tools = [
  {
    name: "read_document",
    description: "Read the saved Markdown of this SuperThread WorkThread when the user asks or the current task needs it. Use the returned revision for updates and for subsequent pages.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: "object", properties: { offset: { type: "integer", minimum: 0 }, revision: { type: "integer", minimum: 0 } }, additionalProperties: false }
  },
  {
    name: "list_work_threads",
    description: "List existing Active, Planned, and Pending Work Threads with names, IDs, dependencies and saved Doc excerpts. Before proposing work, use all pages to check for overlap, duplication, or conflicts with the user's OKR. Pass the returned nextAfterId to continue until it is null.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: { type: "object", additionalProperties: false, properties: {
      afterId: { type: "string", maxLength: 160 }
    } }
  },
  {
    name: "update_document",
    description: "Update the current SuperThread Document when the user requests it. Read it first. Append Markdown or replace one unique exact original passage. On conflict, reread before retrying.",
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    inputSchema: {
      type: "object", required: ["baseRevision", "edit"], additionalProperties: false,
      properties: { baseRevision: { type: "integer", minimum: 0 }, edit: { oneOf: [
        { type: "object", required: ["kind", "markdown"], additionalProperties: false, properties: { kind: { const: "append" }, markdown: { type: "string", minLength: 1, maxLength: 65_536 } } },
        { type: "object", required: ["kind", "original", "markdown"], additionalProperties: false, properties: { kind: { const: "replace" }, original: { type: "string", minLength: 1, maxLength: 65_536 }, markdown: { type: "string", maxLength: 65_536 } } }
      ] } }
    }
  },
  {
    name: "create_work_threads",
    description: [
      "Create one or more Planned Work Threads in SuperThread in a single batch.",
      "Use list_work_threads to check the plan against existing work before proposing it and again before saving. Use the user's OKR or a current Document they ask you to read. Ask about missing constraints that affect the plan.",
      "Give each thread an independently verifiable outcome, Markdown covering the goal, relevant key result, scope, deliverable and completion criteria, and actionable native TODOs.",
      "Show the full batch, including dependencies, activation modes, and any TODO dates, and wait for the user's approval of that plan in chat before calling this tool.",
      "By default the first thread can start independently and each later thread waits for the previous one in manual mode. Use 'current' only when the approved plan depends on the current Work Thread.",
      "The threads inherit the current Work Thread's checkout associations or the standalone Workspace's checkout. Creation leaves all threads Planned."
    ].join(" "),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object", required: ["threads"], additionalProperties: false,
      properties: {
        threads: {
          type: "array", minItems: 1, maxItems: plannedThreadBatchLimits.threads,
          items: {
            type: "object", required: ["key", "name", "content"], additionalProperties: false,
            properties: {
              key: { type: "string", pattern: plannedThreadBatchLimits.keyPattern, description: "Unique batch key. The value 'current' is reserved." },
              name: { type: "string", minLength: 1, maxLength: 80, description: "Unique Work Thread name." },
              content: { type: "string", minLength: 1, maxLength: plannedThreadBatchLimits.content, description: "Work Thread Doc in Markdown." },
              predecessor: { type: "string", pattern: plannedThreadBatchLimits.keyPattern, description: "An earlier batch key or 'current'. Omit for a standalone plan." },
              activation: { type: "string", enum: ["manual", "automatic"], description: "Applies when there is a predecessor. Defaults to manual." },
              todos: {
                type: "array", maxItems: plannedThreadBatchLimits.todos,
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
    }
  }
];

const randomToken = (): string => randomBytes(32).toString("hex");
const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const rpcSchema = z.object({
  jsonrpc: z.literal("2.0"), id: z.union([z.string(), z.number()]).optional(), method: z.string(), params: z.unknown().optional()
}).strict();
const MAX_REQUEST_BYTES = 1_048_576;
const MAX_PREPARED_AGE = 60_000;

function send(response: ServerResponse, status: number, body?: unknown): void {
  response.writeHead(status, { "Cache-Control": "no-store", ...(body === undefined ? {} : { "Content-Type": "application/json" }) });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

async function body(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_REQUEST_BYTES) {
      request.resume();
      throw new Error("Request too large.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export class CodexDocumentMcp {
  private readonly terminals = new Map<string, CodexDocumentTerminal & { scope: CodexWorkThreadScope }>();
  private readonly sessionByTerminalId = new Map<string, string>();
  private readonly grants = new Map<string, Grant>();
  private readonly conversations = new Map<string, Grant>();
  private readonly server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
    void this.handle(request, response).catch(() => {
      if (!response.headersSent) send(response, 400);
    });
  });
  port?: number;

  constructor(private readonly backend: DocumentBackend) {}

  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(0, "127.0.0.1", () => {
        this.server.off("error", reject);
        resolve();
      });
    });
    const address = this.server.address();
    if (address && typeof address !== "string") this.port = address.port;
    this.server.unref();
  }

  stop(): void {
    this.terminals.clear();
    this.sessionByTerminalId.clear();
    this.conversations.clear();
    this.grants.clear();
    this.port = undefined;
    this.server.close();
    this.server.closeAllConnections();
  }

  registerTerminal(sessionId: string, port: number, scope: CodexWorkThreadScope): CodexDocumentTerminal {
    this.closeTerminal(sessionId);
    const terminal = { id: randomToken(), secret: randomToken(), port };
    this.terminals.set(terminal.id, { ...terminal, scope });
    this.sessionByTerminalId.set(sessionId, terminal.id);
    return terminal;
  }

  closeTerminal(sessionId: string): void {
    const id = this.sessionByTerminalId.get(sessionId);
    if (!id) return;
    this.sessionByTerminalId.delete(sessionId);
    this.terminals.delete(id);
    for (const grant of this.grants.values()) {
      grant.holders.delete(id);
      if (!grant.codexId && !grant.holders.size) this.dropPreparedGrant(grant);
    }
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!/^127\.0\.0\.1:\d+$/.test(request.headers.host ?? "") || request.headers.origin !== undefined) {
      send(response, 403);
      return;
    }
    if (request.method !== "POST") { send(response, 405); return; }
    if (request.url === "/session") { await this.control(request, response); return; }
    if (request.url !== "/mcp") { send(response, 404); return; }
    const version = request.headers["mcp-protocol-version"];
    if (version !== undefined && (typeof version !== "string" || !protocolVersions.includes(version))) {
      send(response, 400);
      return;
    }
    const token = /^Bearer ([a-f0-9]{64})$/.exec(request.headers.authorization ?? "")?.[1];
    const grant = token && this.grants.get(token);
    if (!grant || !this.isActive(grant)) { send(response, 401); return; }
    const message = rpcSchema.parse(JSON.parse(await body(request)));
    if (message.id === undefined) { send(response, 202); return; }
    const result = await this.rpc(grant, message.method, message.params);
    send(response, 200, { jsonrpc: "2.0", id: message.id, ...result });
  }

  private isActive(grant: Grant): boolean {
    return grant.holders.size > 0 && (grant.codexId !== undefined || Date.now() - grant.preparedAt < MAX_PREPARED_AGE);
  }

  private dropPreparedGrant(grant: Grant): void {
    if (grant.resumeId && this.conversations.get(grant.resumeId) === grant) this.conversations.delete(grant.resumeId);
    this.grants.delete(grant.token);
  }

  private async control(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const id = String(request.headers["x-superthread-terminal"] ?? "");
    const terminal = this.terminals.get(id);
    const nonce = opaque.safeParse(request.headers["x-superthread-nonce"]);
    const proof = opaque.safeParse(request.headers["x-superthread-proof"]);
    if (!terminal || !nonce.success || !proof.success) { send(response, 401); return; }
    const raw = await body(request);
    const digest = createHmac("sha256", terminal.secret).update(nonce.data + "\n" + raw).digest();
    if (this.terminals.get(id) !== terminal || !timingSafeEqual(digest, Buffer.from(proof.data, "hex"))) {
      send(response, 401);
      return;
    }
    const result = this.controlAction(id, terminal.scope, JSON.parse(raw));
    const payload = JSON.stringify(result);
    response.setHeader("X-SuperThread-Proof", createHmac("sha256", terminal.secret).update(nonce.data + "\nresponse\n" + payload).digest("hex"));
    send(response, 200, result);
  }

  private controlAction(id: string, scope: CodexWorkThreadScope, input: unknown): { token?: string; error?: string } {
    const completion = confirm.safeParse(input);
    if (completion.success) {
      const { token, codexId } = completion.data;
      const grant = this.grants.get(token);
      const previous = this.conversations.get(codexId);
      const expected = grant?.codexId ?? grant?.resumeId;
      if (!grant || !grant.holders.has(id) || !this.isActive(grant) || (previous && previous !== grant) || (expected && expected !== codexId)) {
        return { error: "Document access could not be bound to the Codex session." };
      }
      grant.codexId = codexId;
      this.conversations.set(codexId, grant);
      return {};
    }
    const { action, codexId } = prepare.parse(input);
    for (const grant of this.grants.values()) {
      if (!grant.codexId && !this.isActive(grant)) this.dropPreparedGrant(grant);
    }
    const previous = codexId ? this.conversations.get(codexId) : undefined;
    if (previous && !sameScope(previous.scope, scope)) {
      return { error: "This Codex session belongs to another WorkThread or standalone Workspace. Open it there or start a new session here." };
    }
    if (action === "resume" && previous) {
      previous.holders.add(id);
      return { token: previous.token };
    }
    const token = randomToken();
    const resumeId = action === "resume" ? codexId : undefined;
    const grant = { token, scope, holders: new Set([id]), preparedAt: Date.now(), resumeId };
    this.grants.set(token, grant);
    // A second terminal can reach the shared daemon while the first resume is loading.
    if (resumeId) this.conversations.set(resumeId, grant);
    return { token };
  }

  private async rpc(grant: Grant, method: string, params: unknown): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
    const workThreadId = "workThreadId" in grant.scope ? grant.scope.workThreadId : undefined;
    if (method === "initialize") {
      const requested = z.object({ protocolVersion: z.string() }).parse(params).protocolVersion;
      return { result: { protocolVersion: protocolVersions.includes(requested) ? requested : protocolVersions[0],
        capabilities: { tools: {} }, serverInfo: { name: "superthread-document", version: "1.0.0" } } };
    }
    if (method === "ping") return { result: {} };
    if (method === "tools/list") return { result: { tools: workThreadId ? tools : tools.filter(({ name }) => name === "list_work_threads" || name === "create_work_threads") } };
    if (method !== "tools/call") return { error: { code: -32601, message: "Method not found" } };
    const authorized = (): boolean => !!grant.codexId && this.isActive(grant);
    const result = (data: unknown, isError = false) => ({ result: { content: [{ type: "text", text: JSON.stringify(data) }], isError } });
    try {
      if (!authorized()) throw new Error("SuperThread access is unavailable. Open Codex from a SuperThread Terminal.");
      const call = z.object({ name: z.string(), arguments: z.unknown().optional() }).parse(params);
      if (call.name === "read_document") {
        if (!workThreadId) throw new Error("This Workspace has no current Work Thread Document.");
        const { offset, revision } = readArgs.parse(call.arguments ?? {});
        const { name, content, revision: currentRevision } = this.backend.read(workThreadId);
        if (revision !== undefined && revision !== currentRevision) return result({ status: "conflict", revision: currentRevision }, true);
        let end = Math.min(content.length, offset + 12_000);
        // Keep the two UTF-16 code units of a supplementary character on one page.
        if (end < content.length && /[\uD800-\uDBFF]/.test(content.charAt(end - 1))) end--;
        return result({ name, markdown: content.slice(offset, end), revision: currentRevision, nextOffset: end < content.length ? end : null });
      }
      if (call.name === "update_document") {
        if (!workThreadId) throw new Error("This Workspace has no current Work Thread Document.");
        const { baseRevision, edit } = updateArgs.parse(call.arguments);
        const { status, revision } = await this.backend.edit(workThreadId, baseRevision, edit, authorized);
        return result({ status, revision }, status === "conflict");
      }
      if (call.name === "list_work_threads") {
        const { afterId } = z.object({ afterId: threadId.optional() }).strict().parse(call.arguments ?? {});
        const pageSize = 25;
        const page = this.backend.listWorkThreads(afterId).slice(0, pageSize + 1);
        const threads = page.slice(0, pageSize).map(({ id, name, status, plan, document }) => ({
          id, name, status, predecessorId: plan?.predecessorId ?? null,
          documentExcerpt: (document ?? "").slice(0, 800).replace(/[\uD800-\uDBFF]$/, "")
        }));
        return result({ currentWorkThreadId: workThreadId ?? null, threads, nextAfterId: page.length > pageSize ? threads.at(-1)?.id : null });
      }
      if (call.name === "create_work_threads") {
        try {
          const threads = await this.backend.createPlannedThreads(grant.scope, call.arguments, authorized);
          return result({ threads });
        } catch (error) {
          if (!(error instanceof z.ZodError)) throw error;
          const issues = error.issues.slice(0, 10).map(({ path, message }) => ({ path, message }));
          return result({ error: "Invalid Work Thread batch arguments.", issues }, true);
        }
      }
      return { error: { code: -32602, message: "Unknown tool" } };
    } catch (error) {
      return result({ error: error instanceof z.ZodError ? "Invalid SuperThread tool arguments." : error instanceof Error ? error.message : "SuperThread operation failed." }, true);
    }
  }
}
