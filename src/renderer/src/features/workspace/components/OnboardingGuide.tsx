import { openGuidedDialog } from "./OnboardingHint";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, FolderGit2, Layers3, MessagesSquare, Server, Terminal } from "lucide-react";
import type { AppSnapshot } from "@/shared/domain";
import { useOnboardingStore } from "../../../state/onboarding-store";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { onboardingContext } from "../onboarding";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";
import { initialWorkspaceConfiguration } from "../workspace-configuration";

export function OnboardingGuide({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const { progress, update, selectDevice, selectProject, checkedDeviceId, markDeviceChecked } = useOnboardingStore();
  const store = useWorkbenchStore();
  const client = useQueryClient();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const { device, project, checkout, thread, workspaces, selectedWorkspace } = onboardingContext(snapshot, progress);
  const draft = progress?.operationId === store.workThreadDraft?.operationId ? store.workThreadDraft : null;
  const creation = progress?.operationId === store.workThreadCreation?.operationId ? store.workThreadCreation : null;
  const defined = Boolean(thread || draft && draft.step > 0);
  const completed = progress?.status === "completed";
  const connected = device?.status === "online" && (device.type === "local" || checkedDeviceId === device.id);
  const current = completed ? 4 : !connected ? 0 : !checkout ? 1 : !defined ? 2 : 3;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (!store.dialog) heading.current?.focus(); }, [current, store.dialog]);
  const locked = Boolean(thread || draft || creation);
  const local = snapshot.devices.find((item) => item.type === "local");
  const remoteDevices = snapshot.devices.filter((item) => item.type === "remote");
  const checkConnection = async (): Promise<void> => {
    setChecking(true); setError("");
    try {
      await window.desktop.pingDevices();
      if (device) markDeviceChecked(device.id);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
    }
    catch (cause) { setError(String(cause)); }
    finally { setChecking(false); }
  };
  const startThread = (): void => {
    if (store.workThreadDraft?.plan !== undefined) {
      setError("Save or discard the current plan in New Work Thread before creating a thread with a workspace.");
      return;
    }
    if (!store.workThreadDraft) {
      const operationId = crypto.randomUUID();
      store.beginWorkThreadDraft({ operationId, name: "", content: snapshot.settings.workThreadTemplate,
        workspaces: [{ entryId: crypto.randomUUID(), configuration: initialWorkspaceConfiguration(snapshot, project?.id, device?.id) }], step: 0 });
      update({ operationId, threadId: undefined, expectedWorkspaces: 1, workspaceIds: [] });
    } else {
      // An existing draft is always resumed explicitly; never replace it to start the guide.
      const first = store.workThreadDraft.workspaces[0]?.configuration;
      if (first && snapshot.checkouts.some((item) => item.projectId === first.projectId && item.deviceId === first.deviceId)) {
        selectProject(first.projectId, first.deviceId);
      } else if (first && !first.projectId && !first.deviceId) {
        store.setWorkThreadDraft({ ...store.workThreadDraft, workspaces: [{ ...store.workThreadDraft.workspaces[0]!, configuration: initialWorkspaceConfiguration(snapshot, project?.id, device?.id) }, ...store.workThreadDraft.workspaces.slice(1)] });
      }
      update({ operationId: store.workThreadDraft.operationId });
    }
    openGuidedDialog("workThread");
  };
  const openTerminal = (): void => {
    const workspace = selectedWorkspace ?? workspaces.find((item) => progress?.workspaceIds?.includes(item.id));
    if (!workspace) return;
    const session = snapshot.sessions.find((item) => item.workspaceId === workspace.id && item.status === "running");
    store.openWorkspace(workspace);
    if (session) store.setActiveSession(workspace.id, session.id);
  };
  const titles = ["Connect a Device", "Add Project", "Define Work Thread", "Create a Workspace"];
  const icons = [Server, FolderGit2, MessagesSquare, Layers3];
  const bodies = [
    <>
      <p>A Device is the machine that runs your commands. When you connect to a remote device, it hosts your project directories, workspaces, and terminals.</p>
      <div className="onboarding-actions"><button type="button" className="button primary" disabled={locked} onClick={() => openGuidedDialog("device")}>Add Remote Device</button>{local && <button type="button" className="button" disabled={locked} onClick={() => { selectDevice(local.id); setError(""); }}>Use This Mac</button>}</div>
      {remoteDevices.length > 0 && <label className="field"><span>Use an existing remote device</span><select value={device?.type === "remote" ? device.id : ""} disabled={locked} onChange={(event) => { if (event.target.value) selectDevice(event.target.value); setError(""); }}><option value="" disabled>Select a remote device</option>{remoteDevices.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.status}</option>)}</select></label>}
      {device && <p role="status">{device.name} · {connected ? "Connection verified" : "Device saved. Check the network, SSH address, and authentication settings, then try again to verify the connection."}</p>}
      {device?.type === "remote" && !connected && <div className="onboarding-actions"><button type="button" className="button" disabled={checking} onClick={() => void checkConnection()}>{checking ? "Checking…" : "Check Connection Again"}</button><button type="button" className="button" onClick={store.showAllDevices}>Open Devices</button></div>}
      <p className="onboarding-note">Use a Host alias from your SSH config, or authenticate with a password or private key. Before connecting to a new host, verify its host key in your system terminal. You can set up port forwarding and Codex session recording later.</p>
    </>,
    <>
      <p>A Project can use a Git repository or a regular folder. Choose a directory on <strong>{device?.name}</strong>.</p>
      <div className="onboarding-actions"><button type="button" className="button primary" onClick={() => openGuidedDialog("project")}>Add Project</button></div>
      {snapshot.projects.length > 0 && <label className="field"><span>Or use an existing project</span><select value={project?.id ?? ""} disabled={locked} onChange={(event) => {
        const existing = snapshot.checkouts.find((item) => item.projectId === event.target.value && item.deviceId === device?.id);
        selectProject(event.target.value, device!.id, existing?.id);
      }}><option value="" disabled>Select a project</option>{snapshot.projects.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.code}</option>)}</select></label>}
      {project && !checkout && <div className="callout"><span>Set up this project on {device?.name} to continue.</span><button type="button" className="button" onClick={() => openGuidedDialog("setupProject")}>Set Up Project</button></div>}
      <p className="onboarding-note">Import existing uses an existing directory. Clone URL downloads the repository to the selected device. The project code is globally unique and is used in new worktree paths.</p>
    </>,
    <>
      <p>A Work Thread groups related work, such as improving the sign-in experience. Give it a name and use its document to describe the goal, scope, and completion criteria. You can edit the document later.</p>
      <button type="button" className="button primary" onClick={startThread}>{store.workThreadDraft ? "Continue Work Thread Draft" : "Define Work Thread"}</button>
      <p className="onboarding-note">Set up a workspace in the next step, then create both together. Closing the form keeps your draft until you quit the app.</p>
    </>,
    <>
      <p>A Workspace provides a working directory and runtime environment. A Work Thread can have multiple workspaces, each with its own terminal.</p>
      <p>For Git projects, use <strong>Isolated worktree</strong> to keep files and branches separate. Choose <strong>Project directory</strong> to work in an existing folder. File changes and branch switches affect all workspaces that share that folder.</p>
      <div className="onboarding-actions">{draft || creation ? <button type="button" className="button primary" onClick={() => openGuidedDialog("workThread")}>{creation?.status === "running" ? "View Creation Progress" : "Continue Workspace Setup"}</button> : thread ? <button type="button" className="button primary" onClick={() => openGuidedDialog("workspace")}>Add Workspace to Work Thread</button> : <button type="button" className="button primary" onClick={startThread}>Start a New Work Thread</button>}</div>
      {thread && !draft && !creation && <p className="onboarding-note">Your Work Thread is saved. Continue by adding the remaining workspaces.</p>}
      {thread && !draft && !creation && snapshot.workspaces.filter((item) => item.workThreadId === thread.id).map((workspace) => <div className="callout" key={workspace.id}><span>{workspace.name} · {workspace.status === "ready" ? "Ready. Open to check the workspace or recreate its terminal." : "Setup failed. Open to check the error and clean up before trying again."}</span><button type="button" className="button" onClick={() => store.openWorkspace(workspace)}>Open Workspace</button></div>)}
      {creation?.status === "paused" && <p role="status">Creation paused. {creation.error} Open the form to fix the issue and continue. Workspaces already created are kept.</p>}
      <p className="onboarding-note">Review the directories and branches on the confirmation page. Setup is complete when all workspaces and their default terminals are ready.</p>
    </>
  ];
  return <main className="onboarding-page">
    <header className="onboarding-header drag"><SidebarReopenButton /><div><h1>Get Started with SuperThread</h1><p>Connect a device and open your first terminal</p></div><div className="onboarding-actions no-drag"><button type="button" className="button" onClick={store.showAllWorkspaces}>Leave for Now</button>{!completed && <button type="button" className="button" onClick={() => { update({ status: "skipped" }); store.showAllWorkspaces(); }}>Skip Guide</button>}</div></header>
    <div className="onboarding-body no-drag">
      <section className="onboarding-intro"><h2 ref={heading} tabIndex={-1}>{completed ? "Ready to Work" : `Step ${current + 1} of 4`}</h2><p>Your device runs commands, your project identifies the files, your work thread organizes the work, and your workspace provides the working environment.</p></section>
      {completed ? <section className="onboarding-complete" role="status"><Check size={24} /><h2>Setup Complete</h2><p>{device?.name ?? "Device"} → {project?.name ?? "Project"} → {thread?.name ?? "Work Thread"}</p><p>{workspaces.map((item) => item.name).join(", ") || "You can find your existing workspaces in the workbench."}</p><div className="onboarding-actions"><button type="button" className="button primary" disabled={!selectedWorkspace} onClick={openTerminal}><Terminal size={16} /> Open Terminal</button><button type="button" className="button" onClick={store.showAllWorkspaces}>Back to Workbench</button></div><p className="onboarding-note">Run your commands in Terminal. Use the Work Thread Doc to track goals and progress. You can open more Terminal or Browser tabs in the same workspace.</p></section> : <ol className="onboarding-steps" aria-label="Getting started steps">{titles.map((title, index) => {
        const Icon = icons[index]!;
        const done = index < current;
        return <li key={title} className={index === current ? "is-current" : ""} aria-current={index === current ? "step" : undefined}><div className="onboarding-step-title"><span className="onboarding-step-icon">{done ? <Check size={18} /> : <Icon size={18} />}</span><h2>{index + 1}. {title}</h2>{done && index < 2 && !locked && <button type="button" className="button" onClick={() => index === 0 ? selectDevice("") : selectProject("", device!.id)}>Change</button>}<span>{done ? index === 2 && !thread ? "Defined" : "Complete" : index === current ? "Current step" : "Upcoming"}</span></div>{done && <p className="onboarding-step-summary">{[device?.name, checkout?.path, thread?.name ?? draft?.name][index]}</p>}{index === current && <div className="onboarding-step-body">{bodies[index]}</div>}</li>;
      })}</ol>}
      {!completed && locked && current < 2 && (draft || creation) && <button type="button" className="button" onClick={() => openGuidedDialog("workThread")}>Open Form to Continue or Discard Draft</button>}
      {!completed && locked && <p className="onboarding-note">This draft uses the selected device and project. To change either one, discard the draft in the form. Any workspaces already created are kept.</p>}
      {error && <p className="field-error" role="alert">{error}</p>}
    </div>
  </main>;
}
