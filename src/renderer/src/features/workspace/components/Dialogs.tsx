import { ConfigurationDialog } from "./ThreadEnvironment";
import { threadCheckouts } from "@/shared/thread-environment";
import { WorkThreadContinueButton } from "./WorkThreadState";
import { PendingWorkThreadDialog } from "./PendingWorkThreadDialog";
import { useOnboardingStore } from "../../../state/onboarding-store";
import { OnboardingHint } from "./OnboardingHint";
import { RemoteSshFields, useRemoteSshForm } from "./RemoteSshFields";
import { DeleteWorkspaceDialog } from "./DeleteWorkspaceDialog";
import { FinishWorkThreadDialog } from "./FinishWorkThreadDialog";
import { useQueryClient } from "@tanstack/react-query";
import { GitBranch, HardDrive, Link, Plus } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { MergeRequestDialog } from "./MergeRequestDialog";
import { toast } from "sonner";
import type { AppSnapshot, Project, SshTunnelConfig } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { sortedWorkThreads } from "../selection";
import { DirectoryField } from "./DirectoryField";
import { desktopError } from "../desktop-error";
import { Field, Modal } from "./Modal";
import { tunnelConflicts } from "@/shared/ssh-tunnels";
import { SshTunnelFields } from "./SshTunnelFields";
import { projectCodeError } from "@/shared/project-code";
import { NewWorkThreadDialog } from "./NewWorkThreadDialog";
import { configurationError, initialWorkspaceConfiguration } from "../workspace-configuration";
import { WorkspaceConfigurationForm } from "./WorkspaceConfigurationForm";
import { CodexRecordingField } from "./CodexRecordingField";

const projectLabel = (snapshot: AppSnapshot, project: Project): string => {
  if (!snapshot.projects.some((item) => item.id !== project.id && item.name.toLowerCase() === project.name.toLowerCase())) return project.name;
  const checkout = snapshot.checkouts.find((item) => item.projectId === project.id);
  const device = snapshot.devices.find((item) => item.id === checkout?.deviceId);
  return `${project.name} · ${device?.name ?? ""} · ${checkout?.path ?? project.id}`;
};

export function AddDeviceDialog({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const dialog = useWorkbenchStore(state => state.dialog);
  const closeDialog = useWorkbenchStore(state => state.closeDialog);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [codexRecordingEnabled, setCodexRecordingEnabled] = useState(true);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const ssh = useRemoteSshForm(undefined, dialog === "device");
  const [tunnels, setTunnels] = useState<SshTunnelConfig[]>([]);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const tunnelConnection = { deviceId: "new-device", transport: "ssh" as const, config: { host, ...ssh.config, tunnels } };
  const conflicts = tunnelConflicts(tunnelConnection, snapshot.connections);
  const valid = Boolean(name.trim() && host.trim() && ssh.valid(host));
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); setBusy(true);
    try {
      const guided = useOnboardingStore.getState().dialog === "device";
      const deviceId = await window.desktop.addDevice({ name, host, ...ssh.input, tunnels, codexRecordingEnabled });
      if (guided) {
        useOnboardingStore.getState().selectDevice(deviceId);
        useOnboardingStore.getState().markDeviceChecked(deviceId);
      }
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success(`${name} added`); closeDialog();
      useWorkbenchStore.setState({ deviceInitializationId: deviceId });
      setName(""); setHost(""); setTunnels([]); setCodexRecordingEnabled(true); ssh.reset();
    } catch (error) { toast.error(desktopError(error)); } finally { setBusy(false); }
  };
  return (
    <Modal open={dialog === "device"} title="Add remote device" description="Use an SSH alias, a password, or a private key to connect." busy={busy} submitDisabled={!valid || conflicts.length > 0} submitLabel="Add Device" onClose={closeDialog} onSubmit={submit}>
      <OnboardingHint step={1}>Connect to the remote machine that will host your project and run your terminals. Enter an SSH alias or hostname. Use your SSH config, a password, or a private key to authenticate. Port forwarding and Codex session recording are optional.</OnboardingHint>
      <div className="form-grid two"><Field label="Name" error={touched.name && !name.trim() ? "Enter a device name." : undefined}><input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => setTouched((value) => ({ ...value, name: true }))} placeholder="dev-cuda" /></Field><Field label="Host" error={touched.host && !host.trim() ? "Enter a host name or address." : undefined}><input value={host} onChange={(e) => setHost(e.target.value)} onBlur={() => setTouched((value) => ({ ...value, host: true }))} placeholder="dev3-cuda or host.example.com" /></Field></div>
      <RemoteSshFields form={ssh} host={host} disabled={busy} />
      <SshTunnelFields value={tunnels} onChange={setTunnels} connection={tunnelConnection} connections={snapshot.connections} devices={snapshot.devices} />
      <CodexRecordingField enabled={codexRecordingEnabled} onChange={setCodexRecordingEnabled} disabled={busy} />
    </Modal>
  );
}



