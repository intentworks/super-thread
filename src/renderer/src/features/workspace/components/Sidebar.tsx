import { useTodoCompletionView } from "../todo-completion";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { flushDocuments } from "../document-autosave";
import { DeleteWorkThreadDialog } from "./DeleteWorkThreadDialog";
import { desktopError } from "../desktop-error";
import { useShallow } from "zustand/react/shallow";
import { planNextThread } from "../work-thread-draft";
import { planDescription } from "./WorkThreadPlanFields";
import { WorkThreadContinueButton } from "./WorkThreadState";
import { useOnboardingStore } from "../../../state/onboarding-store";
import { ArrowUpRight, Columns3, ListFilter, ListTodo, Pause, CalendarPlus, CircleCheck, ChevronDown, ChevronRight, ChevronUp, FolderGit2, Laptop, Layers, MonitorCog, PanelLeftClose, Pencil, Plus, Server, Settings, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { workThreadColors } from "@/shared/domain";
import type { SetWorkThreadColorInput, AppSnapshot, ReorderWorkThreadsInput, WorkThread, Workspace } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { sidebarThreadStatuses, sidebarWorkThreads, workspaceProjectName } from "../selection";
import { EditWorkspaceDialog } from "./EditWorkspaceDialog";
import { WorkThreadAge } from "./WorkThreadAge";
import { RenameWorkThreadDialog } from "./RenameWorkThreadDialog";
import { ActivityList } from "./ActivityList";
import { PinIcon } from "./PinIcon";

const sidebarTabs = [
  { id: "workThreads", label: "Threads", description: "Work threads and their workspaces" },
  { id: "workspaces", label: "Standalone", description: "Workspaces outside of work threads" }
] as const;

interface WorkThreadMenuState {
  thread: WorkThread;
  x: number;
  y: number;
}

interface WorkspaceMenuState {
  workspace: Workspace;
  x: number;
  y: number;
}

export function Sidebar({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const { scope, activeWorkspaceId, sidebarCollapsed, sidebarWidth, sidebarView, sidebarTab, expandedThreadIds } =
    useWorkbenchStore(useShallow(state => ({
      scope: state.scope, activeWorkspaceId: state.activeWorkspaceId, sidebarCollapsed: state.sidebarCollapsed,
      sidebarWidth: state.sidebarWidth, sidebarView: state.sidebarView, sidebarTab: state.sidebarTab, expandedThreadIds: state.expandedThreadIds
    })));
  const {
    setSidebarView,
    setSidebarTab,
    showAllWorkspaces,
    showAllProjects,
    showAllWorkThreads,
    showAllDevices,
    showAllTodos,
    showAgentTasks,
    setWorkThreadFilter,
    openWorkspace,
    setSidebarCollapsed,
    setSidebarWidth,
    toggleThreadExpanded,
    openWorkspaceDialog,
    openDialog,
    showSettings,
    showOnboarding
  } = useWorkbenchStore.getState();
  const onboarding = useOnboardingStore((state) => state.progress);
  const workspaceOverviewSelected = scope.type === "all-workspaces" && !activeWorkspaceId;
  const resizing = useRef(false);
  const draggedThreadId = useRef<string | null>(null);
  const reorderBusy = useRef(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [draggingThreadId, setDraggingThreadId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<ReorderWorkThreadsInput | null>(null);
  const threadMenuRef = useRef<HTMLDivElement>(null);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const [deletingThread, setDeletingThread] = useState<WorkThread>();
  const [threadMenu, setThreadMenu] = useState<WorkThreadMenuState | null>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState<WorkspaceMenuState | null>(null);
  const [editingWorkspaceId, setEditingWorkspaceId] = useState<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [threadMenuBusy, setThreadMenuBusy] = useState(false);
  const [footerExpanded, setFooterExpanded] = useState(false);
  const FooterChevron = footerExpanded ? ChevronDown : ChevronUp;
  const footerToggleLabel = footerExpanded ? "Collapse sidebar navigation" : "Expand sidebar navigation";
  const sidebarThreads = useMemo(() => sidebarWorkThreads(snapshot.workThreads), [snapshot.workThreads]);
  const standaloneWorkspaces = snapshot.workspaces.filter((workspace) => workspace.workThreadId === undefined)
    .sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)));
  const { countOpen } = useTodoCompletionView();
  const incompleteTodoCount = snapshot.workThreads.reduce((count, thread) => count + countOpen(thread.todos, thread.id),
    countOpen(snapshot.standaloneTodos));
  const [workspacePinBusy, setWorkspacePinBusy] = useState(false);
  const editingWorkspace = snapshot.workspaces.find((workspace) => workspace.id === editingWorkspaceId);
  const renamingThread = snapshot.workThreads.find((thread) => thread.id === renamingThreadId);

  useEffect(() => {
    const move = (event: PointerEvent): void => { if (resizing.current) setSidebarWidth(event.clientX); };
    const up = (): void => { resizing.current = false; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [setSidebarWidth]);

  useEffect(() => {
    if (!threadMenu && !workspaceMenu) return;
    const close = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!threadMenuRef.current?.contains(target)) setThreadMenu(null);
      if (!workspaceMenuRef.current?.contains(target)) setWorkspaceMenu(null);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === "Escape") { setThreadMenu(null); setWorkspaceMenu(null); }
    };
    const closeOnBlur = (): void => { setThreadMenu(null); setWorkspaceMenu(null); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", closeOnEscape);
    window.addEventListener("blur", closeOnBlur);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", closeOnEscape);
      window.removeEventListener("blur", closeOnBlur);
    };
  }, [threadMenu, workspaceMenu]);

  const openThreadMenu = (event: React.MouseEvent, thread: WorkThread): void => {
    event.preventDefault();
    const width = 220;
    const height = 350;
    setWorkspaceMenu(null);
    setThreadMenu({
      thread,
      x: Math.max(6, Math.min(event.clientX, window.innerWidth - width - 6)),
      y: Math.max(6, Math.min(event.clientY, window.innerHeight - height - 6))
    });
  };

  const openWorkspaceMenu = (event: React.MouseEvent, workspace: Workspace): void => {
    event.preventDefault();
    if (workspace.status === "creating") return;
    const width = 220;
    const height = workspace.workThreadId === undefined ? 80 : 44;
    setThreadMenu(null);
    setWorkspaceMenu({
      workspace,
      x: Math.max(6, Math.min(event.clientX, window.innerWidth - width - 6)),
      y: Math.max(6, Math.min(event.clientY, window.innerHeight - height - 6))
    });
  };

  const editWorkspace = (): void => {
    const workspace = workspaceMenu?.workspace;
    if (!workspace) return;
    setWorkspaceMenu(null);
    setEditingWorkspaceId(workspace.id);
  };

  const renameThread = (): void => {
    const thread = threadMenu?.thread;
    if (!thread) return;
    setThreadMenu(null);
    setRenamingThreadId(thread.id);
  };

  const setPinned = async (thread: WorkThread, pinned: boolean): Promise<void> => {
    if (threadMenuBusy) return;
    setThreadMenu(null);
    if (thread.pinned === pinned) return;
    setThreadMenuBusy(true);
    try {
      await window.desktop.setWorkThreadPinned({ id: thread.id, pinned });
    } catch (error) {
      toast.error(desktopError(error));
    } finally {
      setThreadMenuBusy(false);
    }
  };

  const setThreadColor = async (input: SetWorkThreadColorInput): Promise<void> => {
    if (threadMenuBusy) return;
    setThreadMenu(null);
    setThreadMenuBusy(true);
    try {
      await window.desktop.setWorkThreadColor(input);
    } catch (error) {
      toast.error(desktopError(error));
    } finally {
      setThreadMenuBusy(false);
    }
  };

  const setWorkspacePinned = async (workspace: Workspace, pinned: boolean): Promise<void> => {
    if (workspacePinBusy || workspace.status === "creating") return;
    setWorkspaceMenu(null);
    setWorkspacePinBusy(true);
    try {
      await window.desktop.setWorkspacePinned({ id: workspace.id, pinned });
    } catch (error) {
      toast.error(desktopError(error));
    } finally {
      setWorkspacePinBusy(false);
    }
  };

  const clearDrag = (): void => {
    draggedThreadId.current = null;
    setDraggingThreadId(null);
    setDropTarget(null);
  };

  const reorderThread = async (input: ReorderWorkThreadsInput): Promise<void> => {
    if (reorderBusy.current) return;
    reorderBusy.current = true;
    try {
      await window.desktop.reorderWorkThreads(input);
    } catch (error) {
      toast.error(desktopError(error));
    } finally {
      reorderBusy.current = false;
    }
  };

  const threadDropTarget = (event: React.DragEvent<HTMLDivElement>, thread: WorkThread): ReorderWorkThreadsInput | null => {
    const source = sidebarThreads.find((item) => item.id === draggedThreadId.current);
    if (!source || thread.status === "finished" || source.status !== thread.status || source.color !== thread.color || source.id === thread.id || source.pinned !== thread.pinned || reorderBusy.current) return null;
    const row = event.currentTarget.querySelector(".thread-row")!.getBoundingClientRect();
    return { id: source.id, targetId: thread.id, placement: event.clientY < row.top + row.height / 2 ? "before" : "after" };
  };

  const workspaceRow = (workspace: Workspace, inScope: boolean): React.ReactNode => {
    const isCurrent = activeWorkspaceId === workspace.id && inScope;
    const device = snapshot.devices.find((item) => item.id === workspace.deviceId);
    const standalone = workspace.workThreadId === undefined;
    const Icon = standalone && workspace.pinned ? Layers : device?.type === "remote" ? Server : Laptop;
    const projectName = workspaceProjectName(snapshot, workspace);
    const deviceName = device?.name ?? "Unknown device";
    const context = `${deviceName} · ${projectName}`;
    const row = (
      <button key={workspace.id} className={`workspace-tree-row ${isCurrent ? "selected" : ""}`} aria-current={isCurrent ? "page" : undefined} title={`${workspace.name}\n${context}`} aria-label={`Workspace: ${workspace.name}, Device: ${deviceName}, Project: ${projectName}`} onContextMenu={(event) => openWorkspaceMenu(event, workspace)} onClick={() => openWorkspace(workspace)}>
        <Icon size={13} aria-hidden="true" />
        <span className="workspace-tree-label">
          <strong>{workspace.name}</strong>
          <small className="workspace-tree-context">
            <span className="workspace-tree-device">{deviceName}</span>
            <span className="workspace-tree-separator" aria-hidden="true">·</span>
            <span className="workspace-tree-project">{projectName}</span>
          </small>
        </span>
      </button>
    );
    return standalone ? <div key={workspace.id} className="standalone-workspace-row" onContextMenu={(event) => openWorkspaceMenu(event, workspace)}>
      {row}
      <SidebarPinButton name={`Workspace: ${workspace.name}`} pinned={Boolean(workspace.pinned)} disabled={workspacePinBusy || workspace.status === "creating"} onToggle={() => void setWorkspacePinned(workspace, !workspace.pinned)} />
    </div> : row;
  };

  const threadRow = (thread: WorkThread): React.ReactNode => {
    const workspaces = snapshot.workspaces.filter((workspace) => workspace.workThreadId === thread.id);
    const isExpanded = expandedThreadIds.includes(thread.id);
    const isSelected = scope.type === "work-thread" && scope.id === thread.id;
    const isCurrent = isSelected && !activeWorkspaceId;
    const pending = thread.status === "pending";
    const planned = thread.status === "planned";
    const active = thread.status === "active";
    const canExpand = active && workspaces.length > 0;
    const status = planned ? "Planned" : pending ? "Pending" : "Active";
    const tooltip = `${thread.name} · ${status} · ${thread.color ?? "No color"}${planned || thread.plan ? " · " + planDescription(thread, snapshot.workThreads) : ""}${pending && thread.lastPending?.note ? `\n${thread.lastPending.note}` : ""}`;
    return (
      <div
        className={`thread-tree ${draggingThreadId === thread.id ? "dragging" : ""} ${dropTarget?.targetId === thread.id ? `drop-${dropTarget.placement}` : ""}`}
        key={thread.id}
        onDragOver={(event) => {
          const target = threadDropTarget(event, thread);
          if (target) {
            event.preventDefault();
            event.dataTransfer.dropEffect = "move";
          } else event.dataTransfer.dropEffect = "none";
          setDropTarget(target);
        }}
        onDrop={(event) => {
          const target = threadDropTarget(event, thread);
          event.preventDefault();
          clearDrag();
          if (target) void reorderThread(target);
        }}
      >
        <div className={`thread-row ${pending ? "is-pending" : planned ? "is-planned" : ""} ${isCurrent ? "selected" : isSelected ? "contains-current" : ""}`} onContextMenu={(event) => openThreadMenu(event, thread)}
          draggable
          onDragStart={(event) => {
            if (reorderBusy.current) { event.preventDefault(); return; }
            setThreadMenu(null);
            setWorkspaceMenu(null);
            draggedThreadId.current = thread.id;
            setDraggingThreadId(thread.id);
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("application/x-superthread-work-thread", thread.id);
          }}
          onDragEnd={clearDrag}
        >
          {canExpand ? <button className="thread-disclosure" onClick={() => toggleThreadExpanded(thread.id)} aria-label={`${isExpanded ? "Collapse" : "Expand"} ${thread.name}`} aria-expanded={isExpanded} aria-controls={`sidebar-thread-${thread.id}`}>
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button> : <span className="thread-disclosure" aria-hidden="true" />}
          <button className="thread-scope" title={tooltip} aria-label={`Work thread: ${thread.name}, ${status}, ${thread.color ?? "No color"}`} aria-current={isCurrent ? "page" : undefined} onKeyDown={(event) => {
            if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            const group = sidebarThreads.filter((item) => item.status === thread.status && item.pinned === thread.pinned && item.color === thread.color);
            const index = group.findIndex((item) => item.id === thread.id);
            const target = group[index + (event.key === "ArrowUp" ? -1 : 1)];
            if (target) void reorderThread({ id: thread.id, targetId: target.id, placement: event.key === "ArrowUp" ? "before" : "after" });
          }} onClick={() => setWorkThreadFilter(thread.id)}><span className={`thread-color thread-color-${thread.color ?? "none"}`} aria-hidden="true" /><em>{thread.name}</em>{(active || thread.ongoing) && <WorkThreadAge thread={thread} compact />}</button>
          <SidebarPinButton name={`Work thread: ${thread.name}`} pinned={thread.pinned} disabled={threadMenuBusy} onToggle={() => void setPinned(thread, !thread.pinned)} />
        </div>
        {active && <div id={`sidebar-thread-${thread.id}`} className="thread-children" hidden={!isExpanded}>
          {workspaces.length === 0 && <p className="thread-empty">No workspaces</p>}
          {workspaces.map((workspace) => workspaceRow(workspace, isSelected))}
        </div>}
      </div>
    );
  };

  return (
    <aside className={`sidebar ${sidebarWidth < 216 ? "is-compact" : ""}`} inert={sidebarCollapsed}
      style={{ width: sidebarWidth, minWidth: sidebarWidth, marginLeft: sidebarCollapsed ? -sidebarWidth : 0 }}>
      <div className={`sidebar-title drag ${sidebarWidth < 216 ? "is-compact" : ""}`}>
        <div className="sidebar-title-actions no-drag">
          <button type="button" className="sidebar-activity-toggle" aria-label="Activity view" title="Activity view" aria-pressed={sidebarView === "activity"} onClick={() => {
            clearDrag(); setThreadMenu(null); setWorkspaceMenu(null);
            setSidebarView(sidebarView === "activity" ? "workspace" : "activity");
          }}><ListFilter size={15} aria-hidden="true" /></button>
          <button type="button" className="sidebar-collapse" onClick={() => setSidebarCollapsed(true)} aria-label="Hide sidebar" title="Hide sidebar"><PanelLeftClose size={15} aria-hidden="true" /></button>
        </div>
      </div>
      <div className="sidebar-agent no-drag">
        <button className={scope.type === "agent-tasks" ? "scope-row selected" : "scope-row"}
          aria-current={scope.type === "agent-tasks" ? "page" : undefined} onClick={showAgentTasks}>
          <span><Columns3 size={15} aria-hidden="true" /><em>Agent Tasks</em></span>
        </button>
      </div>
      {sidebarView === "activity" ? <ActivityList snapshot={snapshot} /> : <>
      <div className="sidebar-tabs no-drag" role="tablist" aria-label="Sidebar content">
        {sidebarTabs.map((tab, index) => <button key={tab.id} ref={(node) => { tabRefs.current[index] = node; }} type="button" role="tab" id={`sidebar-tab-${tab.id}`} aria-selected={sidebarTab === tab.id} aria-controls={`sidebar-panel-${tab.id}`} title={tab.description} tabIndex={sidebarTab === tab.id ? 0 : -1} onClick={() => {
          clearDrag(); setThreadMenu(null); setWorkspaceMenu(null); setSidebarTab(tab.id);
        }} onKeyDown={(event) => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? sidebarTabs.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + sidebarTabs.length) % sidebarTabs.length;
          tabRefs.current[next]?.click(); tabRefs.current[next]?.focus();
        }}>{tab.label}</button>)}
      </div>
      <nav className="sidebar-lists no-drag" aria-label="Work threads and standalone workspaces" onDragOver={(event) => {
        if (!draggedThreadId.current) return;
        const panel = event.currentTarget.querySelector<HTMLElement>(".sidebar-panel:not([hidden])")!;
        const bounds = panel.getBoundingClientRect();
        if (event.clientY < bounds.top + 28) panel.scrollTop -= 10;
        else if (event.clientY > bounds.bottom - 28) panel.scrollTop += 10;
      }} onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
      }}>
        <div className="sidebar-panel sidebar-scroll" role="tabpanel" id="sidebar-panel-workThreads" aria-labelledby="sidebar-tab-workThreads" hidden={sidebarTab !== "workThreads"}>
          <SidebarListToolbar createLabel="New work thread" onCreate={() => openDialog("workThread")}>
            <button type="button" className="sidebar-view-all" onClick={showAllWorkThreads} aria-current={scope.type === "all-work-threads" ? "page" : undefined} title="All work threads, including Finished">All threads<ArrowUpRight size={12} aria-hidden="true" /></button>
          </SidebarListToolbar>
          <div className="scope-list thread-list">
            {sidebarThreads.length === 0 && <p className="sidebar-empty">No work threads</p>}
            {sidebarThreadStatuses.map(status => {
              const threads = sidebarThreads.filter(thread => thread.status === status);
              if (threads.length === 0) return null;
              return <section key={status} className="thread-status-section" aria-labelledby={`sidebar-status-${status}`}>
                <h3 id={`sidebar-status-${status}`} className="thread-status-heading">{status === "active" ? "Active" : status === "planned" ? "Planned" : "Pending"}</h3>
                {threads.map(threadRow)}
              </section>;
            })}
          </div>
        </div>
        <div className="sidebar-panel sidebar-scroll" role="tabpanel" id="sidebar-panel-workspaces" aria-labelledby="sidebar-tab-workspaces" hidden={sidebarTab !== "workspaces"}>
          <SidebarListToolbar createLabel="New standalone workspace" onCreate={() => openWorkspaceDialog()}>
            <h2 className="sidebar-list-title">Workspaces</h2>
          </SidebarListToolbar>
          <div className="scope-list">
            {standaloneWorkspaces.length === 0 && <div className="sidebar-empty sidebar-empty-action">
              <strong>No standalone workspaces</strong>
              <p>Create a workspace without a work thread.</p>
              <button type="button" className="button" onClick={() => openWorkspaceDialog()}><Plus size={14} aria-hidden="true" /> New Workspace</button>
            </div>}
            {standaloneWorkspaces.map((workspace) => workspaceRow(workspace, scope.type === "all-workspaces" || scope.type === "project"))}
          </div>
        </div>
      </nav>
      </>}
      <div className="sidebar-footer no-drag">
        <ServerConnection />
        {onboarding?.status === "active" && <button type="button" className={`scope-row ${scope.type === "onboarding" ? "selected" : ""}`} aria-current={scope.type === "onboarding" ? "page" : undefined} onClick={showOnboarding}><span><CircleCheck size={15} aria-hidden="true" /><em>Continue Setup</em></span></button>}
        <nav id="sidebar-footer-links" aria-label="Workspaces, todos, projects and devices" hidden={!footerExpanded}>
          <button type="button" className={`scope-row ${workspaceOverviewSelected ? "selected" : ""}`} aria-current={workspaceOverviewSelected ? "page" : undefined} title="Standalone workspaces and workspaces in active threads" onClick={showAllWorkspaces}>
            <span><Layers size={15} aria-hidden="true" /><em>Workspaces</em></span>
          </button>
          <button type="button" className={`scope-row ${scope.type === "all-todos" ? "selected" : ""}`} aria-current={scope.type === "all-todos" ? "page" : undefined} onClick={showAllTodos}><span><ListTodo size={15} aria-hidden="true" /><em>Todos</em></span><b aria-label={`${incompleteTodoCount} incomplete todos`}>{incompleteTodoCount}</b></button>
          <button type="button" className={`scope-row ${scope.type === "all-projects" ? "selected" : ""}`} aria-current={scope.type === "all-projects" ? "page" : undefined} onClick={showAllProjects}><span><FolderGit2 size={15} aria-hidden="true" /><em>Projects</em></span></button>
          <button type="button" className={`scope-row ${scope.type === "all-devices" ? "selected" : ""}`} aria-current={scope.type === "all-devices" ? "page" : undefined} onClick={showAllDevices}><span><MonitorCog size={15} aria-hidden="true" /><em>Devices</em></span></button>
        </nav>
        <div className="sidebar-footer-controls">
          <button type="button" className="scope-row sidebar-settings" data-settings-entry onClick={showSettings}><span><Settings size={15} aria-hidden="true" /><em>Settings</em></span><kbd>⌘ ,</kbd></button>
          <button type="button" className="icon-button sidebar-footer-toggle" aria-expanded={footerExpanded} aria-controls="sidebar-footer-links"
            aria-label={footerToggleLabel} title={footerToggleLabel} onClick={() => setFooterExpanded((expanded) => !expanded)}>
            <FooterChevron size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      {threadMenu && <div
        ref={threadMenuRef}
        className="work-thread-context-menu no-drag"
        role="menu"
        aria-label={`${threadMenu.thread.name} actions`}
        style={{ left: threadMenu.x, top: threadMenu.y }}
      >
        <div className="thread-color-picker" role="group" aria-label="Color tag">
          {[null, ...workThreadColors].map((color) => <button key={color ?? "none"} type="button"
            className={`thread-color-option thread-color-${color ?? "none"}`} title={color ?? "No color"}
            aria-label={`${color ?? "No color"} tag`} aria-pressed={(threadMenu.thread.color ?? null) === color}
            disabled={threadMenuBusy} onClick={() => void setThreadColor({ id: threadMenu.thread.id, color })}>
            <span aria-hidden="true" />
          </button>)}
        </div>
        <div className="context-menu-separator" />
        <button type="button" disabled={threadMenuBusy} onClick={renameThread}><Pencil size={13} /><span>Rename work thread…</span></button>
        <div className="context-menu-separator" />
        <button type="button" disabled={threadMenuBusy} onClick={() => void setPinned(threadMenu.thread, !threadMenu.thread.pinned)}>
          <PinIcon pinned={!threadMenu.thread.pinned} />
          <span>{threadMenu.thread.pinned ? "Unpin work thread" : "Pin work thread"}</span>
        </button>
        <div className="context-menu-separator" />
        <button type="button" disabled={threadMenuBusy} onClick={() => { planNextThread(snapshot, threadMenu.thread, true); setThreadMenu(null); }}><CalendarPlus size={13} /><span>Plan previous thread…</span></button>
        <button type="button" disabled={threadMenuBusy} onClick={() => { planNextThread(snapshot, threadMenu.thread); setThreadMenu(null); }}><CalendarPlus size={13} /><span>Plan next work thread…</span></button>
        {threadMenu.thread.status === "planned" && <button type="button" className="danger-button" disabled={threadMenuBusy}
          onClick={() => { setDeletingThread(threadMenu.thread); setThreadMenu(null); }}><Trash2 size={13} /><span>Delete work thread…</span></button>}
        {threadMenu.thread.status !== "planned" && <button type="button" disabled={threadMenuBusy} onClick={() => { const id = threadMenu.thread.id; setThreadMenu(null); useWorkbenchStore.getState().openFinishWorkThread(id); }}><CircleCheck size={13} /><span>Finish work thread…</span></button>}
        {threadMenu.thread.status === "active" ? <button type="button" disabled={threadMenuBusy} onClick={() => { const id = threadMenu.thread.id; setThreadMenu(null); useWorkbenchStore.getState().openPendingWorkThread(id); }}><Pause size={13} /><span>Pending work thread…</span></button> : <WorkThreadContinueButton thread={threadMenu.thread} threads={snapshot.workThreads} onSuccess={() => setThreadMenu(null)} />}
      </div>}
      {workspaceMenu && <div
        ref={workspaceMenuRef}
        className="work-thread-context-menu no-drag"
        role="menu"
        aria-label={`${workspaceMenu.workspace.name} actions`}
        style={{ left: workspaceMenu.x, top: workspaceMenu.y }}
      >
        {workspaceMenu.workspace.workThreadId === undefined && <button type="button" disabled={workspacePinBusy || workspaceMenu.workspace.status === "creating"} onClick={() => void setWorkspacePinned(workspaceMenu.workspace, !workspaceMenu.workspace.pinned)}><PinIcon pinned={!workspaceMenu.workspace.pinned} /><span>{workspaceMenu.workspace.pinned ? "Unpin workspace" : "Pin workspace"}</span></button>}
        <button type="button" onClick={editWorkspace}><Pencil size={13} /><span>Edit workspace…</span></button>
      </div>}
      <div className="sidebar-resize no-drag" onPointerDown={(event) => { resizing.current = true; event.currentTarget.setPointerCapture(event.pointerId); }} />
      <EditWorkspaceDialog snapshot={snapshot} workspace={editingWorkspace} onClose={() => setEditingWorkspaceId(null)} />
      {deletingThread && <DeleteWorkThreadDialog thread={deletingThread} onClose={() => setDeletingThread(undefined)} />}
      <RenameWorkThreadDialog thread={renamingThread} onClose={() => setRenamingThreadId(null)} />
    </aside>
  );
}

