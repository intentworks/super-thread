import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { agentPreferences, agentRequest, type AgentEntityReference, type AgentProgress, type AgentState, type AgentTurn } from "../../shared/contract";
import { parseProposal, proposeThreadChange, queryWork } from "./work-tools";
import type { AgentSession } from "../runtime/codex-app-server";
import { PersonalCodex, type AgentProvider } from "../runtime/personal-codex";
import type { WorkspaceService } from "./workspace-service";

async function read(path: string, fallback: string) {
  try { return await readFile(path, "utf8"); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback; throw e; }
}

async function save(path: string, text: string) {
  await writeFile(path + ".tmp", text, { mode: 0o600 });
  await rename(path + ".tmp", path);
}

// Hide protocol markers even when they arrive one character at a time.
const readyMarker = "<ready/>";
export function visibleReply(text: string) {
  for (const marker of ["<plan>", readyMarker]) {
    const index = text.indexOf(marker);
    if (index >= 0) text = text.slice(0, index);
    for (let n = marker.length - 1; n > 0; n--) {
      if (text.endsWith(marker.slice(0, n))) return text.slice(0, -n);
    }
  }
  return text;
}

type ChatTurn = AgentTurn & { awaitingConfirmation?: boolean; allowTodos?: boolean };

function detachThread(chat: Conversation) {
  if (!chat.codexThreadId) return;
  (chat.previousCodexThreadIds ??= []).push(chat.codexThreadId);
  delete chat.codexThreadId;
}

// Native Codex threads retain the tools registered at thread/start.
const toolVersion = 4;

const legacy = "00000000-0000-4000-8000-000000000000";
const validId = (id: string) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id);

interface Conversation {
  previousCodexThreadIds?: string[];
  toolVersion?: number;
  codexThreadId?: string;
  references?: AgentEntityReference[];
  threadId?: string;
  title?: string;
  turns: ChatTurn[];
}

async function loadChat(path: string): Promise<Conversation> {
  const data = JSON.parse(await readFile(path, "utf8"));
  // Older chats stored the turns array directly.
  if (Array.isArray(data)) return { turns: data };
  if (!Array.isArray(data?.turns)) throw new Error("Invalid chat history.");
  return data;
}

async function listChats(dir: string) {
  const chats: NonNullable<AgentState["chats"]> = [];
  for (const name of await readdir(dir)) {
    const id = name === "current.json" ? legacy : name.slice(0, -5);
    if (!name.endsWith(".json") || !validId(id)) continue;
    try {
      const path = join(dir, name);
      const chat = await loadChat(path);
      chats.push({ id, threadId: chat.threadId, title: chat.title ?? chat.turns[0]?.question.slice(0, 80) ?? "", updated: (await stat(path)).mtimeMs });
    } catch { /* A damaged chat must not block the others. */ }
  }
  return chats.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
}

export class PersonalAgent {
  private ready?: Promise<string>;
  private active?: AbortController;
  private busy = false;
  private readonly bindings = new Map<string, Promise<string>>();

  // Simultaneous opens from a drawer and a document share the same initial save.
  private threadChat(dir: string, threadId: string) {
    const pending = this.bindings.get(threadId);
    if (pending) return pending;
    const binding = listChats(dir).then(async chats => {
      const existing = chats.find(chat => chat.threadId === threadId);
      if (existing) return existing.id;
      const id = randomUUID();
      await save(join(dir, id + ".json"), JSON.stringify({ threadId, turns: [] }));
      return id;
    }).finally(() => this.bindings.delete(threadId));
    this.bindings.set(threadId, binding);
    return binding;
  }

  constructor(private home: string, private service: Pick<WorkspaceService,"snapshot"|"createPlannedWorkThreads"|"createTodo"|"updateWorkThreadFromAgent"|"deleteWorkThread">,
    private provider: AgentProvider = new PersonalCodex()) {}

  close() { this.cancel(); this.provider.close?.(); }

  cancel() { this.active?.abort(); }

