import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { Box } from "lucide-react";
import type { ReactNode } from "react";
import type { AppSnapshot } from "@/shared/domain";
import { useWorkbenchStore } from "../../state/workbench-store";
import { WorkbenchFrame } from "../../workbench/WorkbenchFrame";
import { WorkspaceDialogs } from "./components/Dialogs";
import { SettingsPage } from "./components/SettingsPage";
import { Sidebar } from "./components/Sidebar";
import { WorkThreadAgeProvider } from "./components/WorkThreadAge";
import { WorkspaceContent } from "./components/WorkspaceContent";
import { DeviceInitializationDialog, useWorkspaceDeviceInitialization } from "./components/DeviceInitializationDialog";
import { PluginPrompts } from "../plugins/PluginPrompts";
import { useDocumentAutosaveLifecycle } from "./document-autosave";
import { useOnboarding } from "./use-onboarding";
import { useThreadProvisioning } from "./use-thread-provisioning";
import { useWorkThreadCreationLifecycle } from "./use-work-thread-creation";
import { useWorkspaceEvents } from "./use-workspace-events";
import { Modal } from "./components/Modal";
import { useWeeklyDocument } from "./use-weekly-document";
import { useWorkspacePage } from "./use-workspace-page";

export function WorkspaceApp(): ReactNode {
  const { data: snapshot, error } = useQuery({ queryKey: ["snapshot"], queryFn: () => window.desktop.snapshot() });
  useThreadProvisioning(snapshot?.workThreads);
  useWorkThreadCreationLifecycle();
  useOnboarding(snapshot);
  useDocumentAutosaveLifecycle(snapshot?.workThreads);
  if (error) throw error;
  if (!snapshot) return <div className="boot-screen drag"><div className="boot-logo"><Box size={22} /><span /></div></div>;
  return <LoadedWorkbench snapshot={snapshot} />;
}

function LoadedWorkbench({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const settingsOpen = useWorkbenchStore(state => state.settingsOpen);
  const page = useWorkspacePage(snapshot);
  const scope = useWorkbenchStore(state => state.scope);
  const drawerThreadId = useWorkbenchStore(state => state.weeklyDrawerThreadId);
  const threadId = page.type === "document" ? page.thread.id : page.type === "workspace"
    ? page.workspace.workThreadId : page.type === "all-work-threads" ? drawerThreadId : undefined;
  const thread = !settingsOpen ? snapshot.workThreads.find(item => item.id === threadId) : undefined;
  const rollover = useWeeklyDocument(thread, page.type === "all-work-threads" ? drawerThreadId
    : page.type === "workspace" && scope.type !== "work-thread" ? page.workspace.id : scope);
  const workspace = !rollover.blocked && !settingsOpen && page.type === "workspace" && page.workspace.status === "ready" && !page.workspace.deletion ? page.workspace : undefined;
  const deviceInitializationId = useWorkbenchStore(state => state.deviceInitializationId);
  const preparation = useWorkspaceDeviceInitialization(deviceInitializationId ? undefined : workspace?.id, deviceInitializationId);
  const deviceId = deviceInitializationId ?? workspace?.deviceId;
  useEffect(() => {
    if (deviceInitializationId && !preparation.blocked) useWorkbenchStore.setState({ deviceInitializationId: undefined });
  }, [deviceInitializationId, preparation.blocked]);
  const state = snapshot.deviceInitializations?.find(initialization => initialization.deviceId === deviceId);
  const device = snapshot.devices.find(item => item.id === deviceId);
  const blocked = rollover.blocked || preparation.blocked;
  useWorkspaceEvents(blocked);
  return (
    <WorkThreadAgeProvider settings={snapshot.settings}>
      <WorkbenchFrame
        blocked={blocked}
        settings={settingsOpen ? <SettingsPage snapshot={snapshot} /> : null}
        sidebar={<Sidebar snapshot={snapshot} />}
        dialogs={blocked ? null : <WorkspaceDialogs snapshot={snapshot} />}
      >
        <WorkspaceContent page={page} snapshot={snapshot} visible={!settingsOpen} blocked={blocked} />
      </WorkbenchFrame>
      {(workspace || deviceInitializationId) && preparation.blocked &&
        <DeviceInitializationDialog workspace={workspace?.name ?? "Remote device"} device={device?.name}
          step={state && "step" in state ? state.step : undefined} error={preparation.error} retry={preparation.retry} skip={preparation.skip}
          back={() => deviceInitializationId ? useWorkbenchStore.setState({ deviceInitializationId: undefined }) : useWorkbenchStore.getState().showAllWorkspaces()} />}
      {rollover.blocked && <Modal open busy={!rollover.error} title={rollover.error ? "Could not switch weekly document" : "Switching weekly document…"}
        description={thread?.name} onClose={() => useWorkbenchStore.getState().showAllWorkspaces()} footer={rollover.error ? <>
          <button type="button" className="button" onClick={() => useWorkbenchStore.getState().showAllWorkspaces()}>Back</button>
          {rollover.conflict ? <>
            <button type="button" className="button" onClick={rollover.conflict.useSaved}>Archive saved version</button>
            <button type="button" className="button primary" onClick={rollover.conflict.keepDraft}>Save and archive my draft</button>
          </> : <button type="button" className="button primary" onClick={rollover.retry}>Retry</button>}
        </> : false}>
        <p role={rollover.error ? "alert" : "status"}>{rollover.error ?? "Saving previous weeks and opening this week’s document."}</p>
      </Modal>}
      <PluginPrompts blocked={blocked} />
    </WorkThreadAgeProvider>
  );
}
