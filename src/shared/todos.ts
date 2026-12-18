import type { Todo, WorkThread } from "./domain";

export interface TodoEntry { thread?: WorkThread; todo: Todo; }

export function todoThreadOptions(threads: readonly WorkThread[], query = ""): WorkThread[] {
  const search = query.trim().normalize("NFC").toLocaleLowerCase();
  return threads.filter((thread) => thread.status !== "finished" && thread.name.normalize("NFC").toLocaleLowerCase().includes(search));
}

export function localTodoDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function todoEntries(threads: readonly WorkThread[], standaloneTodos: readonly Todo[] = []): TodoEntry[] {
  return [...threads.flatMap((thread) => (thread.todos ?? [])
    .map((todo) => ({ thread, todo }))), ...standaloneTodos.map((todo) => ({ todo }))]
    .sort((a, b) => {
      const aDate = a.todo.date;
      const bDate = b.todo.date;
      if (aDate !== bDate) {
        if (aDate === undefined) return 1;
        if (bDate === undefined) return -1;
        return aDate.localeCompare(bDate);
      }
      return b.todo.createdAt.localeCompare(a.todo.createdAt) || a.todo.id.localeCompare(b.todo.id);
    });
}

export function incompleteTodoGroups(entries: readonly TodoEntry[], today: string) {
  const groups: Record<"overdue" | "today" | "upcoming" | "unscheduled", TodoEntry[]> = {
    overdue: [], today: [], upcoming: [], unscheduled: []
  };
  for (const entry of entries) {
    if (entry.todo.completedAt) continue;
    const date = entry.todo.date;
    if (!date) groups.unscheduled.push(entry);
    else if (date < today) groups.overdue.push(entry);
    else if (date === today) groups.today.push(entry);
    else groups.upcoming.push(entry);
  }
  return groups;
}

export function completedTodoGroups(entries: readonly TodoEntry[]): Map<string | undefined, TodoEntry[]> {
  const completed = entries.flatMap((entry) => {
    if (!entry.todo.completedAt) return [];
    const time = Date.parse(entry.todo.completedAt);
    return [{ entry, time: Number.isFinite(time) ? time : -Infinity }];
  }).sort((a, b) => b.time - a.time || a.entry.todo.id.localeCompare(b.entry.todo.id));

  const groups = new Map<string | undefined, TodoEntry[]>();
  for (const { entry, time } of completed) {
    const day = Number.isFinite(time) ? localTodoDate(new Date(time)) : undefined;
    const group = groups.get(day);
    if (group) group.push(entry);
    else groups.set(day, [entry]);
  }
  return groups;
}
