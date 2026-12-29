import type { AppSnapshot, WorkThread } from "../../shared/domain";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "../../shared/app-settings";
import { activeOnWeek, commitInWeek, commitKey, savedThreadCommits, trackingGapInWeek, uniqueCommits, type ThreadCommit } from "../../shared/thread-archive";
import { codexActivityDays, dateOfActivity } from "../../shared/weekly-review";
import { submoduleActivityLabel, submoduleStateLabel } from "../../shared/workspace-changes";

const cell = (value: string): string => value.replace(/[\r\n\t]+/g, " ").replace(/[\\`*_{}\[\]<>#|!&~]/g, "\\$&");
const row = (values: string[]): string => "| " + values.map(cell).join(" | ") + " |";
function table(title: string, headers: string[], rows: string[][]): string {
  return [`### ${title}`, "", row(headers), row(headers.map(() => "---")),
    ...(rows.length ? rows.map(row) : [row(headers.map(() => "—"))])].join("\n");
}

export function appendArchive(content: string, markdown: string): string {
  const separator = !content || content.endsWith("\n\n") ? "" : content.endsWith("\n") ? "\n" : "\n\n";
  return content + separator + markdown;
}

export function archiveMarkdown(thread: WorkThread, commits: ThreadCommit[], title: string, week?: { start: string; end: string }, warnings: string[] = []): string {
  const sessions = (thread.codexSessions ?? []).flatMap(record => {
    const days = week ? activeOnWeek(record, week.start, week.end) : codexActivityDays(record).sort();
    if (week && !days.length) return [];
    if (!week && thread.completion && Date.parse(record.lastSeenAt) <= Date.parse(thread.completion.finishedAt)) return [];
    return [{ record, day: days.at(-1) ?? "" }];
  }).sort((a, b) => b.day.localeCompare(a.day) || a.record.codexSessionId.localeCompare(b.record.codexSessionId));
  const gaps = (thread.commitTrackingGaps ?? []).filter(gap => !week || trackingGapInWeek(gap, week.start, week.end));
  const lines = [
    `## ${title}`,
    table(`Changes (${commits.length})`, ["Date", "Project", "Workspace", "Commit", "Message"], commits.map(commit => [
      commit.committedAt && dateOfActivity(commit.committedAt) || "Unknown", commit.projectName, commit.workspaceName, commit.hash, commit.subject
    ])),
    table(`Codex sessions (${sessions.length})`, ["Last active", "Project", "Workspace", "Session", "Session ID"], sessions.map(({ record, day }) => [
      day || "Unknown", record.projectName, record.workspaceName, record.sessionTitle || record.title || "Untitled session", record.codexSessionId
    ]))
  ];
  if (!week) {
    const submodules = (thread.workspaceChanges ?? []).filter(record => record.outcome === "deleted" &&
      (!thread.completion || Date.parse(record.updatedAt) > Date.parse(thread.completion.finishedAt))).flatMap(record =>
      (record.changes?.submodules ?? []).map(sub => [
        record.name, sub.path, submoduleActivityLabel(sub.activity), submoduleStateLabel(sub),
        sub.startCommit ?? "Unknown", sub.currentCommit ?? "Unknown", sub.warning ?? ""
      ]));
    if (submodules.length) lines.push(table("Submodules", ["Workspace", "Path", "Activity", "State", "From", "To", "Warning"], submodules));
    const incomplete = (thread.workspaceChanges ?? []).filter(record => record.outcome === "deleted" && (!record.changes?.repository || record.changes.repository.warning));
    if (incomplete.length) lines.push(...incomplete.map(record =>
      `- ${cell(record.name)} · ${cell(record.changes?.repository?.warning || "Saved Git summary is incomplete.")}`));
  }
  if (gaps.length) lines.push("Main commit tracking was unavailable for part of this activity on " +
    [...new Set(gaps.map(gap => cell(gap.deviceName)))].join(", ") + ".");
  if (warnings.length) lines.push(...warnings.map(warning => `- ${cell(warning)}`));
  return lines.join("\n\n") + "\n";
}

export function appendFinishArchive(thread: WorkThread, projects: AppSnapshot["projects"], timestamp: string): void {
  const commits = uniqueCommits([
    ...(thread.weeklyArchives ?? []).flatMap(archive => archive.commits),
    ...savedThreadCommits(thread, projects), ...(thread.mainCommits ?? [])
  ]);
  const previous = new Set(thread.lastFinishCommitKeys);
  const superseded = new Set(thread.supersededMainCommitKeys);
  const markdown = archiveMarkdown(thread, commits.filter(commit => !previous.has(commitKey(commit)) && !superseded.has(commitKey(commit))), `Work Summary · ${dateOfActivity(timestamp)}`);
  const document = appendArchive(thread.document ?? "", markdown);
  if (document.length > MAX_WORK_THREAD_DOCUMENT_LENGTH) throw new Error("The document is too large to append the Finish archive. Shorten the document and retry Finish.");
  thread.document = document;
  thread.documentUpdatedAt = timestamp;
  thread.documentRevision = (thread.documentRevision ?? 0) + 1;
  thread.lastFinishCommitKeys = [...new Set([...previous, ...commits.map(commitKey)])];
}

export function archivedWeekCommits(thread: WorkThread, projects: AppSnapshot["projects"], start: string, end: string, live: ThreadCommit[]): ThreadCommit[] {
  return uniqueCommits([...live, ...savedThreadCommits(thread, projects), ...(thread.mainCommits ?? [])]
    .filter(commit => commitInWeek(commit, start, end)));
}