export function AddProjectDialog({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const dialog = useWorkbenchStore(state => state.dialog);
  const closeDialog = useWorkbenchStore(state => state.closeDialog);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"import" | "clone">("import");
  const [path, setPath] = useState("");
  const [url, setUrl] = useState("");
  const [deviceId, setDeviceId] = useState(snapshot.devices[0]?.id || "");
  const [parent, setParent] = useState("");
  const [projectName, setProjectName] = useState("");
  const [projectCode, setProjectCode] = useState("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  useEffect(() => {
    if (dialog === "project" && useOnboardingStore.getState().dialog === "project") {
      const selected = useOnboardingStore.getState().progress?.deviceId;
      if (selected && selected !== deviceId) { setDeviceId(selected); setPath(""); setParent(""); }
    }
  }, [dialog]);
  const device = snapshot.devices.find((item) => item.id === deviceId);
  const codeError = projectCodeError(projectCode, snapshot.projects);
  const valid = !codeError && Boolean(device) && (mode === "import"
    ? Boolean(path.trim())
    : Boolean(url.trim() && parent.trim()));
  useEffect(() => {
    if (!snapshot.devices.some((item) => item.id === deviceId)) {
      setDeviceId(snapshot.devices[0]?.id || ""); setPath(""); setParent("");
    }
  }, [snapshot.devices, deviceId]);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault(); setBusy(true);
    try {
      const name = projectName.trim();
      const guided = useOnboardingStore.getState().dialog === "project";
      const result = await window.desktop.addProject(mode === "import"
        ? { mode, deviceId, path, projectCode, ...(name ? { projectName: name } : {}) }
        : { mode, deviceId, repositoryUrl: url, parentDirectory: parent, projectCode, ...(name ? { projectName: name } : {}) });
      if (guided) useOnboardingStore.getState().selectProject(result.projectId, deviceId, result.checkoutId);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success("Project added"); closeDialog(); setPath(""); setUrl(""); setParent(""); setProjectName(""); setProjectCode("");
    } catch (error) {
      toast.error(desktopError(error));
    } finally { setBusy(false); }
  };
  return (
    <Modal open={dialog === "project"} title="Add project" description="Add a folder with or without Git. Each directory can be added once per device." busy={busy} submitDisabled={!valid} submitLabel={mode === "import" ? "Import Project" : "Clone Project"} onClose={closeDialog} onSubmit={submit}>
      <OnboardingHint step={2}>A project can use a Git repository or a regular folder on the selected device. Import existing uses an existing folder. Clone URL downloads a repository. The project code is globally unique and is used in new worktree paths.</OnboardingHint>
      <div className="segmented"><button type="button" className={mode === "import" ? "active" : ""} onClick={() => setMode("import")}><HardDrive size={15} /> Import existing</button><button type="button" className={mode === "clone" ? "active" : ""} onClick={() => setMode("clone")}><Link size={15} /> Clone URL</button></div>
      <Field label="Device"><select name="deviceId" value={deviceId} disabled={busy} onChange={(e) => { setDeviceId(e.target.value); setPath(""); setParent(""); setTouched((value) => ({ ...value, path: false, parent: false })); }} required>{snapshot.devices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      {mode === "import" ? <>
        <Field label="Project directory" hint="Git is optional. The selected folder will be used as the project directory." error={touched.path && !path.trim() ? "Choose or enter a project directory." : undefined}><div onBlur={() => setTouched((value) => ({ ...value, path: true }))}><DirectoryField key={deviceId} value={path} onChange={setPath} remote={device?.type === "remote"} deviceId={deviceId} placeholder={device?.type === "remote" ? "~" : "/Users/you/code/project"} /></div></Field>
      </> : <>
        <Field label="Git repository URL" error={touched.url && !url.trim() ? "Enter a Git repository URL." : undefined}><input value={url} onChange={(e) => setUrl(e.target.value)} onBlur={() => setTouched((value) => ({ ...value, url: true }))} placeholder="git@github.com:org/repository.git" required autoCorrect="off" autoCapitalize="none" spellCheck={false} /></Field>
        <Field label="Parent directory" error={touched.parent && !parent.trim() ? "Choose or enter a parent directory." : undefined}><div onBlur={() => setTouched((value) => ({ ...value, parent: true }))}><DirectoryField key={deviceId} value={parent} onChange={setParent} remote={device?.type === "remote"} deviceId={deviceId} placeholder={device?.type === "remote" ? "~/code" : "/Users/you/code"} /></div></Field>
      </>}
      <Field label="Project code" hint="Required and unique across projects. Used as the folder name for new worktrees." error={touched.projectCode || projectCode ? codeError : undefined}><input value={projectCode} disabled={busy} onChange={(event) => setProjectCode(event.target.value)} onBlur={() => setTouched((value) => ({ ...value, projectCode: true }))} placeholder="project-code" required maxLength={80} /></Field>
      <Field label="Project name (optional)" hint="Defaults to the folder name. Names can be reused."><input value={projectName} onChange={(e) => setProjectName(e.target.value)} placeholder="project-name" maxLength={80} /></Field>
    </Modal>
  );
}

