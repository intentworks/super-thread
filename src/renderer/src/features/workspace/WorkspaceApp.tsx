import { toast } from "sonner";
import { WorkThreadStateBanner } from "./components/WorkThreadState";
import { OnboardingGuide } from "./components/OnboardingGuide";
import { useOnboarding } from "./use-onboarding";
import { useWorkThreadCreationLifecycle } from "./use-work-thread-creation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Box, FolderGit2, Plus, Server } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import { SettingsPage } from "./components/SettingsPage";
import type { Workspace } from "@/shared/domain";
import { useWorkbenchStore } from "../../state/workbench-store";
import { Sidebar, SidebarReopenButton } from "./components/Sidebar";
import { TerminalPane } from "./components/TerminalPane";
import { WorkspaceDialogs } from "./components/Dialogs";
import { DeviceList } from "./components/DeviceList";
import { WorkspaceHeader } from "./components/WorkspaceHeader";
import { WorkThreadList } from "./components/WorkThreadList";
import { WorkspaceList } from "./components/WorkspaceList";
import { ProjectList } from "./components/ProjectList";
import { AllTodos } from "./components/TodoList";
import { WorkThreadDocument } from "./components/WorkThreadDocument";
import { WorkThreadAgeProvider } from "./components/WorkThreadAge";
import { useDocumentAutosaveLifecycle } from "./document-autosave";
import { visibleWorkspaces } from "./selection";
import { WorkspaceDocumentLayout } from "./components/WorkspaceDocumentLayout";

