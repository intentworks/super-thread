import type { AppSnapshot, WorkThread } from "@/shared/domain";
import type { TaskBoard, TaskView, WorkThreadTask } from "@/shared/tasks";

const taskStatuses = {
  running: "Running",
  queued: "Queued",
  draft: "Draft",
  blocked: "Blocked",
  failed: "Failed",
  completed: "Completed",
  cancelled: "Cancelled",
} satisfies Record<WorkThreadTask["status"], string>;

export function hasActiveTasks(board: TaskBoard) {
  return board.tasks.some(task => task.status === "queued" || task.status === "running");
}

export function taskSources(snapshot: AppSnapshot) {
  const threads = new Map(snapshot.workThreads.map(thread => [thread.id, thread]));
  return (snapshot.taskBoards ?? []).flatMap(board => {
    const thread = threads.get(board.workThreadId);
    return thread && board.tasks.length ? [{ thread, board }] : [];
  }).sort((a, b) => a.thread.name.localeCompare(b.thread.name));
}

type Card = { thread: WorkThread; task: WorkThreadTask; view?: TaskView };

export function taskColumns(sources: ReturnType<typeof taskSources>, views: (TaskView | undefined)[], filter: string) {
  const columns = new Map(Object.entries(taskStatuses).map(([status, label]) => [status, { status, label, cards: [] as Card[] }]));
  sources.forEach(({ thread, board }, index) => {
    if (filter && filter !== thread.id) return;
    const data = views[index];
    const view = data?.board.workThreadId === thread.id && data.board.revision >= board.revision ? data : undefined;
    for (const task of (view?.board ?? board).tasks) {
      columns.get(task.status)?.cards.push({ thread, task, view });
    }
  });
  return [...columns.values()];
}
