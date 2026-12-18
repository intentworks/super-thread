import { FILE_PREVIEW_PLUGIN_ID } from "@/shared/plugins/file-preview";
import { desktopError } from "../desktop-error";
import { PluginPage } from "../../plugins/PluginPage";
import { usePlugins } from "../../plugins/use-plugins";
import { PluginActions } from "../../plugins/PluginActions";
import { usePluginAction } from "../../plugins/PluginResultDialog";
import { ChevronDown, Code2, FolderOpen, GitPullRequest, MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { AppSnapshot, Workspace } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";
import { EditWorkspaceDialog } from "./EditWorkspaceDialog";
import { WorkspaceFilesDialog } from "./WorkspaceFilesDialog";
import { mergeRequestIsRunning } from "@/shared/merge-request";
import { parseGitRemote } from "@/shared/git-hosting";
import { useMergeRequestOperation } from "../merge-request-queries";

export function WorkspaceHeader({ snapshot, workspace }: { snapshot: AppSnapshot; workspace: Workspace }): React.ReactNode {
  const [details, setDetails] = useState(false);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [openingInVSCode, setOpeningInVSCode] = useState(false);
  const detailsButton = useRef<HTMLButtonElement>(null);
  const detailsPopover = useRef<HTMLDivElement>(null);
  const menuAnchor = useRef<HTMLDivElement>(null);
  const restoreMenuFocus = (event: Event): void => {
    const trigger = menuAnchor.current?.querySelector("button");
    if (!trigger || trigger.closest("[inert], [hidden]")) return;
    event.preventDefault();
    trigger.focus();
  };
  const pluginList = usePlugins();
  const previewEnabled = pluginList.data?.some(item => item.manifest.id === FILE_PREVIEW_PLUGIN_ID && item.enabled);
  const [pluginModal, setPluginModal] = useState<string>();
  const plugin = usePluginAction(workspace, restoreMenuFocus);
  const scope = useWorkbenchStore(state => state.scope);
  const openWorkspaceDialog = useWorkbenchStore(state => state.openWorkspaceDialog);
  const workThread = snapshot.workThreads.find((item) => item.id === workspace.workThreadId);
  const project = snapshot.projects.find((item) => item.id === workspace.projectId);
  const device = snapshot.devices.find((item) => item.id === workspace.deviceId);
  const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
  const canOpenMergeRequest = workspace.status === "ready" && checkout?.isGit !== false && Boolean(checkout);
  const requestLabel = project?.repositoryUrl && parseGitRemote(project.repositoryUrl)?.suggestedProvider === "github" ? "PR" : "MR";
  const operation = useMergeRequestOperation(workspace.id);
  const creatingMergeRequest = mergeRequestIsRunning(operation.data);
  const sessions = snapshot.sessions.filter((session) => session.workspaceId === workspace.id);
  const activeCount = sessions.filter((session) => session.status === "running" && session.activityStatus === "busy").length;
  const waitingCount = sessions.filter((session) => session.activityStatus === "waiting-input").length;
  const failedRestoreCount = sessions.filter((session) => session.status === "restore-failed").length;
  const attentionCount = activeCount + waitingCount + failedRestoreCount;
  const sessionSummary = `${activeCount} running · ${waitingCount} waiting · ${failedRestoreCount} restore failed`;
  useEffect(() => {
    if (!details && !menu) return;
    const closeFloatingPanels = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (details && !detailsButton.current?.contains(target) && !detailsPopover.current?.contains(target)) setDetails(false);
      if (menu && !menuAnchor.current?.contains(target)) setMenu(false);
    };
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (details) detailsButton.current?.focus();
      if (menu) menuAnchor.current?.querySelector("button")?.focus();
      setDetails(false);
      setMenu(false);
    };
    window.addEventListener("pointerdown", closeFloatingPanels);
    window.addEventListener("keydown", closeOnEscape);
    return () => {
      window.removeEventListener("pointerdown", closeFloatingPanels);
      window.removeEventListener("keydown", closeOnEscape);
    };
  }, [details, menu]);
  const openInVSCode = async (): Promise<void> => {
    setMenu(false);
    setOpeningInVSCode(true);
    try {
      await window.desktop.openWorkspaceInVSCode(workspace.id);
    } catch (error) {
      toast.error(desktopError(error));
    } finally {
      setOpeningInVSCode(false);
    }
  };
  const remove = (): void => {
    setMenu(false);
    useWorkbenchStore.getState().openDeleteWorkspace(workspace.id);
  };
  const openMergeRequest = (): void => {
    setMenu(false);
    menuAnchor.current?.querySelector("button")?.focus();
    useWorkbenchStore.getState().openMergeRequest(workspace.id);
  };
  return (
    <header className="workspace-header drag">
      <SidebarReopenButton />
      <button ref={detailsButton} className="workspace-identity no-drag" aria-label="Workspace details" aria-expanded={details} title={`${workspace.name} · ${device?.name ?? ""} · ${workspace.branch}`} onClick={() => { setDetails((open) => !open); setMenu(false); }}>
        <strong title={workspace.name}>{workspace.name}</strong>
        <ChevronDown size={14} className={details ? "rotated" : ""} />
        <span className="workspace-context"><span>·</span><span title={device?.name}>{device?.name}</span>{workspace.branch && <><span>·</span><span title={workspace.branch}>{workspace.branch}</span></>}</span>
      </button>
      {attentionCount > 0 && <div className="session-summary no-drag" role="img" aria-label={sessionSummary} title={sessionSummary}><i className={failedRestoreCount ? "failed" : waitingCount ? "waiting" : "busy"} /><span>{attentionCount}</span></div>}
      <div className="header-actions no-drag">
        <div ref={menuAnchor} className="menu-anchor"><button className="icon-button" onClick={() => { setMenu((open) => !open); setDetails(false); }} aria-label="Workspace actions" title="Workspace actions" aria-expanded={menu}><MoreHorizontal size={17} /></button>{menu && <div className="context-menu">
          <button disabled={workspace.status !== "ready" || Boolean(workspace.deletion)}
            onClick={() => { setMenu(false); setFilesOpen(true); }}><FolderOpen size={14} /> Files…</button>
          <button disabled={workspace.status !== "ready" || openingInVSCode} onClick={() => void openInVSCode()}><Code2 size={14} /> {openingInVSCode ? "Opening…" : "Open in VS Code"}</button>
          {canOpenMergeRequest && <button onClick={openMergeRequest}><GitPullRequest size={14} /> {creatingMergeRequest ? `View ${requestLabel} progress…` : `Push & create ${requestLabel}…`}</button>}
          <button onClick={() => { setMenu(false); openWorkspaceDialog(scope.type === "work-thread" ? scope.id : undefined); }}><Plus size={14} /> New Workspace</button>
          <button disabled={workspace.status === "creating"} onClick={() => { setMenu(false); setEditing(true); }}><Pencil size={14} /> Rename workspace…</button>
          {pluginList.data?.filter(item => item.enabled && item.manifest.apiVersion === 2 && item.manifest.display === "modal").map(({ manifest }) =>
            <button key={manifest.id} disabled={workspace.status !== "ready" || !!workspace.deletion || (!!workspace.workThreadId && workThread?.status !== "active")}
              onClick={() => { setMenu(false); setPluginModal(manifest.id); }}>{manifest.name}…</button>)}
          <PluginActions disabled={workspace.status !== "ready" || !!workspace.deletion} onRun={action => {
            setMenu(false);
            menuAnchor.current?.querySelector("button")?.focus();
            void plugin.run(action);
          }} />
          <div className="context-menu-separator" />
          <button className="danger" disabled={workspace.status === "creating" || creatingMergeRequest} onClick={() => void remove()}><Trash2 size={14} /> Delete workspace</button>
        </div>}</div>
      </div>
      {details && <div ref={detailsPopover} className="workspace-popover no-drag"><dl><div><dt>Work Thread</dt><dd>{workThread?.name ?? (workspace.workThreadId ? "Unknown work thread" : "Standalone")}</dd></div><div><dt>Project</dt><dd>{project?.name}</dd></div><div><dt>Device</dt><dd>{device?.name}</dd></div><div><dt>Type</dt><dd>{workspace.kind === "main" ? "Project directory" : "Worktree"}</dd></div>{workspace.branch && <><div><dt>Branch</dt><dd>{workspace.branch}</dd></div><div><dt>Base</dt><dd>{workspace.baseBranch}</dd></div></>}<div className="full"><dt>Path</dt><dd className="selectable">{workspace.path}</dd></div></dl></div>}
      {plugin.dialog}
      {pluginModal && <PluginPage key={pluginModal} workspace={workspace} modal
        plugin={pluginList.data?.find(item => item.manifest.id === pluginModal)}
        close={() => setPluginModal(undefined)} restoreFocus={restoreMenuFocus} />}
      {filesOpen && <WorkspaceFilesDialog workspace={workspace} preview={previewEnabled ? {
        open: path => window.desktop.plugins.filePreview.open({ workspaceId: workspace.id, path }),
        disabled: !!workspace.workThreadId && workThread?.status !== "active"
      } : undefined}
        onClose={() => setFilesOpen(false)} restoreFocus={restoreMenuFocus} />}
      {editing && <EditWorkspaceDialog snapshot={snapshot} workspace={workspace} onClose={() => setEditing(false)} />}
    </header>
  );
}