export function SetupProjectDialog({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const dialog = useWorkbenchStore(state => state.dialog);
  const closeDialog = useWorkbenchStore(state => state.closeDialog);
  const setupProjectTarget = useWorkbenchStore(state => state.setupProjectTarget);
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<"clone" | "import">("clone");
  const [projectId, setProjectId] = useState("");
  const [deviceId, setDeviceId] = useState("");
  const [path, setPath] = useState("");
  const project = snapshot.projects.find((item) => item.id === projectId);
  const device = snapshot.devices.find((item) => item.id === deviceId);
  const setupMode = project?.repositoryUrl ? mode : "import";
  const checkout = snapshot.checkouts.find((item) => item.projectId === projectId && item.deviceId === deviceId);

  useEffect(() => {
    if (dialog !== "setupProject") return;
    setProjectId(setupProjectTarget?.projectId ?? snapshot.projects[0]?.id ?? "");
    setDeviceId(setupProjectTarget?.deviceId ?? snapshot.devices[0]?.id ?? "");
    setMode("clone");
    setPath("");
  }, [dialog, setupProjectTarget, snapshot.projects, snapshot.devices]);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!project || !device || checkout) return;
    setBusy(true);
    try {
      if (setupMode === "clone") await window.desktop.setupProject({ projectId, deviceId, mode: setupMode, parentDirectory: path });
      else await window.desktop.setupProject({ projectId, deviceId, mode: setupMode, path });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success(`${project.name} is now available on ${device.name}`);
      if (useOnboardingStore.getState().dialog === "setupProject") {
        const checkout = (await window.desktop.snapshot()).checkouts.find((item) => item.projectId === projectId && item.deviceId === deviceId);
        const guide = useOnboardingStore.getState();
        const previous = guide.progress;
        guide.selectProject(projectId, deviceId, checkout?.id);
        guide.update({ threadId: previous?.threadId, expectedWorkspaces: previous?.expectedWorkspaces, operationId: previous?.operationId });
      }
      closeDialog();
    } catch (error) { toast.error(desktopError(error)); }
    finally { setBusy(false); }
  };

  return (
    <Modal open={dialog === "setupProject"} title="Set up project on device" description="Choose a project directory on this device. Projects with a Git remote can also be cloned." busy={busy} submitDisabled={!project || !device || Boolean(checkout) || !path.trim()} submitLabel={setupMode === "clone" ? "Clone Project" : "Import Existing"} onClose={closeDialog} onSubmit={submit}>
      <OnboardingHint step={2}>Link an existing project to a directory on the selected device. File and Git operations run on that device.</OnboardingHint>
      <div className="form-grid two"><Field label="Project"><select value={projectId} onChange={(event) => { setProjectId(event.target.value); setPath(""); }}>{snapshot.projects.map((item) => <option key={item.id} value={item.id}>{projectLabel(snapshot, item)}</option>)}</select></Field><Field label="Device"><select value={deviceId} onChange={(event) => { setDeviceId(event.target.value); setPath(""); }}>{snapshot.devices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field></div>
      {checkout ? <div className="callout"><HardDrive size={16} /><span>{project?.name} is already available on {device?.name} at <code>{checkout.path}</code>.</span></div> : <>
        <div className="segmented"><button type="button" disabled={!project?.repositoryUrl} className={setupMode === "clone" ? "active" : ""} onClick={() => { setMode("clone"); setPath(""); }}><Link size={15} /> Clone project</button><button type="button" className={setupMode === "import" ? "active" : ""} onClick={() => { setMode("import"); setPath(""); }}><HardDrive size={15} /> Import existing</button></div>
        <Field label={setupMode === "clone" ? "Base directory" : "Project directory"} hint={setupMode === "clone" ? `The repository will be cloned into a subdirectory named after its Git URL.` : "Choose an existing directory; Git is optional."}><DirectoryField value={path} onChange={setPath} remote={device?.type === "remote"} deviceId={deviceId} placeholder={device?.type === "remote" ? "~/code" : "/Users/you/code"} /></Field>
      </>}
    </Modal>
  );
}

