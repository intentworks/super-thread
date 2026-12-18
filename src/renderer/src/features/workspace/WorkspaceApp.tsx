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
  const workspace = !settingsOpen && page.type === "workspace" && page.workspace.status === "ready" && !page.workspace.deletion ? page.workspace : undefined;
  const preparation = useWorkspaceDeviceInitialization(workspace?.id);
  const state = snapshot.deviceInitializations?.find(initialization => initialization.deviceId === workspace?.deviceId);
  const device = snapshot.devices.find(item => item.id === workspace?.deviceId);
  useWorkspaceEvents(preparation.blocked);
  return (
    <WorkThreadAgeProvider settings={snapshot.settings}>
      <WorkbenchFrame
        blocked={preparation.blocked}
        settings={settingsOpen ? <SettingsPage settings={snapshot.settings} /> : null}
        sidebar={<Sidebar snapshot={snapshot} />}
        dialogs={preparation.blocked ? null : <WorkspaceDialogs snapshot={snapshot} />}
      >
        <WorkspaceContent page={page} snapshot={snapshot} visible={!settingsOpen} blocked={preparation.blocked} />
      </WorkbenchFrame>
      {workspace && preparation.blocked && (preparation.error || state?.status !== "ready") &&
        <DeviceInitializationDialog workspace={workspace.name} device={device?.name}
          step={state && "step" in state ? state.step : undefined} error={preparation.error} retry={preparation.retry}
          back={() => useWorkbenchStore.getState().showAllWorkspaces()} />}
      <PluginPrompts blocked={preparation.blocked} />
    </WorkThreadAgeProvider>
  );
}