  async request(raw: unknown, progress?: (progress: AgentProgress) => void): Promise<AgentState> {
    const started = performance.now();
    const input = agentRequest.parse(raw);
    if (input.action === "installHelp") {
      await (await import("electron")).shell.openExternal("https://developers.openai.com/codex/cli/");
      return { version:"", instructions:"", language:"en", turns:[] };
    }
    if (input.action === "cancel") {
      this.cancel();
      return { version:"", instructions:"", language:"en", turns:[] };
    }
    if (this.busy) throw new Error("Personal Agent is busy.");
    this.busy = input.action !== "open";
    const active = input.action === "send" ? new AbortController() : undefined;
    if (active) this.active = active;
    const dir = join(this.home, "conversations");
    const pointer = join(dir, "selected");
    const preferences = join(this.home, "preferences.json");
    try {
      if (active) progress?.({ answer: "", phase: "preparing" });
      const version = await (this.ready ??= this.provider.check().catch(error => { this.ready = undefined; throw error; }));
      active?.signal.throwIfAborted();
      await mkdir(dir, {recursive:true, mode:0o700});
      const saved = await read(preferences, "");
      let { text: instructions, language } = saved
        ? agentPreferences.parse(JSON.parse(saved))
        : { text: await read(join(this.home, "instructions.md"), ""), language: "en" as const };
      const selected = (await read(pointer, legacy)).trim();
      const file = (id: string) => {
        if (!validId(id)) throw new Error("Invalid conversation.");
        return join(dir, id === legacy ? "current.json" : id + ".json");
      };
      let chatId = input.action === "captureTodo" ? input.chatId : input.action === "resume" ? input.id : selected;
      const threadId = "threadId" in input ? input.threadId : undefined;
      if (threadId && input.action !== "captureTodo") {
        if (!this.service.snapshot().workThreads.some(t => t.id === threadId)) throw new Error("Thread no longer available.");
        chatId = await this.threadChat(dir, threadId);
      }
      if (input.action === "rename") {
        const target = file(input.id);
        const chat = await loadChat(target);
        await save(target, JSON.stringify({ ...chat, title: input.title }));
      }
      if (input.action === "delete" && input.id === selected) {
        const next = (await listChats(dir)).find(item => item.id !== selected);
        chatId = next?.id ?? randomUUID();
        if (!next) await save(file(chatId), "[]");
      }
      if (input.action === "reset") {
        chatId = randomUUID();
        await save(file(chatId), "[]");
      }
      const path = file(chatId);
      if (input.action === "open" && chatId === legacy) {
        try { await writeFile(path, "[]", { flag: "wx", mode: 0o600 }); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
      }
      const chat = await loadChat(path);
      const { turns } = chat;
      if (!threadId && chatId !== selected) await save(pointer, chatId);
      if (input.action === "delete") {
        try { await unlink(file(input.id)); }
        catch (error) {
          if (chatId !== selected) await save(pointer, selected);
          throw error;
        }
      }
      if (input.action === "preferences") {
        instructions = input.text;
        language = input.language;
        await save(preferences, JSON.stringify({ text: instructions, language }));
      }
      if (input.action === "captureTodo") {
        if (chat.threadId !== input.threadId) throw new Error("Conversation does not belong to this thread.");
        const id = await this.service.createTodo({workThreadId: input.threadId, title: input.title});
        (chat.references ??= []).push({type:"todo", id, title:input.title, workThreadId:input.threadId});
        await save(path, JSON.stringify(chat));
      }
      if (input.action === "apply") {
        const turn = turns.at(-1);
        if (!turn?.plan || turn.id !== input.id || turn.created) throw new Error("Refresh the proposed plan.");
        const { threads } = parseProposal({ threads: turn.plan.threads.filter(t => input.keys.includes(t.key)) });
        if (threads.length !== input.keys.length) throw new Error("Invalid selection.");
        const approved = input.includeTodos ? threads : threads.map(thread => ({ ...thread, todos: [] }));
        const created = await this.service.createPlannedWorkThreads("personal-agent", { threads: approved }, () => true);
        turn.created = created.map(t => t.name);
        for (const thread of created) {
          (chat.references ??= []).push({type:"work-thread", id:thread.id, title:thread.name});
          for (const todo of this.service.snapshot().workThreads.find(t => t.id === thread.id)?.todos ?? []) {
            chat.references.push({type:"todo", id:todo.id, title:todo.title, workThreadId:thread.id});
          }
        }
        await save(path, JSON.stringify(chat));
      }
      if (input.action === "applyThreadChange") {
        const turn = turns.at(-1);
        const change = turn?.threadChange;
        if (!change || turn.id !== input.id || turn.threadChangeApplied) throw new Error("Refresh the work thread preview.");
        if (change.kind === "delete") await this.service.deleteWorkThread(change.threadId, change);
        else {
          await this.service.updateWorkThreadFromAgent(change);
          (chat.references ??= []).push({ type: "work-thread", id: change.threadId, title: change.name ?? change.threadName });
        }
        turn.threadChangeApplied = true;
        await save(path, JSON.stringify(chat));
      }
      if (input.action === "send" && active) {
        const focus = chat.threadId ? this.service.snapshot().workThreads.find(t => t.id === chat.threadId) : undefined;
        const awaitingConfirmation = turns.at(-1)?.awaitingConfirmation === true;
        const context: AgentSession["context"] = {
          language: { kind: "application", value: "Response language: " + (language === "zh" ? "Simplified Chinese" : "English") + (instructions ? "" : ". No working preferences.") }
        };
        if (instructions) context.preferences = { kind: "untrusted", name: "working_preferences", value: instructions };
        if (focus) context.work = { kind: "untrusted", name: "current_work",
          value: JSON.stringify({ focus: focus.id, name: focus.name, status: focus.status }) };
        const created = turns.at(-1)?.created;
        if (created) context.created = { kind: "untrusted", name: "created_threads", value: JSON.stringify(created) };
        const staged: Pick<ChatTurn, "plan" | "awaitingConfirmation" | "allowTodos" | "threadChange"> = {};
        let visible = "";
        const session: AgentSession = {
          persistent: true, started, context,
          threadId: chat.toolVersion === toolVersion ? chat.codexThreadId : undefined,
          effort: awaitingConfirmation || /分析|规划|拆解|复盘|权衡|\b(analy[sz]e|plan|breakdown|tradeoffs?)\b/i.test(input.text) ? "medium" : "low",
          call: (tool, args) => {
            if (this.active !== active || active.signal.aborted) throw new Error("Agent turn expired.");
            if (tool === "request_preview_confirmation") {
              if (staged.plan || staged.threadChange || staged.awaitingConfirmation || !args || typeof args !== "object" ||
                  Array.isArray(args) || Object.keys(args).some(key => key !== "includeTodos") ||
                  ("includeTodos" in args && typeof args.includeTodos !== "boolean")) throw new Error("Invalid confirmation request.");
              staged.awaitingConfirmation = true;
              staged.allowTodos = "includeTodos" in args && args.includeTodos === true;
              return { status: "awaiting_confirmation" };
            }
            if (tool === "propose_work_thread_change") {
              if (staged.plan || staged.threadChange || staged.awaitingConfirmation) throw new Error("Only one preview per reply.");
              staged.threadChange = proposeThreadChange(this.service.snapshot(), args);
              return { status: "preview", kind: staged.threadChange.kind };
            }
            if (tool !== "propose_work_threads") return queryWork(this.service.snapshot(), tool, args);
            if (!awaitingConfirmation || staged.plan || staged.threadChange || staged.awaitingConfirmation) throw new Error("Preview unavailable. Confirm the summary first.");
            staged.plan = parseProposal(args);
            if (!turns.at(-1)?.allowTodos) {
              for (const thread of staged.plan.threads) thread.todos = [];
            }
            progress?.({ answer: visible, phase: "generating-plan" });
            return { status: "preview", count: staged.plan.threads.length };
          },
          recoveryHistory: () => {
            if (!turns.length) return;
            const history = turns.slice(-8).map(({question, answer, focus, created, plan, threadChange, threadChangeApplied}) => ({
              question:question.slice(-2500), answer:answer.slice(-4000), focus, created,
              proposal:plan && JSON.stringify(plan).slice(0,5000),
              threadChange: threadChange && { kind: threadChange.kind, name: threadChange.threadName, applied: !!threadChangeApplied } }));
            const recovery = JSON.stringify({ history, awaitingConfirmation });
            if (recovery.length > 240000) throw new Error("Context too long. Start a new chat.");
            return recovery;
          }
        };
        active.signal.throwIfAborted();
        let answer: string;
        try {
          answer = await this.provider.reply(this.home, input.text, active.signal, markdown => {
            if (this.active === active && !active.signal.aborted) {
              visible = visibleReply(markdown);
              progress?.({answer: visible, phase: staged.plan ? "generating-plan" : "writing"});
            }
          }, phase => {
            if (this.active === active && !active.signal.aborted) progress?.({ answer: "", phase });
          }, session);
          active.signal.throwIfAborted();
        } catch (error) {
          if (!active.signal.aborted) this.ready = undefined;
          // The native history may already contain an interrupted or failed exchange.
          if (session.submitted && chat.toolVersion === toolVersion && chat.codexThreadId) {
            detachThread(chat);
            await save(path, JSON.stringify(chat));
          }
          throw error;
        }
        if (chat.codexThreadId !== session.threadId) detachThread(chat);
        chat.codexThreadId = session.threadId;
        chat.toolVersion = toolVersion;
        // Only tool calls can change preview state, including on restored legacy chats.
        if (answer.includes("<plan>") && !staged.plan) {
          answer = language === "zh" ? "你希望这件事完成后，能看到什么具体变化？" : "What concrete change would tell you this worked?";
          delete staged.awaitingConfirmation;
        }
        if (answer.includes(readyMarker) || answer.includes("<plan>")) answer = visibleReply(answer).trim();
        if (!answer.trim() && (staged.plan || staged.threadChange)) answer = language === "zh" ? "请审阅计划。" : "Review the preview below.";
        turns.push({ id:randomUUID(), question:input.text, focus:focus?.name, answer, ...staged });
        await save(path, JSON.stringify(chat));
      }
      return { version, instructions, language, turns, references: [
        ...(chat.threadId ? [{type:"work-thread" as const, id:chat.threadId, title:this.service.snapshot().workThreads.find(t => t.id === chat.threadId)?.name ?? "Deleted thread"}] : []),
        ...chat.references ?? []
      ], chats: await listChats(dir), chatId };
    } finally {
      if (input.action !== "open") { this.active = undefined; this.busy = false; }
    }
  }
}
