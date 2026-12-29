import { useTodoCompletionView } from "../todo-completion";
import { ThreadTasks, useThreadTasks } from "./ThreadTasks";
import { activeOnWeek, commitInWeek, trackingGapInWeek } from "@/shared/thread-archive";
import { localCalendarWeek } from "@/shared/weekly-review";
import { DeleteWorkThreadDialog } from "./DeleteWorkThreadDialog";
import { Briefing, Reminder, useReminder } from "./PersonalAgent";
import { AgentMenu, type MenuAnchor } from "./AgentMenu";
import { openConfiguration, WorkspaceSetupStatus } from "./ThreadEnvironment";
import { planNextThread } from "../work-thread-draft";
import { waitingThreads } from "@/shared/work-thread-plan";
import { WorkThreadContinueButton, WorkThreadStateBanner } from "./WorkThreadState";
import { WorkThreadOpenButton } from "./WorkThreadOpenButton";
import { WorkThreadAge } from "./WorkThreadAge";
import { TodoHistoryButton, TodoList } from "./TodoList";
import { MarkdownEditor } from "./MarkdownEditor";
import { Ellipsis, ArrowLeft, CalendarMinus, CalendarPlus, Pause, Bot, Check, CircleCheck, FileText, Loader2, Plus, Settings2, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type FocusEvent, type PointerEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { normalizeBrowserUrl } from "@/shared/browser-url";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { threadDocumentAutosave } from "../document-autosave";
import { documentBrowserWorkspaces } from "../document-browser";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";
import { Field, Modal } from "./Modal";
import { useBranchChanges } from "./BranchChanges";
import { WorkspaceChangeDetails } from "./WorkspaceChangeDetails";
import { workspaceChangesMarkdown, type WorkspaceChangeRecord } from "@/shared/workspace-changes";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH } from "@/shared/contract";
import { CommitList } from "./WorkspaceChangeDetails";
import { WeeklyReview } from "./WeeklyReview";
import { CodexSessionList } from "./CodexSessionList";
import { AutonomousExecutionDialog } from "./AutonomousExecutionDialog";

const contentTabs = [
  { id: "document", label: "Document" },
  { id: "agent", label: "Agent" },
  { id: "todos", label: "Todos" },
  { id: "tasks", label: "Tasks" }
] as const;
const secondaryTabs = [
  { id: "weekly", label: "Weekly Review" },
  { id: "changes", label: "Changes" },
  { id: "codex", label: "Codex" }
] as const;

function positionHeaderTooltip(event: PointerEvent<HTMLElement> | FocusEvent<HTMLElement>): void {
  const header = event.currentTarget;
  const trigger = event.target instanceof Element ? event.target.closest("[data-tooltip], .thread-age-icon > [tabindex]") : null;
  if (!trigger || !header.contains(trigger)) return;

  const bounds = header.getBoundingClientRect();
  if ("clientX" in event) {
    header.style.setProperty("--thread-tooltip-pointer-x", `${event.clientX - bounds.left}px`);
    header.style.setProperty("--thread-tooltip-pointer-y", `${event.clientY - bounds.top}px`);
  } else {
    const anchor = trigger.getBoundingClientRect();
    header.style.setProperty("--thread-tooltip-focus-x", `${anchor.left + anchor.width / 2 - bounds.left}px`);
    header.style.setProperty("--thread-tooltip-focus-y", `${anchor.bottom - bounds.top}px`);
  }
}

