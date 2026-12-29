import type { CodexSessionRecord } from "./domain";
import { localTodoDate } from "./todos";

export interface WeeklyCommit {
  hash: string;
  subject: string;
  committedAt: string;
}

export interface WeeklyCommitHistory {
  branch: string;
  commits: WeeklyCommit[];
  truncated: boolean;
}

export function localCalendarWeek(date: Date, offset = 0) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (start.getDay() + 6) % 7 + offset * 7);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  const last = new Date(start);
  last.setDate(last.getDate() + 6);
  return { start, end, last, firstDay: localTodoDate(start), lastDay: localTodoDate(last) };
}

export function dateOfActivity(timestamp: string): string | undefined {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? localTodoDate(date) : undefined;
}

export function codexActivityDays(record: Pick<CodexSessionRecord, "activityDays" | "firstSeenAt" | "lastSeenAt">): string[] {
  if (record.activityDays) return record.activityDays;
  const endpoints = [dateOfActivity(record.firstSeenAt), dateOfActivity(record.lastSeenAt)];
  return [...new Set(endpoints.filter((day) => day !== undefined))];
}
