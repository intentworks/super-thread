import type { AppSettings, WorkThread } from "./domain";

export const DAY_MS = 24 * 60 * 60 * 1000;
type TimedThread = Pick<WorkThread, "createdAt" | "status" | "elapsedMs" | "activeSince" | "timingUnknown" | "ongoing">;

/** Natural time spent Active, independent of process activity and renderer lifetime. */
export function workThreadElapsedMs(thread: TimedThread, now: number): number | null {
  if (thread.timingUnknown || !Number.isFinite(now)) return null;
  const settled = thread.elapsedMs ?? 0;
  if (!Number.isFinite(settled) || settled < 0) return null;
  if (thread.status !== "active") return thread.elapsedMs === undefined ? null : settled;
  const started = Date.parse(thread.activeSince ?? thread.createdAt);
  return Number.isFinite(started) ? settled + Math.max(0, now - started) : null;
}

export function formatThreadDuration(elapsed: number): string {
  const days = Math.floor(Math.max(0, elapsed) / DAY_MS);
  return days ? `${days}d` : "<1d";
}

export function settleWorkThreadTime(thread: WorkThread, timestamp: string): void {
  const elapsed = workThreadElapsedMs(thread, Date.parse(timestamp));
  if (elapsed !== null) thread.elapsedMs = elapsed;
  else thread.timingUnknown = true;
  delete thread.activeSince;
}
export interface WorkThreadAge {
  days: number;
  level: "normal" | "reminder" | "strong";
}

export function workThreadAge(thread: TimedThread, settings: AppSettings, now: number): WorkThreadAge | null {
  const elapsed = workThreadElapsedMs(thread, now);
  if (thread.status !== "active" || elapsed === null) return null;
  return {
    days: Math.floor(elapsed / DAY_MS),
    level: thread.ongoing ? "normal" : elapsed >= settings.workThreadStrongReminderDays * DAY_MS ? "strong"
      : elapsed >= settings.workThreadReminderDays * DAY_MS ? "reminder" : "normal"
  };
}
