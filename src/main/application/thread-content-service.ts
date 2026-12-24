import { type AgentThreadChange, createTodoSchema, todoTargetSchema, updateTodoSchema } from "../../shared/contract";
import type { CreateTodoInput, SaveWorkThreadDocumentInput, SaveWorkThreadDocumentResult, Todo, TodoTarget, UpdateTodoInput } from "../../shared/domain";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "../../shared/app-settings";
import { canonicalName, id, now, requireWorkThread, type RecordStore } from "./records";

export type DocumentEdit =
  | { kind: "overwrite"; content: string }
  | { kind: "append"; markdown: string }
  | { kind: "replace"; original: string; markdown: string };

export function newTodo({ title, date }: Pick<Todo, "title" | "date">, timestamp: string): Todo {
  return { id: id("todo"), title, createdAt: timestamp, updatedAt: timestamp, ...(date === undefined ? {} : { date }) };
}

function applyDocumentEdit(current: string, edit: DocumentEdit): string {
  if (edit.kind === "overwrite") return edit.content;
  if (edit.kind === "append") {
    const separator = !current || current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
    return current + separator + edit.markdown;
  }
  const start = current.indexOf(edit.original);
  if (start === -1 || current.indexOf(edit.original, start + 1) !== -1) throw new Error("The original text must match exactly once.");
  return current.slice(0, start) + edit.markdown + current.slice(start + edit.original.length);
}

export class ThreadContentService {
  constructor(private readonly store: RecordStore, private readonly changed: () => void) {}

  readDocument(threadId: string) {
    const thread = requireWorkThread(this.store.snapshot(), threadId);
    return { name: thread.name, content: thread.document ?? "", revision: thread.documentRevision ?? 0 };
  }

  saveWorkThreadDocument(input: SaveWorkThreadDocumentInput): Promise<SaveWorkThreadDocumentResult> {
    return this.editDocument(input.id, input.baseRevision, { kind: "overwrite", content: input.content });
  }

  async editDocument(id: string, baseRevision: number, edit?: DocumentEdit, authorized?: () => boolean, change?: Extract<AgentThreadChange, {kind: "update"}>): Promise<SaveWorkThreadDocumentResult> {
    let status: SaveWorkThreadDocumentResult["status"] = "saved";
    let changed = false;
    const snapshot = await this.store.update((draft) => {
      if (authorized && !authorized()) throw new Error("Document access expired.");
      const thread = requireWorkThread(draft, id);
      const current = thread.document ?? "";
      const revision = thread.documentRevision ?? 0;
      if (baseRevision !== revision || (change && (change.updatedAt !== thread.updatedAt || change.threadName !== thread.name))) { status = "conflict"; return; }
      const content = edit ? applyDocumentEdit(current, edit) : current;
      if (content.length > MAX_WORK_THREAD_DOCUMENT_LENGTH) throw new Error("Document is too large.");
      const timestamp = now();
      if (change?.name && change.name !== thread.name) {
        if (draft.workThreads.some(other => other.id !== id && canonicalName(other.name) === canonicalName(change.name!))) {
          throw new Error(`A work thread named ${change.name} already exists`);
        }
        thread.name = change.name;
      } else if (current === content) return;
      if (current !== content) {
        thread.document = content;
        thread.documentRevision = revision + 1;
        thread.documentUpdatedAt = timestamp;
      }
      thread.updatedAt = timestamp;
      changed = true;
    });
    if (changed) this.changed();
    const thread = requireWorkThread(snapshot, id);
    return { status, content: thread.document ?? "", revision: thread.documentRevision ?? 0 };
  }

  async createTodo(input: CreateTodoInput): Promise<string> {
    const parsed = createTodoSchema.parse(input);
    let createdId = "";
    await this.store.update((draft) => {
      const thread = parsed.workThreadId === undefined ? undefined : requireWorkThread(draft, parsed.workThreadId);
      const timestamp = now();
      const todo = newTodo(parsed, timestamp);
      createdId = todo.id;
      if (thread) {
        if (thread.status === "finished") throw new Error("Reopen this finished work thread before adding a TODO.");
        (thread.todos ??= []).push(todo);
        thread.updatedAt = timestamp;
      } else draft.standaloneTodos.push(todo);
    });
    this.changed();
    return createdId;
  }

  async updateTodo(input: UpdateTodoInput): Promise<void> {
    const parsed = updateTodoSchema.parse(input);
    await this.store.update((draft) => {
      const thread = parsed.workThreadId === undefined ? undefined : requireWorkThread(draft, parsed.workThreadId);
      const todo = (thread ? thread.todos : draft.standaloneTodos)?.find((item) => item.id === parsed.id);
      if (!todo) throw new Error("TODO not found");
      if (parsed.title !== undefined) todo.title = parsed.title;
      if (parsed.date === null) delete todo.date;
      else if (parsed.date !== undefined) todo.date = parsed.date;
      const timestamp = now();
      if (parsed.completed === true) todo.completedAt ??= timestamp;
      if (parsed.completed === false) delete todo.completedAt;
      todo.updatedAt = timestamp;
      if (thread) thread.updatedAt = timestamp;
    });
    this.changed();
  }

  async deleteTodo(input: TodoTarget): Promise<void> {
    const parsed = todoTargetSchema.parse(input);
    await this.store.update((draft) => {
      const thread = parsed.workThreadId === undefined ? undefined : requireWorkThread(draft, parsed.workThreadId);
      const todos = thread ? thread.todos : draft.standaloneTodos;
      if (!todos?.some((item) => item.id === parsed.id)) throw new Error("TODO not found");
      if (thread) {
        thread.todos = todos.filter((item) => item.id !== parsed.id);
        thread.updatedAt = now();
      } else draft.standaloneTodos = draft.standaloneTodos.filter((item) => item.id !== parsed.id);
    });
    this.changed();
  }
}
