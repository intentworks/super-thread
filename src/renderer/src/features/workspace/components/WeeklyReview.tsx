import { trackingGapInWeek } from "@/shared/thread-archive";
import MarkdownIt from "markdown-it";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Copy, GitCommitHorizontal, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { AppSnapshot, CodexSessionRecord, Todo, WorkThread } from "@/shared/domain";
import { codexResumeUnavailable } from "@/shared/codex-session";
import { codexActivityDays, dateOfActivity, localCalendarWeek, type WeeklyCommit } from "@/shared/weekly-review";
import { desktopError } from "../desktop-error";
import { CodexSessionRow, recordKey, useCodexSessionResume } from "./CodexSessionList";

const markdown = new MarkdownIt({ html: false }).disable(["image", "link", "autolink"]);

type CommitEntry = WeeklyCommit & { source: string; repository: string; shared?: boolean };
type DayEntries = { sessions: CodexSessionRecord[]; commits: CommitEntry[]; todos: Todo[] };

export function WeeklyReview({ thread, snapshot }: { thread: WorkThread; snapshot: AppSnapshot }): React.ReactNode {
  const [now, setNow] = useState(() => new Date());
  const [selected, setSelected] = useState<Date | null>(null);
  const { resume, resuming } = useCodexSessionResume(thread.id);
  useEffect(() => {
    const refresh = (): void => setNow(new Date());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  const current = localCalendarWeek(now);
  const historical = selected && selected < current.start ? selected : null;
  const week = historical ? localCalendarWeek(historical) : current;
  const isCurrent = historical === null;
  const navigate = (direction: number): void => {
    // Calculate from the live clock when returning to the current week.
    const clock = new Date();
    const target = localCalendarWeek(historical ?? clock, direction);
    setNow(clock);
    setSelected(target.start >= localCalendarWeek(clock).start ? null : target.start);
  };
  const hasArchive = !isCurrent && Boolean(thread.archivedWeeks?.includes(week.firstDay));
  const archive = useQuery({
    queryKey: ["weekly-archive", thread.id, week.firstDay],
    enabled: hasArchive,
    queryFn: async () => (await window.desktop.readWeeklyArchive({ id: thread.id, week: week.firstDay })) ?? ""
  });
  const start = week.start.getTime();
  const end = week.end.getTime();
  const workspaces = snapshot.workspaces.filter((workspace) => workspace.workThreadId === thread.id &&
    workspace.kind === "worktree" && workspace.status === "ready" && snapshot.checkouts.find((checkout) => checkout.id === workspace.checkoutId)?.isGit !== false)
    .sort((a, b) => Number(a.kind === "main") - Number(b.kind === "main"));
  const history = useQueries({ queries: workspaces.map((workspace) => ({
    enabled: !hasArchive, queryKey: ["weekly-commits", workspace.id, workspace.path, start, end],
    queryFn: () => window.desktop.weeklyCommits({ workspaceId: workspace.id, start, end }),
    networkMode: "always" as const,
    retry: false
  })) });

  const days = new Map<string, DayEntries>();
  const inWeek = (day: string | undefined): day is string =>
    Boolean(day && day >= week.firstDay && day <= week.lastDay);
  const getDay = (day: string): DayEntries => {
    const entry = days.get(day) ?? { sessions: [], commits: [], todos: [] };
    days.set(day, entry);
    return entry;
  };
  for (const session of thread.codexSessions ?? []) {
    for (const day of codexActivityDays(session)) {
      if (inWeek(day)) getDay(day).sessions.push(session);
    }
  }
  for (const todo of thread.todos ?? []) {
    const day = todo.completedAt && dateOfActivity(todo.completedAt);
    if (inWeek(day)) getDay(day).todos.push(todo);
  }
  const commitKeys = new Set<string>();
  const addCommit = (commit: CommitEntry): void => {
    const day = dateOfActivity(commit.committedAt);
    if (!inWeek(day)) return;
    const key = JSON.stringify([commit.repository, commit.hash]);
    if (commitKeys.has(key)) return;
    commitKeys.add(key);
    getDay(day).commits.push(commit);
  };

  const workspaceLabel = (index: number): string => {
    const workspace = workspaces[index]!;
    const project = snapshot.projects.find(({ id }) => id === workspace.projectId)?.name ?? workspace.name;
    const device = snapshot.devices.find(({ id }) => id === workspace.deviceId)?.name;
    return [project, workspace.name === project ? undefined : workspace.name, device].filter(Boolean).join(" · ");
  };
  history.forEach(({ data }, index) => {
    const workspace = workspaces[index]!;
    if (!data) return;
    const source = `${workspaceLabel(index)} · ${data.branch}`;
    for (const commit of data.commits) {
      addCommit({ ...commit, source, repository: workspace.projectId,
        shared: workspace.kind === "main" });
    }
  });
  for (const commit of thread.mainCommits ?? []) {
    if (commit.committedAt) addCommit({ ...commit, committedAt: commit.committedAt, repository: commit.projectId,
      source: [commit.projectName, commit.workspaceName, commit.branch].filter(Boolean).join(" · ") });
  }
  for (const record of thread.workspaceChanges ?? []) {
    if (record.outcome !== "deleted") continue;
    const repository = record.projectId ?? snapshot.projects.find((project) => project.name === record.projectName)?.id ?? record.projectName;
    const branch = record.changes?.repository?.comparison?.branch ?? record.branch;
    for (const commit of record.changes?.repository?.commits ?? []) {
      if (commit.committedAt) addCommit({ ...commit, committedAt: commit.committedAt, repository,
        source: [record.projectName, record.name, record.deviceName, branch, "Saved worktree"].filter(Boolean).join(" · ") });
    }
  }

  const dateFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
  const dayFormat = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric" });
  const loading = history.some((query) => query.isFetching);
  const hasError = history.some((query) => query.isError);
  return <section className="weekly-review codex-sessions-panel no-drag" aria-label="Weekly Review">
    <div className="codex-session-list">
      <div className="weekly-review-toolbar">
        <button type="button" className="icon-button" aria-label="Previous week" title="Previous week" onClick={() => navigate(-1)}><ChevronLeft size={16} /></button>
        <h2 aria-live="polite">{isCurrent && "This week · "}{dateFormat.formatRange(week.start, week.last)}</h2>
        <button type="button" className="icon-button" aria-label="Next week" title="Next week" disabled={isCurrent} onClick={() => navigate(1)}><ChevronRight size={16} /></button>
        {!hasArchive && workspaces.length > 0 && <button type="button" className="icon-button" disabled={loading} aria-label="Refresh Git history" title="Refresh Git history"
          onClick={() => history.forEach((query) => { void query.refetch(); })}><RefreshCw size={15} /></button>}
      </div>
      {hasArchive && <div className="weekly-archive">
        {archive.isFetching && <p role="status">Opening archived document…</p>}
        {archive.isError && <p role="alert">{desktopError(archive.error)} <button type="button" className="button" onClick={() => void archive.refetch()}>Retry</button></p>}
        {archive.data && <>
          <button type="button" className="button" onClick={() => void window.desktop.writeClipboard(archive.data).then(() => toast.success("Archived Markdown copied"), error => toast.error(desktopError(error)))}>Copy Markdown</button>
          <div className="weekly-archive-markdown selectable" dangerouslySetInnerHTML={{ __html: markdown.render(archive.data) }} />
        </>}
        {!archive.data && !archive.isFetching && !archive.isError && <p className="creation-note">No document was archived for this week.</p>}
      </div>}
      {!hasArchive && <>
      {(thread.commitTrackingGaps ?? []).filter(gap => trackingGapInWeek(gap, week.firstDay, localCalendarWeek(week.start, 1).firstDay)).map(gap =>
        <p key={gap.deviceId + gap.startedAt} className="workspace-change-warning">Main commit tracking {gap.endedAt ? "was" : "is"} unavailable on {gap.deviceName}.</p>)}
      {loading && <p className="creation-note" role="status">Reading Git history…</p>}
      {history.map((query, index) => {
        const label = workspaceLabel(index);
        if (query.isError) return <p key={workspaces[index]!.id} className="workspace-change-warning" role="alert">
          {label} · {desktopError(query.error)}
        </p>;
        if (query.data?.truncated) return <p key={workspaces[index]!.id} className="creation-note">{label} · Showing up to 250 commits.</p>;
        return null;
      })}
      {!days.size && !loading && <p className="creation-note">{hasError ? "No other recorded work this week." : "No recorded work this week."}</p>}
      {[...days].sort(([a], [b]) => b.localeCompare(a)).map(([day, entries]) => (
        <section key={day} className="codex-date-group">
          <h2><time dateTime={day}>{dayFormat.format(new Date(`${day}T12:00:00`))}</time></h2>
          <ul>
            {entries.sessions.map((record) => <CodexSessionRow key={recordKey(record)} record={record} projectName={record.projectName}
              deviceName={record.deviceName} unavailable={codexResumeUnavailable(snapshot, thread.id, record, window.desktop.platform === "win32")}
              resuming={resuming !== null} opening={resuming === recordKey(record)} onResume={() => void resume(record)} />)}
            {entries.commits.sort((a, b) => Date.parse(b.committedAt) - Date.parse(a.committedAt)).map((commit) => (
              <li key={JSON.stringify([commit.repository, commit.hash])} className="weekly-review-entry">
                <GitCommitHorizontal size={14} aria-hidden="true" />
                <div className="selectable">
                  <div><code title={commit.hash}>{commit.hash.slice(0, 7)}</code> {commit.subject}</div>
                  <small>{commit.source}{commit.shared && " · Project directory activity"}</small>
                </div>
                <button type="button" className="icon-button" aria-label={`Copy commit hash ${commit.hash.slice(0, 7)}`} title="Copy commit hash"
                  onClick={() => void window.desktop.writeClipboard(commit.hash).then(() => toast.success("Commit hash copied"), (error) => toast.error(desktopError(error)))}><Copy size={14} /></button>
              </li>
            ))}
            {entries.todos.map((todo) => <li key={todo.id} className="weekly-review-entry">
              <Check size={14} aria-hidden="true" /><div className="selectable">{todo.title}<small>Completed todo</small></div>
            </li>)}
          </ul>
        </section>
      ))}
      </>}
    </div>
  </section>;
}
