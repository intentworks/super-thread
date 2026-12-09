import { ArrowRightLeft, ListFilter, ListTodo, Archive, CircleCheck, ChevronDown, ChevronLeft, ChevronRight, FolderGit2, Laptop, Layers3, MessagesSquare, MonitorCog, Pencil, Pin, Plus, Server, Settings } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { AppSnapshot, ReorderWorkThreadsInput, WorkThread, Workspace } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { sortedWorkThreads, visibleWorkspaces, workspaceProjectName } from "../selection";
import { EditWorkspaceDialog } from "./EditWorkspaceDialog";
import { WorkThreadAge } from "./WorkThreadAge";
import { RenameWorkThreadDialog } from "./RenameWorkThreadDialog";
import { threadsOfType, workThreadType } from "@/shared/work-thread-type";
import { WorkThreadTypeSelect } from "./WorkThreadTypeSelect";
import { ActivityList } from "./ActivityList";
import { standaloneTodosOfType } from "@/shared/todos";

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

const cleanError = (error: unknown): string => error instanceof Error
  ? error.message.replace(/^Error invoking remote method '[^']+': /, "")
  : String(error);

export function Sidebar({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const {
    scope,
    workThreadType: selectedType,
    switchWorkThreadType,
    activeWorkspaceId,
    sidebarCollapsed,
    sidebarWidth,
    sidebarView,
    setSidebarView,
    expandedThreadIds,
    collapsedSidebarSections,
    showAllWorkspaces,
    showAllProjects,
    showAllWorkThreads,
    showAllDevices,
    showAllTodos,
    setWorkThreadFilter,
    openWorkspace,
    setSidebarCollapsed,
    setSidebarWidth,
    toggleThreadExpanded,
    toggleSidebarSection,
    openWorkspaceDialog,
    openDialog
  } = useWorkbenchStore();
  const resizing = useRef(false);
  const draggedThreadId = useRef<string | null>(null);
  const reorderBusy = useRef(false);
  const [draggingThreadId, setDraggingThreadId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<ReorderWorkThreadsInput | null>(null);
  const threadMenuRef = useRef<HTMLDivElement>(null);
  const workspaceMenuRef = useRef<HTMLDivElement>(null);
  const [threadMenu, setThreadMenu] = useState<WorkThreadMenuState | null>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState<WorkspaceMenuState | null>(null);
  const [editingWorkspaceId, setEditingWorkspaceId] = useState<string | null>(null);
  const [renamingThreadId, setRenamingThreadId] = useState<string | null>(null);
  const [threadMenuBusy, setThreadMenuBusy] = useState(false);
  const typedThreads = useMemo(() => threadsOfType(snapshot.workThreads, selectedType), [snapshot.workThreads, selectedType]);
  const activeThreads = useMemo(() => sortedWorkThreads(typedThreads.filter((thread) => thread.status === "active")), [typedThreads]);
  const allActiveWorkspaces = useMemo(() => visibleWorkspaces(snapshot, { type: "all-workspaces" }), [snapshot]);
  const standaloneWorkspaces = snapshot.workspaces.filter((workspace) => workspace.workThreadId === undefined);
  const pinnedThreads = activeThreads.filter((thread) => thread.pinned);
  const pinnedWorkspaces = standaloneWorkspaces.filter((workspace) => workspace.pinned);
  const unpinnedWorkspaces = standaloneWorkspaces.filter((workspace) => !workspace.pinned);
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
    const height = 220;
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

  const setPinned = async (pinned: boolean): Promise<void> => {
    const thread = threadMenu?.thread;
    if (!thread) return;
    setThreadMenu(null);
    if (thread.pinned === pinned) return;
    setThreadMenuBusy(true);
    try {
      await window.desktop.setWorkThreadPinned({ id: thread.id, pinned });
    } catch (error) {
      toast.error(cleanError(error));
    } finally {
      setThreadMenuBusy(false);
    }
  };

  const archiveThread = async (): Promise<void> => {
    const thread = threadMenu?.thread;
    if (!thread) return;
    setThreadMenu(null);
    if (!confirm(`Archive “${thread.name}”?\n\nIts workspaces will be hidden from active views. Running terminal sessions will continue.`)) return;
    setThreadMenuBusy(true);
    try {
      await window.desktop.archiveWorkThread(thread.id);
      toast.success(`${thread.name} archived`);
    } catch (error) {
      toast.error(cleanError(error));
    } finally {
      setThreadMenuBusy(false);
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
      toast.error(cleanError(error));
    } finally {
      reorderBusy.current = false;
    }
  };

  const threadDropTarget = (event: React.DragEvent<HTMLDivElement>, thread: WorkThread): ReorderWorkThreadsInput | null => {
    const source = activeThreads.find((item) => item.id === draggedThreadId.current);
    if (!source || source.id === thread.id || source.pinned !== thread.pinned || reorderBusy.current) return null;
    const row = event.currentTarget.querySelector(".thread-row")!.getBoundingClientRect();
    return { id: source.id, targetId: thread.id, placement: event.clientY < row.top + row.height / 2 ? "before" : "after" };
  };

  const workspaceRow = (workspace: Workspace, inScope: boolean): React.ReactNode => {
    const isCurrent = activeWorkspaceId === workspace.id && inScope;
    const device = snapshot.devices.find((item) => item.id === workspace.deviceId);
    const Icon = workspace.pinned ? Layers3 : device?.type === "remote" ? Server : Laptop;
    const projectName = workspaceProjectName(snapshot, workspace);
    const deviceName = device?.name ?? "Unknown device";
    const context = `${deviceName} · ${projectName}`;
    return (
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
  };

  const threadRow = (thread: WorkThread): React.ReactNode => {
    const workspaces = snapshot.workspaces.filter((workspace) => workspace.workThreadId === thread.id);
    const isExpanded = expandedThreadIds.includes(thread.id);
    const isSelected = scope.type === "work-thread" && scope.id === thread.id;
    const isCurrent = isSelected && !activeWorkspaceId;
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
        <div className={`thread-row ${isCurrent ? "selected" : isSelected ? "contains-current" : ""}`} onContextMenu={(event) => openThreadMenu(event, thread)}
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
          <button className="thread-disclosure" onClick={() => toggleThreadExpanded(thread.id)} aria-label={`${isExpanded ? "Collapse" : "Expand"} ${thread.name}`}>
            {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
          <button className="thread-scope" aria-label={`Work thread: ${thread.name}`} aria-current={isCurrent ? "page" : undefined} onKeyDown={(event) => {
            if (!event.altKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            const group = activeThreads.filter((item) => item.pinned === thread.pinned);
            const index = group.findIndex((item) => item.id === thread.id);
            const target = group[index + (event.key === "ArrowUp" ? -1 : 1)];
            if (target) void reorderThread({ id: thread.id, targetId: target.id, placement: event.key === "ArrowUp" ? "before" : "after" });
          }} onClick={() => setWorkThreadFilter(thread.id)}><MessagesSquare size={14} aria-hidden="true" /><em title={thread.name}>{thread.name}</em><WorkThreadAge thread={thread} compact /></button>
        </div>
        {isExpanded && <div className="thread-children">
          {workspaces.length === 0 && <p className="thread-empty">No workspaces</p>}
          {workspaces.map((workspace) => workspaceRow(workspace, isSelected))}
        </div>}
      </div>
    );
  };

  if (sidebarCollapsed) return null;

  return (
    <aside className="sidebar" style={{ width: sidebarWidth, minWidth: sidebarWidth }}>
      <div className={`sidebar-title drag ${sidebarWidth < 216 ? "is-compact" : ""}`}>
        <WorkThreadTypeSelect value={selectedType} onChange={(value) => { clearDrag(); setThreadMenu(null); setWorkspaceMenu(null); switchWorkThreadType(value); }} />
        <div className="sidebar-title-actions no-drag">
          <button type="button" className="sidebar-activity-toggle" aria-label="Activity view" title="Activity view" aria-pressed={sidebarView === "activity"} onClick={() => {
            clearDrag(); setThreadMenu(null); setWorkspaceMenu(null);
            setSidebarView(sidebarView === "activity" ? "workspace" : "activity");
          }}><ListFilter size={16} aria-hidden="true" /></button>
          <button type="button" className="sidebar-collapse" onClick={() => setSidebarCollapsed(true)} aria-label="Hide sidebar" title="Hide sidebar"><ChevronLeft size={15} aria-hidden="true" /></button>
        </div>
      </div>
      {sidebarView === "activity" ? <ActivityList snapshot={snapshot} /> : <>
      <nav className="primary-scopes no-drag" aria-label="All items">
        <button className={`scope-row all ${scope.type === "all-workspaces" && !activeWorkspaceId ? "selected" : ""}`} onClick={showAllWorkspaces}><span><Layers3 size={15} /> <em title="All workspaces">All workspaces</em></span><b>{allActiveWorkspaces.length}</b></button>
        <button className={`scope-row all ${scope.type === "all-projects" ? "selected" : ""}`} onClick={showAllProjects}><span><FolderGit2 size={15} /> <em title="All projects">All projects</em></span><b>{snapshot.projects.length}</b></button>
        <button className={`scope-row all ${scope.type === "all-work-threads" ? "selected" : ""}`} onClick={showAllWorkThreads}><span><MessagesSquare size={15} /> <em title="All work threads">All work threads</em></span><b>{typedThreads.length}</b></button>
        <button className={`scope-row all ${scope.type === "all-todos" ? "selected" : ""}`} onClick={showAllTodos}><span><ListTodo size={15} /> <em title="All todos">All todos</em></span><b>{typedThreads.reduce((count, thread) => count + (thread.todos ?? []).filter((todo) => !todo.completedAt).length, 0) + standaloneTodosOfType(snapshot.standaloneTodos, selectedType).filter((todo) => !todo.completedAt).length}</b></button>
        <button className={`scope-row all ${scope.type === "all-devices" ? "selected" : ""}`} onClick={showAllDevices}><span><MonitorCog size={15} /> <em title="All devices">All devices</em></span><b>{snapshot.devices.length}</b></button>
      </nav>
      <nav className="sidebar-scroll no-drag" aria-label="Work threads and workspaces" onDragOver={(event) => {
        if (!draggedThreadId.current) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientY < bounds.top + 28) event.currentTarget.scrollTop -= 10;
        else if (event.clientY > bounds.bottom - 28) event.currentTarget.scrollTop += 10;
      }} onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropTarget(null);
      }}>
        <SidebarSectionHeading title="Pinned" listId="sidebar-pinned" collapsed={Boolean(collapsedSidebarSections.pinned)} onToggle={() => toggleSidebarSection("pinned")} />
        <div id="sidebar-pinned" className="scope-list thread-list" hidden={collapsedSidebarSections.pinned}>
          {pinnedThreads.length === 0 && pinnedWorkspaces.length === 0 && <p className="sidebar-empty">Right-click a work thread or workspace to pin it here.</p>}
          {pinnedThreads.map(threadRow)}
          {pinnedWorkspaces.map((workspace) => workspaceRow(workspace, scope.type === "all-workspaces" || scope.type === "project"))}
        </div>
        <div className="sidebar-separator" />
        <SidebarSectionHeading title="Work Threads" listId="sidebar-work-threads" collapsed={collapsedSidebarSections.workThreads} onToggle={() => toggleSidebarSection("workThreads")} createLabel="New work thread" onCreate={() => openDialog("workThread")} />
        <div id="sidebar-work-threads" className="scope-list thread-list" hidden={collapsedSidebarSections.workThreads}>
          {activeThreads.every((thread) => thread.pinned) && <p className="sidebar-empty">{activeThreads.length ? "All threads are pinned" : <>No active {selectedType === "work" ? "Work" : "Life"} threads</>}</p>}
          {activeThreads.filter((thread) => !thread.pinned).map(threadRow)}
        </div>
        <div className="sidebar-separator" />
        <SidebarSectionHeading title="Workspaces" listId="sidebar-workspaces" collapsed={collapsedSidebarSections.workspaces} onToggle={() => toggleSidebarSection("workspaces")} createLabel="New standalone workspace" onCreate={() => openWorkspaceDialog()} />
        <div id="sidebar-workspaces" className="scope-list" hidden={collapsedSidebarSections.workspaces}>
          {unpinnedWorkspaces.length === 0 && <p className="sidebar-empty">{standaloneWorkspaces.length ? "All workspaces are pinned" : "No standalone workspaces"}</p>}
          {unpinnedWorkspaces.map((workspace) => workspaceRow(workspace, scope.type === "all-workspaces" || scope.type === "project"))}
        </div>
      </nav>
      </>}
      <div className="sidebar-footer no-drag"><button className="scope-row" onClick={() => openDialog("settings")}><span><Settings size={15} /><em>Settings</em></span></button></div>
      {threadMenu && <div
        ref={threadMenuRef}
        className="work-thread-context-menu no-drag"
        role="menu"
        aria-label={`${threadMenu.thread.name} actions`}
        style={{ left: threadMenu.x, top: threadMenu.y }}
      >
        <button type="button" disabled={threadMenuBusy} onClick={renameThread}><Pencil size={13} /><span>Rename work thread…</span></button>
        <button type="button" disabled={threadMenuBusy} onClick={() => {
          const thread = threadMenu.thread;
          setThreadMenu(null);
          setThreadMenuBusy(true);
          void window.desktop.setWorkThreadType({ id: thread.id, type: workThreadType(thread) === "work" ? "life" : "work" }).catch((error) => toast.error(cleanError(error))).finally(() => setThreadMenuBusy(false));
        }}><ArrowRightLeft size={13} /><span>Move to {workThreadType(threadMenu.thread) === "work" ? "Life" : "Work"}</span></button>
        <div className="context-menu-separator" />
        <button type="button" disabled={threadMenuBusy} onClick={() => void setPinned(!threadMenu.thread.pinned)}>
          <Pin size={13} />
          <span>{threadMenu.thread.pinned ? "Unpin work thread" : "Pin work thread"}</span>
        </button>
        <div className="context-menu-separator" />
        <button type="button" disabled={threadMenuBusy} onClick={() => { const id = threadMenu.thread.id; setThreadMenu(null); useWorkbenchStore.getState().openFinishWorkThread(id); }}><CircleCheck size={13} /><span>Finish work thread…</span></button>
        <button type="button" disabled={threadMenuBusy} onClick={() => void archiveThread()}><Archive size={13} /><span>Archive work thread</span></button>
      </div>}
      {workspaceMenu && <div
        ref={workspaceMenuRef}
        className="work-thread-context-menu no-drag"
        role="menu"
        aria-label={`${workspaceMenu.workspace.name} actions`}
        style={{ left: workspaceMenu.x, top: workspaceMenu.y }}
      >
        {workspaceMenu.workspace.workThreadId === undefined && <button type="button" disabled={workspacePinBusy} onClick={() => {
          const workspace = workspaceMenu.workspace;
          setWorkspaceMenu(null);
          setWorkspacePinBusy(true);
          void window.desktop.setWorkspacePinned({ id: workspace.id, pinned: !workspace.pinned })
            .catch((error) => toast.error(cleanError(error)))
            .finally(() => setWorkspacePinBusy(false));
        }}><Pin size={13} /><span>{workspaceMenu.workspace.pinned ? "Unpin workspace" : "Pin workspace"}</span></button>}
        <button type="button" onClick={editWorkspace}><Pencil size={13} /><span>Edit workspace…</span></button>
      </div>}
      <div className="sidebar-resize no-drag" onPointerDown={(event) => { resizing.current = true; event.currentTarget.setPointerCapture(event.pointerId); }} />
      <EditWorkspaceDialog snapshot={snapshot} workspace={editingWorkspace} onClose={() => setEditingWorkspaceId(null)} />
      <RenameWorkThreadDialog thread={renamingThread} onClose={() => setRenamingThreadId(null)} />
    </aside>
  );
}

function SidebarSectionHeading({ title, listId, collapsed, onToggle, createLabel, onCreate }: {
  title: string;
  listId: string;
  collapsed: boolean;
  onToggle(): void;
  createLabel?: string;
  onCreate?(): void;
}): React.ReactNode {
  const Chevron = collapsed ? ChevronRight : ChevronDown;
  return (
    <div className="section-heading">
      <button type="button" className="sidebar-section-toggle" onClick={onToggle} aria-expanded={!collapsed} aria-controls={listId}><Chevron size={13} />{title}</button>
      {onCreate && <button type="button" className="mini-action" onClick={onCreate} title={createLabel} aria-label={createLabel}><Plus size={14} /></button>}
    </div>
  );
}

export function SidebarReopenButton(): React.ReactNode {
  const { sidebarCollapsed, setSidebarCollapsed } = useWorkbenchStore();
  if (!sidebarCollapsed) return null;

  return <button className="sidebar-reopen no-drag" onClick={() => setSidebarCollapsed(false)} aria-label="Show sidebar" title="Show sidebar"><ChevronRight size={16} /></button>;
}