export function WorkThreadDocument({ thread, snapshot, onClose, backToList = false, autoFocus = Boolean(onClose) }: { thread: WorkThread; snapshot: AppSnapshot; onClose?: () => void; backToList?: boolean; autoFocus?: boolean }): React.ReactNode {
  const [tab, setTab] = useState<(typeof contentTabs | typeof secondaryTabs)[number]["id"]>("document");
  const [more, setMore] = useState<MenuAnchor>();
  const reminder = useReminder(thread.id);
  const [deleting, setDeleting] = useState(false);
  const [autonomySettings, setAutonomySettings] = useState(false);
  const availableTabs = secondaryTabs.filter(item => item.id !== "weekly" || thread.ongoing);
  const secondary = availableTabs.find(item => item.id === tab);
  useEffect(() => { if (tab === "weekly" && !thread.ongoing) setTab("document"); }, [tab, thread.ongoing]);
  const [showTodoHistory, setShowTodoHistory] = useState(false);
  const [linkRequest, setLinkRequest] = useState<{ url: string; workspaceId: string } | null>(null);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  const [linkError, setLinkError] = useState("");
  const opening = useRef(false);
  const client = useQueryClient();
  const week = thread.ongoing && thread.status !== "finished" ? thread.documentWeek : undefined;
  const endWeek = week && localCalendarWeek(new Date(week + "T12:00:00"), 1).firstDay;
  const displayed = week && endWeek ? {
    ...thread,
    mainCommits: thread.mainCommits?.filter(commit => commitInWeek(commit, week, endWeek)),
    codexSessions: thread.codexSessions?.filter(record => activeOnWeek(record, week, endWeek).length),
    workspaceChanges: thread.workspaceChanges?.flatMap(record => {
      const repository = record.changes?.repository;
      if (!repository || !record.changes) return [];
      const commits = repository.commits.filter(commit => commitInWeek(commit, week, endWeek));
      return commits.length ? [{ ...record, changes: { ...record.changes, repository: { ...repository, commits } } }] : [];
    })
  } : thread;
  const live = useBranchChanges(snapshot, thread.id, tab === "changes", week, endWeek);
  const mainCommits = displayed.mainCommits ?? [];
  const tasks = useThreadTasks(thread.id, tab === "tasks" || tab === "codex" || autonomySettings);
  const taskRuns = tasks.data?.board.runs.filter(run => run.codexSessionId &&
    (!week || new Date(run.startedAt) >= new Date(week + "T00:00:00")) && !displayed.codexSessions?.some(record =>
      record.deviceId === run.deviceId && record.codexSessionId === run.codexSessionId)) ?? [];
  const { countOpen } = useTodoCompletionView();
  const tabCounts = {
    tasks: tasks.data?.board.tasks.filter(t => t.status === "running" || t.status === "queued").length || undefined,
    document: undefined,
    agent: undefined,
    todos: countOpen(thread.todos, thread.id),
    changes: (live.count ?? 0) + mainCommits.length || undefined,
    weekly: undefined,
    codex: (displayed.codexSessions?.length ?? 0) + taskRuns.length
  };
  const successors = waitingThreads(snapshot.workThreads, thread.id);
  const configurationLabel = thread.provisioning?.error ? "Edit & retry" : "Configuration";
  const browserWorkspaces = documentBrowserWorkspaces(snapshot, thread.id);
  const openWorkspaceDialog = useWorkbenchStore((state) => state.openWorkspaceDialog);
  const document = threadDocumentAutosave(thread);
  const state = useSyncExternalStore(document.subscribe, document.getSnapshot);
  const appendSummary = (record: WorkspaceChangeRecord): void => {
    const content = `${document.getSnapshot().content.trimEnd()}\n\n${workspaceChangesMarkdown(record)}`;
    if (content.length > MAX_WORK_THREAD_DOCUMENT_LENGTH) { toast.error("Document is too large to add this summary."); return; }
    document.edit(content);
    setTab("document");
    void document.flush();
  };
  const openBrowser = async (url: string, workspaceId: string, fromDialog = false): Promise<void> => {
    if (opening.current) return;
    opening.current = true;
    setOpeningBrowser(true);
    setLinkError("");
    try {
      const latest = await window.desktop.snapshot();
      const workspace = documentBrowserWorkspaces(latest, thread.id).find((item) => item.id === workspaceId);
      if (!workspace) throw new Error("This workspace is no longer available. Choose a ready workspace in an active work thread.");
      const browser = await window.desktop.createBrowser({ workspaceId, url });
      await document.flush();
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      setLinkRequest(null);
      const store = useWorkbenchStore.getState();
      store.setActiveSession(workspaceId, browser.id);
      store.openWorkspace(workspace);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "") : String(cause);
      if (fromDialog) setLinkError(message);
      else toast.error(message);
    } finally {
      opening.current = false;
      setOpeningBrowser(false);
    }
  };
  useEffect(() => {
    void document.flush();
    return () => { void document.flush(); };
  }, [document]);
  return (
    <section className="thread-document-page">
      <header className={`thread-document-header ${onClose ? "no-drag" : "drag"}`}
        onPointerOver={positionHeaderTooltip} onPointerMove={positionHeaderTooltip} onFocus={positionHeaderTooltip}>
        {!onClose && <SidebarReopenButton />}
        <div className="thread-document-title"><FileText size={17} /><div><h1 title={thread.name}>{thread.name}</h1></div></div>
        <div className="thread-document-actions no-drag">
          <span className={`document-save-status ${state.status}`} role="status" aria-live="polite">
            {state.status === "saved" ? <><Check size={13} /> Saved</> : state.status === "conflict" ? "Document changed" : state.status === "error" ? "Save failed" : <><Loader2 className="spinning" size={13} /> {state.status === "saving" ? "Saving…" : "Unsaved changes"}</>}
          </span>
          {(thread.status === "pending" || (!onClose && thread.status === "active" && thread.environment && snapshot.workspaces.some(w => w.workThreadId === thread.id))) && <WorkThreadOpenButton threadId={thread.id} snapshot={snapshot} beforeOpen={async () => {
            await document.flush();
            if (["error", "conflict"].includes(document.getSnapshot().status)) throw new Error("Save the document before opening a workspace. Your draft is kept on this device.");
          }} />}
          {thread.status !== "finished" && <button className={!onClose && thread.status === "planned" ? "button" : "icon-button"} data-tooltip="Plan previous work thread" aria-label="Plan previous work thread" onClick={() => planNextThread(snapshot, thread, true)}><CalendarMinus size={16} />{!onClose && thread.status === "planned" && "Plan previous"}</button>}
          {thread.status !== "finished" && <button type="button" className="icon-button" data-tooltip="Plan next work thread" aria-label="Plan next work thread" onClick={() => planNextThread(snapshot, thread)}><CalendarPlus size={16} aria-hidden="true" /></button>}
          {thread.status === "active" && <button className="icon-button" data-tooltip="Pending work thread" aria-label="Pending work thread" onClick={() => useWorkbenchStore.getState().openPendingWorkThread(thread.id)}><Pause size={16} /></button>}
          {thread.status === "planned" && <button type="button" className="icon-button" data-tooltip="Delete work thread" aria-label="Delete work thread"
            onClick={() => setDeleting(true)}><Trash2 size={16} aria-hidden="true" /></button>}
          {thread.status === "finished" && <WorkThreadContinueButton thread={thread} threads={snapshot.workThreads} />}
          {(thread.status === "active" || thread.status === "pending") && <button className="icon-button" data-tooltip="Finish work thread" aria-label="Finish work thread" onClick={() => useWorkbenchStore.getState().openFinishWorkThread(thread.id)}><CircleCheck size={16} /></button>}
          <WorkThreadAge thread={thread} iconOnly />
          {thread.status !== "finished" && <button type="button" className="icon-button" data-tooltip={configurationLabel} aria-label={configurationLabel}
            disabled={Boolean(thread.provisioning && !thread.provisioning.error)} onClick={() => openConfiguration(thread.id)}><Settings2 size={16} aria-hidden="true" /></button>}
          {thread.status !== "finished" && <button type="button" className={`icon-button ${thread.autonomousExecution?.enabled ? "active" : ""}`} data-tooltip="Autonomous execution" aria-label="Autonomous execution" onClick={() => setAutonomySettings(true)}><Bot size={16} aria-hidden="true" /></button>}
          {!onClose && thread.status === "active" && <button className="button" onClick={() => openWorkspaceDialog(thread.id)}><Plus size={14} /> New Workspace</button>}
        </div>
        {onClose && (backToList
          ? <button className="button thread-document-close" onClick={onClose}><ArrowLeft size={14} /> Back to list</button>
          : <button className="icon-button thread-document-close" onClick={onClose} aria-label="Close document" data-tooltip="Close document"><X size={16} /></button>)}
      </header>
      <WorkThreadStateBanner thread={thread} threads={snapshot.workThreads} />
      <WorkspaceSetupStatus thread={thread} />
      {successors.length > 0 && <details className="thread-completion no-drag">
        <summary>Next work threads ({successors.length})</summary>
        <div className="thread-successors">{successors.map((next) => <button type="button" key={next.id} onClick={() => useWorkbenchStore.getState().setWorkThreadFilter(next.id)}>
          {next.name} · {next.plan?.mode === "automatic" ? "Automatic" : "Manual"}
        </button>)}</div>
      </details>}
      {thread.completion && <details className="thread-completion no-drag">
        <summary>{thread.status !== "finished" ? "Last finish" : "Finished"}: {thread.completion.outcome === "completed" ? "Completed" : "Cancelled"} · <time dateTime={thread.completion.finishedAt}>{new Date(thread.completion.finishedAt).toLocaleString()}</time></summary>
        <p className="selectable">{thread.completion.note || "No note provided."}</p>
      </details>}
      {thread.lastPending?.endedAt && <details className="thread-completion no-drag"><summary>Last pending · {new Date(thread.lastPending.startedAt).toLocaleString()} – {new Date(thread.lastPending.endedAt).toLocaleString()}</summary><p className="selectable">{thread.lastPending.note || "No note provided."}</p></details>}
      {thread.status === "finished" && !thread.completion && <p className="thread-completion no-drag">Finished{thread.finishedAt ? ` · ${thread.finishedAtEstimated ? "Estimated " : ""}${new Date(thread.finishedAt).toLocaleString()}` : ""}</p>}
      {tab !== "agent" && <Reminder reminder={reminder} open={() => { void document.flush(); setTab("agent"); }} />}
      <div className="thread-document-toolbar no-drag">
        <div className="segmented" role="tablist" aria-label="Work thread content" onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const current = contentTabs.findIndex(({ id }) => id === tab);
          const offset = event.key === "ArrowRight" ? 1 : -1;
          const index = event.key === "Home" ? 0 : event.key === "End" ? contentTabs.length - 1
            : (current + offset + contentTabs.length) % contentTabs.length;
          const next = contentTabs[index]!.id;
          void document.flush();
          setTab(next);
          event.currentTarget.querySelector<HTMLButtonElement>(`[id="${next}-tab-${thread.id}"]`)?.focus();
        }}>
          {contentTabs.map(({ id, label }) => {
            const count = tabCounts[id];
            const text = count === undefined ? label : `${label} (${count})`;
            return <button key={id} type="button" role="tab" title={id === "document" ? "Markdown document" : text} aria-label={text}
              tabIndex={tab === id || (secondary && id === "document") ? 0 : -1} id={`${id}-tab-${thread.id}`} aria-controls={`${id}-panel-${thread.id}`}
              aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => {
                if (id !== "document") void document.flush();
                setTab(id);
              }}>
              <span>{label}{id === "agent" && reminder.data?.unread && tab !== "agent" ? " •" : ""}{count !== undefined && <> <span className="thread-document-tab-count">{count}</span></>}</span>
            </button>;
          })}
        </div>
        <button type="button" className={`icon-button thread-more ${secondary ? "selected" : ""}`} id={`more-tab-${thread.id}`}
          aria-label="More thread views" aria-expanded={!!more} aria-haspopup="menu" title={thread.ongoing ? "Weekly Review, Changes and Codex sessions" : "Changes and Codex sessions"}
          onClick={e => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMore({x:rect.left, y:rect.bottom + 4, opener:e.currentTarget});
          }}>
          {secondary && <span>{secondary.label}{tabCounts[secondary.id] !== undefined && ` (${tabCounts[secondary.id]})`}</span>}<Ellipsis size={15}/>
        </button>

        {more && <AgentMenu anchor={more} close={() => setMore(undefined)}>
          {availableTabs.map(({id,label}) => <button key={id} role="menuitemradio" aria-checked={tab === id}
            onClick={() => { void document.flush(); setTab(id); setMore(undefined); more.opener.focus(); }}>
            {label}{tabCounts[id] !== undefined && ` (${tabCounts[id]})`} {tab === id && <Check size={14}/>}
          </button>)}
        </AgentMenu>}
      </div>
      {state.status === "conflict" && <div className="document-save-error no-drag"><span role="alert">The saved document changed. Your draft is still in the editor.</span>
        <details><summary>Review saved version</summary><pre className="document-conflict-preview">{state.savedVersion?.content || "(Empty document)"}</pre>
          <button className="button" onClick={document.useSavedVersion}>Discard draft and use saved version</button>
          <button className="button" onClick={document.keepDraft}>Replace saved version with draft</button>
        </details>
      </div>}
      {state.status === "error" && <div className="document-save-error no-drag" role="alert"><span>{state.error}. Your draft is kept on this device.</span><button className="button" onClick={() => void document.flush()}>Retry save</button></div>}
      <section hidden={tab !== "document"} role="tabpanel" id={`document-panel-${thread.id}`} aria-labelledby={`document-tab-${thread.id}`} className="thread-document-editor no-drag" aria-label="Work thread document" onBlur={() => void document.flush()} onClickCapture={(event) => {
        const link = event.target instanceof Element ? event.target.closest("a") : null;
        const href = link?.getAttribute("href");
        if (!href || href.startsWith("#")) return;
        event.preventDefault();
        event.stopPropagation();
        if (opening.current || linkRequest) return;
        if (/^mailto:/i.test(href)) {
          void window.desktop.openDocumentLink(href).catch(() => toast.error("Could not open this link."));
          return;
        }
        if (!/^https?:/i.test(href)) { toast.error("Use an http, https, or email link."); return; }
        let url: string;
        try { url = normalizeBrowserUrl(href); }
        catch { toast.error("Enter an HTTP or HTTPS address without credentials."); return; }
        if (thread.status !== "active") { toast.error("Activate this work thread before opening links in Browser."); return; }
        if (!browserWorkspaces.length) { toast.error("Create or repair a workspace in this work thread before opening links in Browser."); return; }
        if (browserWorkspaces.length === 1) { void openBrowser(url, browserWorkspaces[0]!.id); return; }
        setLinkError("");
        setLinkRequest({ url, workspaceId: browserWorkspaces[0]!.id });
      }}>
        <MarkdownEditor key={thread.id} document={document} autoFocus={autoFocus} />
      </section>
      {tab === "agent" && <div className="thread-agent no-drag" role="tabpanel" id={`agent-panel-${thread.id}`}
        aria-labelledby={`agent-tab-${thread.id}`} ><Briefing key={thread.id} thread={thread} snapshot={snapshot} reminder={reminder} onSource={(kind) => {
          if (kind === "todo") setTab("todos");
          else if (kind === "commit") setTab("changes");
          else if (kind === "session") setTab("codex");
          else if (kind === "archive" && thread.ongoing) setTab("weekly");
          else setTab("document");
        }}/></div>}
      {tab === "tasks" && (tasks.data
        ? <ThreadTasks snapshot={snapshot} key={thread.id} thread={thread} view={tasks.data} settings={() => setAutonomySettings(true)}/>
        : <p role="status">{tasks.error?.message || "Loading tasks…"}</p>)}
      {tab === "todos" && <div className="thread-todos-panel" role="tabpanel" id={`todos-panel-${thread.id}`} aria-labelledby={`todos-tab-${thread.id}`}>
        <div className="thread-todos-history">
          <TodoHistoryButton showHistory={showTodoHistory} onClick={() => setShowTodoHistory((visible) => !visible)} />
        </div>
        <TodoList thread={thread} showHistory={showTodoHistory} />
      </div>}
      {thread.ongoing && tab === "weekly" && <WeeklyReview thread={thread} snapshot={snapshot} />}
      {tab === "changes" && <div className="thread-changes-panel no-drag" role="tabpanel" id={`changes-panel-${thread.id}`} aria-labelledby={`more-tab-${thread.id}`}>
        {live.panel}
        {mainCommits.length > 0 && <section className="creation-workspace">
          <strong>Main workspace commits</strong>
          <CommitList repository={{ commits: mainCommits }} inline />
        </section>}
        {(thread.commitTrackingGaps ?? []).filter(gap => !week || !endWeek || trackingGapInWeek(gap, week, endWeek)).map(gap =>
          <p key={gap.deviceId + gap.startedAt} className="workspace-change-warning">Main commit tracking {gap.endedAt ? "was" : "is"} unavailable on {gap.deviceName}.</p>)}
        <SavedChanges key={thread.id + thread.status} thread={displayed} appendSummary={appendSummary} />
        {!live.panel && !displayed.workspaceChanges?.length && !mainCommits.length && <p className="creation-note">No workspace changes yet.</p>}
      </div>}
      {tab === "codex" && <div className="codex-sessions-panel no-drag" role="tabpanel" id={`codex-panel-${thread.id}`} aria-labelledby={`more-tab-${thread.id}`}><CodexSessionList runs={taskRuns} thread={displayed} snapshot={snapshot} /></div>}
      {deleting && <DeleteWorkThreadDialog thread={thread} onClose={() => setDeleting(false)} onDeleted={onClose} />}
      {autonomySettings && <AutonomousExecutionDialog tasks={tasks.data} thread={thread} snapshot={snapshot} onClose={() => setAutonomySettings(false)} />}
      {linkRequest && <div onKeyDown={(event) => event.stopPropagation()}>
        <Modal open title="Open link in Browser" description="Choose a workspace for this link." busy={openingBrowser}
          submitLabel="Open" submitDisabled={!browserWorkspaces.some((workspace) => workspace.id === linkRequest.workspaceId)}
          onClose={() => { if (!opening.current) setLinkRequest(null); }}
          onSubmit={(event) => { event.preventDefault(); void openBrowser(linkRequest.url, linkRequest.workspaceId, true); }}>
          <Field label="Link"><input value={linkRequest.url} readOnly title={linkRequest.url} /></Field>
          <Field label="Workspace"><select value={linkRequest.workspaceId} disabled={openingBrowser} onChange={(event) => { setLinkRequest({ ...linkRequest, workspaceId: event.target.value }); setLinkError(""); }}>
            {!browserWorkspaces.some((workspace) => workspace.id === linkRequest.workspaceId) && <option value={linkRequest.workspaceId} disabled>Workspace unavailable</option>}
            {browserWorkspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name} · {snapshot.projects.find((project) => project.id === workspace.projectId)?.name ?? "Unknown project"} · {snapshot.devices.find((device) => device.id === workspace.deviceId)?.name ?? "Unknown device"}</option>)}
          </select></Field>
          {linkError && <div className="field"><small className="field-error selectable" role="alert">{linkError}</small></div>}
        </Modal>
      </div>}
    </section>
  );
}

