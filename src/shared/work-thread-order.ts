import { workThreadColors, type WorkThread } from "./domain";

function colorOrder(thread: WorkThread): number {
  return thread.color ? workThreadColors.indexOf(thread.color) : workThreadColors.length;
}

export function compareWorkThreads(left: WorkThread, right: WorkThread): number {
  return colorOrder(left) - colorOrder(right)
    || Number(right.pinned) - Number(left.pinned)
    || (left.sidebarOrder ?? Number.MAX_SAFE_INTEGER) - (right.sidebarOrder ?? Number.MAX_SAFE_INTEGER)
    || left.createdAt.localeCompare(right.createdAt)
    || left.id.localeCompare(right.id);
}

export function sortedWorkThreads(workThreads: readonly WorkThread[]): WorkThread[] {
  return [...workThreads].sort(compareWorkThreads);
}