function NewWorkspaceDialog({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const { closeDialog, projectFilter, workspaceDialogThreadId, activeWorkspaceId, openWorkspace, openDialog, openSetupProject } = useWorkbenchStore();
  const client = useQueryClient();
  const [busy, setBusy] = useState(false);
  const activeWorkspace = snapshot.workspaces.find((item) => item.id === activeWorkspaceId);
  const activeWorkThreads = sortedWorkThreads(snapshot.workThreads.filter((thread) => thread.status === "active"));
  const [workThreadId, setWorkThreadId] = useState(workspaceDialogThreadId ?? "");
  const guided = useOnboardingStore((state) => state.dialog === "workspace");
  const guide = useOnboardingStore.getState().progress;
  const owner = activeWorkThreads.find(t => t.id === workThreadId);
  const preferred = owner && snapshot.checkouts.find(c => c.id === threadCheckouts(snapshot, owner)[0]);
  const [configuration, setConfiguration] = useState(() => initialWorkspaceConfiguration(snapshot, guided ? guide?.projectId : preferred?.projectId ?? projectFilter ?? activeWorkspace?.projectId ?? snapshot.projects[0]?.id, guided ? guide?.deviceId : preferred?.deviceId ?? activeWorkspace?.deviceId));
  const workThread = activeWorkThreads.find((item) => item.id === workThreadId);
  const valid = !configurationError(snapshot, configuration, workThread?.id) && (!workspaceDialogThreadId || Boolean(workThread));
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    try {
      const id = await window.desktop.createWorkspace({ ...configuration, ...(workThread ? { workThreadId: workThread.id } : {}) });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      if (guided) {
        const guide = useOnboardingStore.getState();
        const expectedWorkspaces = guide.progress?.expectedWorkspaces;
        guide.selectProject(configuration.projectId, configuration.deviceId);
        guide.markDeviceChecked(configuration.deviceId);
        guide.update({ threadId: workThread?.id, expectedWorkspaces });
      }
      else openWorkspace({ id, workThreadId: workThread?.id });
      toast.success(`Workspace ${configuration.name.trim()} created`);
      closeDialog();
    } catch (error) { toast.error(desktopError(error)); } finally { setBusy(false); }
  };
  const requestedThread = snapshot.workThreads.find((thread) => thread.id === workspaceDialogThreadId);
  if (requestedThread && requestedThread.status !== "active") return <Modal open title="Continue work thread" description="Activate this work thread before creating a workspace." onClose={closeDialog} footer={<><button type="button" className="button" onClick={closeDialog}>Go back</button><WorkThreadContinueButton thread={requestedThread} threads={snapshot.workThreads} /></>}><p>{requestedThread.name} · {requestedThread.status === "planned" ? "Planned" : requestedThread.status === "pending" ? "Pending" : "Finished"}</p></Modal>;
  return <Modal open title="New workspace" description="Use a prepared project directory directly or create an isolated Git worktree." busy={busy} submitDisabled={!valid} submitLabel="Create Workspace" onClose={closeDialog} onSubmit={submit}>
    <OnboardingHint step={4}>Add a workspace to your saved Work Thread. An isolated worktree keeps files and branches separate. Project directory uses the existing folder. Creating the workspace also starts its default Terminal.</OnboardingHint>
    {snapshot.projects.length === 0 ? <div className="empty-dialog"><GitBranch size={24} /><h3>Set up a project first</h3><p>Add or set up a project directory before creating a workspace.</p><button type="button" className="button primary" onClick={() => openDialog("project")}><Plus size={14} /> Add Project</button></div> : <>
      {workspaceDialogThreadId && <Field label="Work Thread"><select disabled={busy} value={workThread?.id ?? ""} onChange={(event) => setWorkThreadId(event.target.value)} required>
        {!workThread && <option value="" disabled>Select an active work thread</option>}
        {activeWorkThreads.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></Field>}
      <WorkspaceConfigurationForm workThreadId={workThread?.id} snapshot={snapshot} value={configuration} onChange={setConfiguration} disabled={busy} preparedOnly={false} onSetup={() => {
        openSetupProject(configuration.projectId, configuration.deviceId);
        if (guided) useOnboardingStore.getState().setDialog("setupProject");
      }} />
    </>}
  </Modal>;
}

export function WorkspaceDialogs({ snapshot }: { snapshot: AppSnapshot }): ReactNode {
  const dialog = useWorkbenchStore((state) => state.dialog);
  const planDraftKey = useWorkbenchStore((state) => state.workThreadPlanDraftKey);
  const deleteWorkspaceId = useWorkbenchStore((state) => state.deleteWorkspaceId);
  const mergeRequestWorkspaceId = useWorkbenchStore((state) => state.mergeRequestWorkspaceId);
  const mergeRequestWorkspace = snapshot.workspaces.find((item) => item.id === mergeRequestWorkspaceId);
  const configurationId = useWorkbenchStore(state => state.configurationThreadId);
  const thread = snapshot.workThreads.find(t => t.id === configurationId);
  return <>
    {dialog === "configuration" && thread && <ConfigurationDialog key={thread.id} thread={thread} snapshot={snapshot} />}
    {dialog === "pendingThread" && <PendingWorkThreadDialog snapshot={snapshot} />}
    {dialog === "mergeRequest" && mergeRequestWorkspace && <MergeRequestDialog key={mergeRequestWorkspace.id} snapshot={snapshot} workspace={mergeRequestWorkspace} />}
    {dialog === "deleteWorkspace" && <DeleteWorkspaceDialog key={deleteWorkspaceId} />}
    {dialog === "finishThread" && <FinishWorkThreadDialog snapshot={snapshot} />}
    <AddProjectDialog snapshot={snapshot} />
    <SetupProjectDialog snapshot={snapshot} />
    <AddDeviceDialog snapshot={snapshot} />
    {dialog === "workThread" && <NewWorkThreadDialog key={planDraftKey ?? "new"} snapshot={snapshot} planDraftKey={planDraftKey} />}
    {dialog === "workspace" && <NewWorkspaceDialog snapshot={snapshot} />}
  </>;
}
