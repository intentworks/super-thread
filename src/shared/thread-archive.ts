import type { AppSnapshot, CodexSessionRecord, WorkThread } from "./domain";
import { codexActivityDays, dateOfActivity } from "./weekly-review";

export interface ThreadCommit {
  hash: string;
  subject: string;
  committedAt?: string;
  projectId: string;
  projectName: string;
  workspaceId: string;
  workspaceName: string;
  deviceId?: string;
  branch: string;
}

export interface CommitTrackingGap {
  deviceId: string;
  deviceName: string;
  startedAt: string;
  endedAt?: string;
}

export interface WeeklyArchive {
  week: string;
  markdown: string;
  commits: ThreadCommit[];
}

export function commitKey(commit: ThreadCommit): string {
  return JSON.stringify([commit.projectId, commit.hash]);
}

export function uniqueCommits(commits: readonly ThreadCommit[]): ThreadCommit[] {
  return [...new Map(commits.map(commit => [commitKey(commit), commit])).values()]
    .sort((a, b) => (b.committedAt ?? "").localeCompare(a.committedAt ?? "") || a.hash.localeCompare(b.hash));
}

export function savedThreadCommits(thread: WorkThread, projects: AppSnapshot["projects"]): ThreadCommit[] {
  return (thread.workspaceChanges ?? []).filter(record => record.outcome === "deleted").flatMap(record => {
    const repository = record.changes?.repository;
    return (repository?.commits ?? []).map(commit => ({
      ...commit, projectId: record.projectId ?? projects.find(project => project.name === record.projectName)?.id ?? record.projectName,
      projectName: record.projectName, workspaceId: record.workspaceId, workspaceName: record.name,
      branch: repository?.comparison?.branch ?? repository?.branch ?? record.branch
    }));
  });
}

export function activeOnWeek(record: CodexSessionRecord, firstDay: string, endDay: string): string[] {
  return codexActivityDays(record).filter(day => day >= firstDay && day < endDay).sort();
}

export function commitInWeek(commit: Pick<ThreadCommit, "committedAt">, firstDay: string, endDay: string): boolean {
  const day = commit.committedAt && dateOfActivity(commit.committedAt);
  return !!day && day >= firstDay && day < endDay;
}

export function trackingGapInWeek(gap: CommitTrackingGap, start: string, end: string): boolean {
  return (dateOfActivity(gap.startedAt) ?? "") < end && (!gap.endedAt || (dateOfActivity(gap.endedAt) ?? "") >= start);
}