function SidebarListToolbar({ children, createLabel, onCreate }: {
  children: ReactNode;
  createLabel: string;
  onCreate(): void;
}): React.ReactNode {
  return (
    <div className="sidebar-list-toolbar">
      {children}
      <button type="button" className="mini-action" onClick={onCreate} title={createLabel} aria-label={createLabel}><Plus size={14} aria-hidden="true" /></button>
    </div>
  );
}

function SidebarPinButton({ name, pinned, disabled, onToggle }: {
  name: string;
  pinned: boolean;
  disabled: boolean;
  onToggle(): void;
}): React.ReactNode {
  return <button type="button" className="sidebar-pin no-drag" aria-label={`Pin ${name}`} aria-pressed={pinned} aria-disabled={disabled} title={pinned ? "Pinned · Click to unpin" : "Not pinned · Click to pin"} onClick={() => { if (!disabled) onToggle(); }}><PinIcon pinned={pinned} /></button>;
}

function ServerConnection() {
  const client = useQueryClient();
  const { data } = useQuery({
    queryKey: ["server-mode"],
    queryFn: () => window.desktop.serverMode({action: "status"}),
    refetchInterval: 5000
  });
  const offline = data?.mode === "server" && data.online === false;
  useEffect(() => {
    if (!offline) return;
    const retry = async () => {
      try {
        const status = await window.desktop.serverMode({action: "check"});
        client.setQueryData(["server-mode"], status);
        await client.invalidateQueries({queryKey:["snapshot"]});
        await flushDocuments();
      } catch { /* Drafts remain available while the connection recovers. */ }
    };
    const timer = setInterval(() => void retry(), 30000);
    window.addEventListener("online", retry);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", retry);
    };
  }, [offline, client]);
  if (!data || data.mode === "local") return null;
  return <small className="settings-hint" role="status">{offline ? "Server offline · cached records" :
    data.mode === "server" ? "Server · " + data.host : "Switch pending · open Settings"}</small>;
}