export function WorkspaceApp(): React.ReactNode {
  const { data: snapshot, error, isLoading } = useQuery({ queryKey: ["snapshot"], queryFn: () => window.desktop.snapshot() });
  const previousThreads = useRef(snapshot?.workThreads);
  useEffect(() => {
    if (!snapshot) return;
    for (const thread of snapshot.workThreads) {
      const previous = previousThreads.current?.find(t => t.id === thread.id);
      if (thread.provisioning?.error && previous?.provisioning?.error !== thread.provisioning.error) {
        toast.error(`${thread.name} · Workspace setup paused`, {
          action: { label: "Review", onClick: () => useWorkbenchStore.getState().setWorkThreadFilter(thread.id) }
        });
      } else if (thread.status === "active" && !thread.provisioning &&
        (previous?.provisioning && !previous.provisioning.error || previous?.status === "planned" && previous.environment?.workspaces.length)) {
        toast.success(`${thread.name} · Workspaces ready`);
      }
    }
    previousThreads.current = snapshot.workThreads;
  }, [snapshot]);
  const store = useWorkbenchStore();
  useWorkThreadCreationLifecycle();
  useOnboarding(snapshot);
  const client = useQueryClient();
  const scope = store.scope;
  const scopedThread = scope.type === "work-thread" ? snapshot?.workThreads.find((thread) => thread.id === scope.id) : undefined;
  useDocumentAutosaveLifecycle(snapshot?.workThreads);
  const documentThread = scope.type === "work-thread" && !store.activeWorkspaceId
    ? snapshot?.workThreads.find((thread) => thread.id === scope.id)
    : undefined;
  const filtered = useMemo(() => snapshot ? visibleWorkspaces(snapshot, scope) : [], [snapshot, scope]);
  const selected = filtered.find((workspace) => workspace.id === store.activeWorkspaceId);
  const active: Workspace | undefined = selected ?? (scope.type === "all-workspaces" ? undefined : filtered[0]);
  useEffect(() => {
    if (!snapshot) return;
    const validWorkspaces = new Set(snapshot.workspaces.map((workspace) => workspace.id));
    const current = useWorkbenchStore.getState();
    const activeSessionIds = Object.fromEntries(Object.entries(current.activeSessionIds).filter(([workspaceId]) => validWorkspaces.has(workspaceId)));
    if (Object.keys(activeSessionIds).length !== Object.keys(current.activeSessionIds).length) useWorkbenchStore.setState({ activeSessionIds });
    const currentScope = current.scope;
    if (currentScope.type === "work-thread" && !snapshot.workThreads.some((thread) => thread.id === currentScope.id)) current.showAllWorkThreads();
  }, [snapshot]);
  const hasSnapshot = Boolean(snapshot);
  const showingOverview = scope.type === "all-workspaces" && !selected;
  const showingWorkspace = scope.type !== "onboarding" && !showingOverview && !documentThread && scope.type !== "all-projects" && scope.type !== "all-work-threads" && scope.type !== "all-devices" && scope.type !== "all-todos";
  const showingTerminal = !store.settingsOpen && showingWorkspace && active?.status === "ready";

  useEffect(() => {
    if (showingOverview) {
      if (hasSnapshot && store.activeWorkspaceId) store.setActiveWorkspace(null);
      return;
    }
    if (documentThread) return;
    if (store.scope.type === "onboarding" || store.scope.type === "all-todos" || store.scope.type === "all-projects" || store.scope.type === "all-work-threads" || store.scope.type === "all-devices") return;
    if (active && active.id !== store.activeWorkspaceId) store.setActiveWorkspace(active.id);
    if (!active && store.activeWorkspaceId) store.setActiveWorkspace(null);
  }, [active?.id, store.scope.type, documentThread?.id, showingOverview, hasSnapshot, store.activeWorkspaceId]);
  useEffect(() => window.desktop.onBrowserCreated((tab) => {
    void client.invalidateQueries({ queryKey: ["snapshot"] }).then(() => {
      store.setActiveWorkspace(tab.workspaceId);
      store.setActiveSession(tab.workspaceId, tab.id);
    });
  }), [client]);
  useEffect(() => window.desktop.onFilePreviewCreated((tab) => {
    void client.invalidateQueries({ queryKey: ["snapshot"] }).then(() => {
      store.setActiveWorkspace(tab.workspaceId);
      store.setActiveSession(tab.workspaceId, tab.id);
    });
  }), [client]);
  useEffect(() => window.desktop.onMenuAction((action) => {
    if (useWorkbenchStore.getState().dialog) return;
    if (action === "settings") { store.showSettings(); return; }
    if (useWorkbenchStore.getState().settingsOpen) return;
    if (action === "new-work-thread") store.openDialog("workThread");
    if (action === "new-workspace") {
      const { scope, openWorkspaceDialog } = useWorkbenchStore.getState();
      openWorkspaceDialog(scope.type === "work-thread" ? scope.id : undefined);
    }
    if (action === "add-project") store.openDialog("project");
    if (action === "add-device") store.openDialog("device");
    if (action === "new-terminal" && showingTerminal && active) store.requestSessionCreate(active.id, "shell");
  }), [active?.id, showingTerminal]);

  const returnFocus = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!store.settingsOpen) return;
    return () => {
      requestAnimationFrame(() => {
        const target = returnFocus.current?.isConnected ? returnFocus.current : document.querySelector<HTMLElement>("[data-settings-entry]");
        target?.focus();
      });
    };
  }, [store.settingsOpen]);

  if (error) throw error;
  if (isLoading || !snapshot) return <div className="boot-screen drag"><div className="boot-logo"><Box size={22} /><span /></div></div>;
  const scopeTitle = scope.type === "project"
    ? snapshot.projects.find((item) => item.id === scope.id)?.name
    : scope.type === "work-thread"
      ? snapshot.workThreads.find((item) => item.id === scope.id)?.name
      : "All workspaces";
  return (
    <WorkThreadAgeProvider settings={snapshot.settings}>
      {store.settingsOpen && <SettingsPage settings={snapshot.settings} />}
      <div hidden={store.settingsOpen} inert={store.settingsOpen} onFocusCapture={(event) => { returnFocus.current = event.target; }} className={`app-frame ${store.sidebarCollapsed ? "sidebar-is-collapsed" : ""}`}>
      <Sidebar snapshot={snapshot} />
      <div className="workbench">
        {store.scope.type === "onboarding" ? <OnboardingGuide snapshot={snapshot} /> : store.scope.type === "all-todos" ? <AllTodos snapshot={snapshot} /> : store.scope.type === "all-projects" ? <ProjectList snapshot={snapshot} /> : store.scope.type === "all-work-threads" ? <WorkThreadList snapshot={snapshot} /> : store.scope.type === "all-devices" ? <DeviceList snapshot={snapshot} /> : showingOverview ? <WorkspaceList snapshot={snapshot} /> : documentThread ? <WorkThreadDocument key={documentThread.id} thread={documentThread} snapshot={snapshot} /> : <>
          {active ? <><WorkspaceHeader key={active.id} snapshot={snapshot} workspace={active} />{active.status !== "ready" && <div className="workspace-error"><AlertTriangle size={28} /><h3>{active.status === "creating" ? "Creating workspace…" : "Workspace creation failed"}</h3><p className="selectable">{active.error}</p></div>}</> : <EmptyWorkspace title={scopeTitle || "Workspaces"} hasProjects={snapshot.projects.length > 0} workThreadId={scope.type === "work-thread" ? scope.id : undefined} />}
        </>}
        {showingWorkspace && scopedThread?.status === "pending" && (store.workspaceDocumentCollapsed || active?.status !== "ready") && <WorkThreadStateBanner thread={scopedThread} threads={snapshot.workThreads} />}
        <WorkspaceDocumentLayout snapshot={snapshot} workspace={showingTerminal ? active : undefined}>
        <div className={`workspace-terminal-stack ${showingTerminal ? "active" : ""}`}>
          {snapshot.workspaces.filter((workspace) => workspace.status === "ready").map((workspace) => {
            const visible = showingTerminal && active?.id === workspace.id;
            return <div key={workspace.id} className={`workspace-terminal-view ${visible ? "active" : ""}`} aria-hidden={!visible}><TerminalPane snapshot={snapshot} workspace={workspace} visible={visible} /></div>;
          })}
        </div>
        </WorkspaceDocumentLayout>
      </div>
      <WorkspaceDialogs snapshot={snapshot} />
    </div></WorkThreadAgeProvider>
  );
}

function EmptyWorkspace({ title, hasProjects, workThreadId }: { title: string; hasProjects: boolean; workThreadId?: string }): React.ReactNode {
  const { openDialog, openWorkspaceDialog } = useWorkbenchStore();
  const action = hasProjects ? "New Workspace" : "Add Project";
  const open = (): void => {
    if (hasProjects) openWorkspaceDialog(workThreadId);
    else openDialog("project");
  };
  return (
    <main className="empty-workspace">
      <div className="empty-titlebar drag"><SidebarReopenButton /><span className="no-drag">{title}</span><button className="button primary no-drag" onClick={open}><Plus size={14} /> {action}</button></div>
      <section><div className="empty-art"><Server size={28} /><span /><FolderGit2 size={28} /></div><h1>{hasProjects ? "Create your first workspace" : "Add a project folder"}</h1><p>{hasProjects ? "Choose a project and device, then use its main checkout or create an isolated worktree." : "Add a folder with or without Git, or clone a repository."}</p><button className="button primary large" onClick={open}><Plus size={15} /> {action}</button></section>
    </main>
  );
}