function SavedChanges({ thread, appendSummary }: { thread: WorkThread; appendSummary: (record: WorkspaceChangeRecord) => void }) {
  if (!thread.workspaceChanges?.length) return null;
  const finalIds = new Set(thread.status === "finished" ? thread.completion?.workspaceIds : []);
  const atFinish: WorkspaceChangeRecord[] = [];
  const history: WorkspaceChangeRecord[] = [];
  for (const record of [...thread.workspaceChanges].reverse()) {
    (finalIds.has(record.workspaceId) ? atFinish : history).push(record);
  }

  const renderRecord = (record: WorkspaceChangeRecord) => <section key={record.workspaceId} className="creation-workspace">
    <div className="creation-workspace-heading"><strong>{record.name}</strong><span>{record.outcome === "deleted" ? "Deleted" : record.outcome === "failed" ? "Deletion failed" : "Result unconfirmed"}</span></div>
    <p>{record.projectName} · {record.deviceName}</p>
    {record.error && <p className="creation-error">{record.error}</p>}
    <WorkspaceChangeDetails inspection={record} inline />
    <button type="button" className="button" onClick={() => appendSummary(record)}>Add summary to Doc</button>
  </section>;

  return <>
    {atFinish.length > 0 && <><strong>Workspaces at Finish</strong>{atFinish.map(renderRecord)}</>}
    {history.length > 0 && <details className="thread-change-history">
      <summary><strong>History ({history.length})</strong></summary>
      {history.map(renderRecord)}
    </details>}
  </>;
}
