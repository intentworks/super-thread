import type { StandaloneTodo, Todo, WorkThread, WorkThreadType } from "./domain";

export interface TodoEntry { thread?: WorkThread; todo: Todo; }

export function todoThreadOptions(threads: readonly WorkThread[], query = ""): WorkThread[] {
  const search = query.trim().normalize("NFC").toLocaleLowerCase();
  return threads.filter((thread) => thread.status === "active" && thread.name.normalize("NFC").toLocaleLowerCase().includes(search));
}

export function standaloneTodosOfType(todos: readonly StandaloneTodo[], type: WorkThreadType): StandaloneTodo[] {
  return todos.filter((todo) => todo.type === type);
}

export function localTodoDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function visibleThreadTodos(todos: readonly Todo[], now = Date.now()): Todo[] {
  const cutoff = now - 7 * 24 * 60 * 60 * 1000;
  return todos.filter((todo) => !todo.completedAt || Date.parse(todo.completedAt) >= cutoff);
}

export function todoEntries(threads: readonly WorkThread[], recentOnly = false, now = Date.now(), standaloneTodos: readonly StandaloneTodo[] = []): TodoEntry[] {
  return [...threads.flatMap((thread) => (recentOnly ? visibleThreadTodos(thread.todos ?? [], now) : thread.todos ?? [])
    .map((todo) => ({ thread, todo }))), ...standaloneTodos.map((todo) => ({ todo }))]
    .sort((a, b) => a.todo.date.localeCompare(b.todo.date) || b.todo.createdAt.localeCompare(a.todo.createdAt) || a.todo.id.localeCompare(b.todo.id));
}
