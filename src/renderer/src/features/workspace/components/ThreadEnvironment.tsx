import { OngoingThreadField } from "./OngoingThreadField";
import { WorkThreadPlanFields } from "./WorkThreadPlanFields";
import { configurationError, initialWorkspaceConfiguration } from "../workspace-configuration";
import { batchWorkspaceError } from "@/shared/work-thread-creation";
import { useState } from "react";
import { toast } from "sonner";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { threadCheckouts, type ThreadEnvironment } from "@/shared/thread-environment";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Field, Modal } from "./Modal";
import { WorkspaceConfigurationForm } from "./WorkspaceConfigurationForm";

export function environmentError(snapshot: AppSnapshot, value: ThreadEnvironment, threadId?: string): string | undefined {
  for (const { configuration } of value.workspaces) {
    const issue = configurationError(snapshot, configuration, threadId ?? null);
    if (issue) return issue;
  }
  return batchWorkspaceError(value);
}

export function openConfiguration(id: string): void {
  useWorkbenchStore.setState({ dialog: "configuration", configurationThreadId: id });
}

function label(snapshot: AppSnapshot, id: string): string {
  const c = snapshot.checkouts.find(item => item.id === id);
  const project = snapshot.projects.find(item => item.id === c?.projectId);
  const device = snapshot.devices.find(item => item.id === c?.deviceId);
  return project && device ? `${project.name} (${project.code}) · ${device.name}` : "Unavailable checkout";
}

export function EnvironmentFields({ snapshot, value, onChange, previousId, editable = true, busy, threadId, collapseProjects = false }: {
  snapshot: AppSnapshot; value: ThreadEnvironment; onChange(next: ThreadEnvironment): void;
  previousId?: string; editable?: boolean; busy: boolean; threadId?: string; collapseProjects?: boolean;
}): React.ReactNode {
  const [projectsOpen, setProjectsOpen] = useState(!collapseProjects);
  const required = new Set(snapshot.checkouts.filter(c =>
    value.workspaces.some(({ configuration: w }) => w.projectId === c.projectId && w.deviceId === c.deviceId) || (threadId && snapshot.workspaces.some(w => w.workThreadId === threadId && w.checkoutId === c.id))
  ).map(c => c.id));
  const previous = snapshot.workThreads.find(t => t.id === previousId);
  const { checkoutIds, workspaces } = value;
  const add = (ids: string[]) => onChange({ ...value, checkoutIds: [...new Set([...checkoutIds, ...ids])] });
  const available = snapshot.checkouts.filter(c => !checkoutIds.includes(c.id));
  return <>
    <details className="creation-workspace creation-projects" open={projectsOpen} onToggle={event => setProjectsOpen(event.currentTarget.open)}>
      <summary>Projects & devices</summary>
      {previous && <div className="creation-workspace-heading"><button type="button" disabled={busy} className="button" onClick={() => add(threadCheckouts(snapshot, previous))}>Import from previous</button></div>}
      {checkoutIds.map(id => <div key={id} className="creation-workspace-heading"><span>{label(snapshot, id)}</span>
        <button type="button" className="button" title={required.has(id) ? "Used by a workspace" : undefined} disabled={busy || required.has(id)} onClick={() => onChange({ ...value, checkoutIds: checkoutIds.filter(item => item !== id) })}>Remove</button>
      </div>)}
      {available.length > 0 && <Field label="Add project and device"><select value="" disabled={busy} onChange={event => add([event.target.value])}>
        <option value="" disabled>Select a prepared checkout</option>
        {available.map(c => <option key={c.id} value={c.id}>{label(snapshot, c.id)}</option>)}
      </select></Field>}
      <p className="creation-note">Workspace projects are included automatically. Selecting a project alone won’t create a workspace.</p>
    </details>
    {editable && <>
      {workspaces.map(({ entryId, configuration }, i) => <section key={entryId} className="creation-workspace">
        <div className="creation-workspace-heading"><strong>Workspace {i + 1}</strong>
          <button type="button" className="button" disabled={busy} onClick={() => onChange({ ...value, workspaces: workspaces.filter(w => w.entryId !== entryId) })}>Remove</button>
        </div>
        <WorkspaceConfigurationForm snapshot={snapshot} workThreadId={threadId ?? null} disabled={busy} value={configuration}
          onChange={next => onChange({ ...value, workspaces: workspaces.map(item => item.entryId === entryId ? { ...item, configuration: next } : item) })} />
      </section>)}
      <button type="button" className="button" disabled={busy || !snapshot.checkouts.length || workspaces.length >= 100} onClick={() => {
        const c = snapshot.checkouts.find(item => item.id === checkoutIds[workspaces.length % Math.max(1, checkoutIds.length)]);
        onChange({ ...value, workspaces: [...workspaces, { entryId: crypto.randomUUID(), configuration: initialWorkspaceConfiguration(snapshot, c?.projectId, c?.deviceId) }] });
      }}>+ Add workspace</button>
      <p className="creation-note">{snapshot.checkouts.length ? "Each configured workspace starts one default Terminal on activation." : "Prepare a project to configure workspaces. You can still save this plan."}</p>
    </>}
  </>;
}

