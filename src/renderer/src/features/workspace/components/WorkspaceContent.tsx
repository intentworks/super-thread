import { AlertTriangle, FolderGit2, Plus, Server } from "lucide-react";
import { AgentSlot, PersonalAgentPage, type AgentTarget } from "./PersonalAgent";
import { useState, type ReactNode } from "react";
import type { AppSnapshot } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";
import type { WorkspacePage } from "../use-workspace-page";
import { DeviceList } from "./DeviceList";
import { OnboardingGuide } from "./OnboardingGuide";
import { ProjectList } from "./ProjectList";
import { AllTodos } from "./TodoList";
import { WorkThreadDocument } from "./WorkThreadDocument";
import { WorkThreadList } from "./WorkThreadList";
import { WorkThreadStateBanner } from "./WorkThreadState";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { WorkspaceList } from "./WorkspaceList";
import { WorkspaceTerminals } from "./WorkspaceTerminals";

export function WorkspaceContent({ page, snapshot, visible, blocked }: { page: WorkspacePage; snapshot: AppSnapshot; visible: boolean; blocked: boolean }): ReactNode {
  const workspace = page.type === "workspace" ? page.workspace : undefined;
  const [target, setTarget] = useState<AgentTarget>();
  return <AgentSlot.Provider value={setTarget}>
    <PersonalAgentPage snapshot={snapshot} global={!blocked && page.type === "personal-agent"} target={blocked ? undefined : target}/>
    {!blocked && <PageContent page={page} snapshot={snapshot} />}
    <WorkspaceTerminals snapshot={snapshot} active={visible && !blocked && workspace?.status === "ready" ? workspace : undefined} />
  </AgentSlot.Provider>;
}

function PageContent({ page, snapshot }: { page: WorkspacePage; snapshot: AppSnapshot }): ReactNode {
  switch (page.type) {
    case "personal-agent": return null; // Kept mounted alongside page content.
    case "onboarding": return <OnboardingGuide snapshot={snapshot} />;
    case "all-todos": return <AllTodos snapshot={snapshot} />;
    case "all-projects": return <ProjectList snapshot={snapshot} />;
    case "all-work-threads": return <WorkThreadList snapshot={snapshot} />;
    case "all-devices": return <DeviceList snapshot={snapshot} />;
    case "all-workspaces": return <WorkspaceList snapshot={snapshot} />;
    case "document": return <WorkThreadDocument key={page.thread.id} thread={page.thread} snapshot={snapshot} />;
    case "empty-project": return <EmptyWorkspace title={page.title} hasProjects={snapshot.projects.length > 0} />;
    case "workspace": return <WorkspaceDetail key={page.workspace.id} page={page} snapshot={snapshot} />;
  }
}

function WorkspaceDetail({ page, snapshot }: { page: Extract<WorkspacePage, { type: "workspace" }>; snapshot: AppSnapshot }): ReactNode {
  const collapsed = useWorkbenchStore(state => state.workspaceDocumentCollapsed);
  const { workspace, thread } = page;
  const ready = workspace.status === "ready";
  return <>
    <WorkspaceHeader snapshot={snapshot} workspace={workspace} />
    {!ready && <div className="workspace-error">
      <AlertTriangle size={28} />
      <h3>{workspace.status === "creating" ? "Creating workspace…" : "Workspace creation failed"}</h3>
      <p className="selectable">{workspace.error}</p>
    </div>}
    {thread?.status === "pending" && (collapsed || !ready) &&
      <WorkThreadStateBanner thread={thread} threads={snapshot.workThreads} />}
  </>;
}

function EmptyWorkspace({ title, hasProjects }: { title: string; hasProjects: boolean }): ReactNode {
  const action = hasProjects ? "New Workspace" : "Add Project";
  const open = (): void => {
    const store = useWorkbenchStore.getState();
    if (hasProjects) store.openWorkspaceDialog();
    else store.openDialog("project");
  };
  return (
    <main className="empty-workspace">
      <div className="empty-titlebar drag">
        <SidebarReopenButton /><span className="no-drag">{title}</span>
        <button className="button primary no-drag" onClick={open}><Plus size={14} /> {action}</button>
      </div>
      <section>
        <div className="empty-art"><Server size={28} /><span /><FolderGit2 size={28} /></div>
        <h1>{hasProjects ? "Create your first workspace" : "Add a project folder"}</h1>
        <p>{hasProjects ? "Choose a project and device, then use its main checkout or create an isolated worktree." : "Add a folder with or without Git, or clone a repository."}</p>
        <button className="button primary large" onClick={open}><Plus size={15} /> {action}</button>
      </section>
    </main>
  );
}