export function ConfigurationDialog({ snapshot, thread }: { snapshot: AppSnapshot; thread: WorkThread }): React.ReactNode {
  const [value, setValue] = useState<ThreadEnvironment>(() => ({ checkoutIds: threadCheckouts(snapshot, thread), workspaces: thread.environment?.workspaces ?? [] }));
  const [name, setName] = useState(thread.name);
  const [ongoing, setOngoing] = useState(Boolean(thread.ongoing));
  const [plan, setPlan] = useState(thread.plan ?? null);
  const canPlan = thread.status === "planned" || thread.status === "pending";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = useWorkbenchStore(state => state.closeDialog);
  const retry = Boolean(thread.provisioning?.error);
  return <Modal open title="Configuration" description={thread.name} onClose={close} busy={busy} submitLabel={retry ? "Retry setup" : "Save configuration"}
    onSubmit={async event => {
      event.preventDefault();
      const issue = environmentError(snapshot, value, thread.id);
      if (issue) { setError(issue); toast.error(issue); return; }
      setBusy(true);
      try {
        await window.desktop.configureThread({ id: thread.id, action: retry ? "retry" : "save", environment: value,
          general: retry ? undefined : { name, ongoing, plan: canPlan ? plan : undefined } });
        close();
      } catch (cause) { setError(String(cause)); } finally { setBusy(false); }
    }}>
    {!retry && <>
      <div className="thread-start-fields">
        <Field label="Name"><input required maxLength={80} value={name} disabled={busy} onChange={event => setName(event.target.value)} /></Field>
      </div>
      <OngoingThreadField checked={ongoing} disabled={busy} onChange={setOngoing} />
      {canPlan && <WorkThreadPlanFields threads={snapshot.workThreads} id={thread.id} value={plan} disabled={busy} onChange={setPlan} />}
    </>}
    <EnvironmentFields snapshot={snapshot} value={value} onChange={setValue} busy={busy} previousId={plan?.predecessorId}
      editable={thread.status === "planned" || retry} threadId={thread.id} />
    {error && <p role="alert" className="creation-error">{error}</p>}
  </Modal>;
}

export function WorkspaceSetupStatus({ thread }: { thread: WorkThread }): React.ReactNode {
  const progress = thread.provisioning;
  if (thread.status === "finished" || !progress) return null;
  const remaining = thread.environment?.workspaces.length ?? 0;
  const run = (action: "retry" | "discard") => {
    if (action === "discard" && !confirm("Discard remaining configurations? Created workspaces will be kept.")) return;
    void window.desktop.configureThread({ id: thread.id, action }).catch(error => toast.error(String(error)));
  };
  return <div className="thread-completion no-drag workspace-setup-status">
    <div role="status">Workspace setup · {progress.completed}/{progress.completed + remaining} ready
      {progress.error && <p className="creation-error selectable">{progress.error}</p>}
    </div>
    {progress.error && <>
      <button type="button" className="button" onClick={() => run("retry")}>Retry</button>{" "}
      <button type="button" className="button" onClick={() => run("discard")}>Discard remaining</button>
    </>}
  </div>;
}
