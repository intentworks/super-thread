import { threadCheckouts } from "@/shared/thread-environment";
import { EnvironmentFields, environmentError } from "./ThreadEnvironment";
import { useQueryClient } from "@tanstack/react-query";
import { WorkThreadPlanFields } from "./WorkThreadPlanFields";
import { useOnboardingStore } from "../../../state/onboarding-store";
import { OnboardingHint } from "./OnboardingHint";
import { Plus, Trash2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { MAX_WORK_THREAD_DOCUMENT_LENGTH, workThreadCreationSchema } from "@/shared/contract";
import { batchWorkspaceError } from "@/shared/work-thread-creation";
import { useWorkbenchStore, type WorkThreadCreationDraft, type WorkThreadPlanDraftKey } from "../../../state/workbench-store";
import { Field, Modal } from "./Modal";
import { configurationError, initialWorkspaceConfiguration, WorkspaceConfigurationForm, WorkspaceSharingNotice } from "./WorkspaceConfigurationForm";

const errorMessage = (error: unknown): string => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': /, "") : String(error);

function newDraft(snapshot: AppSnapshot, previous?: WorkThread): WorkThreadCreationDraft {
  return {
    operationId: crypto.randomUUID(), name: "", step: 0,
    content: snapshot.settings.workThreadTemplate,
    environment: { checkoutIds: previous ? threadCheckouts(snapshot, previous) : [], workspaces: [] },
    plan: previous ? { predecessorId: previous.id, mode: "manual" } : undefined,
    workspaces: [{ entryId: crypto.randomUUID(), configuration: initialWorkspaceConfiguration(snapshot) }]
  };
}

export function planNextThread(snapshot: AppSnapshot, source: WorkThread, before = false): void {
  if (source.status === "finished") return;
  const store = useWorkbenchStore.getState();
  const key: WorkThreadPlanDraftKey = `${before ? "previous" : "next"}:${source.id}`;
  const draft = store.workThreadPlanDrafts[key] ?? newDraft(snapshot, source);
  store.openWorkThreadPlanDraft(key, before ? {
    ...draft,
    plan: null,
    insertBefore: { id: source.id, expectedStatus: source.status, mode: draft.insertBefore?.mode ?? "manual" }
  } : draft);
}

export function NewWorkThreadDialog({ snapshot, planDraftKey }: { snapshot: AppSnapshot; planDraftKey: WorkThreadPlanDraftKey | null }): ReactNode {
  const store = useWorkbenchStore();
  const { closeDialog, showAllProjects } = store;
  const draft = planDraftKey ? store.workThreadPlanDrafts[planDraftKey] : store.workThreadDraft;
  const creation = planDraftKey ? null : store.workThreadCreation;
  const setDraft = (next: WorkThreadCreationDraft | null): void => {
    if (planDraftKey) store.setWorkThreadPlanDraft(planDraftKey, next);
    else store.setWorkThreadDraft(next);
  };
  const client = useQueryClient();
  const guided = useOnboardingStore((state) => state.dialog === "workThread");
  const steps = useRef<HTMLOListElement>(null);
  useEffect(() => {
    const body = steps.current?.parentElement;
    body?.scrollTo({ top: 0 });
    const fields = body?.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), textarea:not(:disabled)");
    const firstVisibleField = fields && Array.from(fields).find((field) => !field.closest("details:not([open])") && field.getClientRects().length > 0);
    (firstVisibleField ?? steps.current)?.focus({ preventScroll: true });
  }, [draft?.step]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [confirmingPause, setConfirmingPause] = useState(false);
  const [skipFuturePrompts, setSkipFuturePrompts] = useState(false);
  const savePlanButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!planDraftKey) store.beginWorkThreadDraft(newDraft(snapshot));
  }, []);
  if (!draft) return null;
  const target = snapshot.workThreads.find(t => t.id === draft.insertBefore?.id);
  const planning = draft.plan !== undefined;
  const environment = draft.environment ?? { checkoutIds: [], workspaces: [] };
  const stepLabels = planning ? ["Work Thread", "Workspaces"] : ["Work Thread", "Workspaces", "Confirm"];
  const finalStep = draft.step === stepLabels.length - 1;
  const running = creation?.status === "running" || submitting;
  const locked = Boolean(creation?.threadId);
  const update = (next: Partial<WorkThreadCreationDraft>): void => { setError(""); setDraft({ ...draft, ...next }); };
  const entryState = (entryId: string) => creation?.entries.find((item) => item.entryId === entryId);
  const leftover = creation?.entries.find((item) => item.status === "failed" && snapshot.workspaces.some((workspace) => workspace.id === item.workspaceId));
  const nameError = !draft.name.trim() ? "Enter a work thread name." : !locked && snapshot.workThreads.some((item) => item.name.toLowerCase() === draft.name.trim().toLowerCase()) ? "A work thread with this name already exists." : undefined;
  const workspaceError = draft.workspaces.length === 0 ? "Add at least one workspace." : draft.workspaces.map((item) => entryState(item.entryId)?.status === "succeeded" ? undefined : configurationError(snapshot, item.configuration, creation?.threadId ?? null)).find(Boolean) ?? batchWorkspaceError(draft);
  const next = (): void => {
    const issue = draft.step === 0 ? nameError : workspaceError;
    if (issue) { setError(issue); return; }
    update({ step: draft.step === 0 ? 1 : 2 });
  };
  const savePlan = async (skipPrompt = false): Promise<void> => {
    if (running) return;
    setError("");
    setSubmitting(true);
    try {
      const id = await window.desktop.createWorkThread({ name: draft.name, content: draft.content, plan: draft.plan, insertBefore: draft.insertBefore, environment: draft.environment });
      if (skipPrompt) useWorkbenchStore.getState().setConfirmPauseOnPlanPrevious(false);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      const current = useWorkbenchStore.getState();
      setDraft(null);
      if (current.dialog === "workThread" && current.workThreadPlanDraftKey === planDraftKey) {
        closeDialog();
        current.setWorkThreadFilter(id);
      }
    } catch (cause) {
      setError(errorMessage(cause));
      toast.error(errorMessage(cause));
    } finally { setSubmitting(false); }
  };
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (running) return;
    if (!finalStep) { next(); return; }
    if (planning) {
      if (nameError) { setError(nameError); return; }
      const issue = environmentError(snapshot, environment);
      if (issue) { setError(issue); return; }
      if (draft.insertBefore?.expectedStatus === "active" && useWorkbenchStore.getState().confirmPauseOnPlanPrevious) {
        setError("");
        setSkipFuturePrompts(false);
        setConfirmingPause(true);
        return;
      }
      await savePlan();
      return;
    }
    const parsed = workThreadCreationSchema.safeParse({ operationId: draft.operationId, name: draft.name, content: draft.content, workspaces: draft.workspaces });
    const issue = nameError ?? workspaceError;
    if (issue || !parsed.success) { setError(issue ?? "Check the workspace configuration before creating."); return; }
    setSubmitting(true); setError("");
    try {
      const onboarding = useOnboardingStore.getState();
      if (onboarding.progress?.operationId === draft.operationId) {
        const first = draft.workspaces[0]!.configuration;
        onboarding.selectProject(first.projectId, first.deviceId);
        onboarding.update({ operationId: draft.operationId, expectedWorkspaces: draft.workspaces.length });
      }
      await window.desktop.submitWorkThreadCreation(parsed.data);
    }
    catch (error) { setError(errorMessage(error)); toast.error(errorMessage(error)); }
    finally { setSubmitting(false); }
  };
  const discard = async (): Promise<void> => {
    if (running) return;
    try {
      if (creation) await window.desktop.discardWorkThreadCreation(draft.operationId);
      if (useOnboardingStore.getState().progress?.operationId === draft.operationId) {
        useOnboardingStore.getState().update({ operationId: undefined });
      }
      setDraft(null); closeDialog();
    } catch (error) { toast.error(errorMessage(error)); }
  };
  return <><Modal open title="New work thread" busy={planning && (submitting || confirmingPause)} description={planning ? "Workspaces and terminals start only on activation." : running ? "Creation continues when you close this dialog." : "Define the work, configure workspaces, then create them together."} onClose={closeDialog} onSubmit={submit} footer={<>
    <button type="button" className="button" disabled={running} onClick={() => void discard()}>{creation ? "Discard remaining" : "Discard draft"}</button>
    <button type="button" className="button" disabled={planning && submitting} onClick={closeDialog}>{running ? "Hide" : "Close"}</button>
    {draft.step > 0 && <button type="button" className="button" disabled={running} onClick={() => update({ step: draft.step === 2 ? 1 : 0 })}>Back</button>}
    <button ref={savePlanButton} className="button primary" disabled={running || Boolean(leftover)}>{running ? (planning ? "Saving…" : "Creating…") : !finalStep ? "Next" : planning ? "Save plan" : creation ? "Continue creation" : "Create Work Thread"}</button>
  </>}>
    <OnboardingHint step={draft.step === 0 ? 3 : 4}>{draft.step === 0
      ? "Work Thread 组织一次相关工作。填写名称，并记录目标、范围和完成标准；点击 Next 后配置 Workspace，最后一起创建。关闭表单保留本次运行中的草稿，退出应用不会恢复未提交内容。"
      : "Workspace 提供实际目录和运行环境。Git 项目可用隔离 worktree；Project directory 会直接修改项目目录。确认页提交后，所有工作区与默认 Terminal 就绪才算完成。"}</OnboardingHint>
    <ol ref={steps} tabIndex={-1} className="creation-steps" aria-label="Creation steps">{stepLabels.map((label, index) => <li key={label} aria-current={draft.step === index ? "step" : undefined}><span>{index + 1}</span>{label}</li>)}</ol>
    {draft.step === 0 && <>
      <div className={!guided && !creation ? "thread-start-fields" : undefined}>
        {!guided && !creation && <Field label="Start">
          <select disabled={running || Boolean(planDraftKey)} value={planning ? "later" : "now"} onChange={(event) => update({ plan: event.target.value === "later" ? null : undefined })}>
            <option value="now">Start now with workspaces</option>
            <option value="later">Plan for later</option>
          </select>
        </Field>}
      </div>
      <Field label="Name" error={error && nameError ? nameError : undefined} hint={locked ? "This work thread has already been saved." : undefined}><input value={draft.name} disabled={running || locked} onChange={(event) => update({ name: event.target.value })} maxLength={80} placeholder="Improve terminal workflow" aria-invalid={Boolean(error && nameError)} autoFocus /></Field>
      {draft.insertBefore && <Field label={`After this thread completes, start “${target?.name ?? "unavailable"}”`} hint={target?.plan ? "The new thread inherits the existing predecessor." : undefined}>
        <select value={draft.insertBefore.mode} disabled={running} onChange={event => update({ insertBefore: { ...draft.insertBefore!, mode: event.target.value === "manual" ? "manual" : "automatic" } })}>
          <option value="manual">Manually</option><option value="automatic">Automatically</option>
        </select>
      </Field>}
      {planning && !draft.insertBefore && <WorkThreadPlanFields threads={snapshot.workThreads} value={draft.plan ?? null} disabled={running} onChange={(plan) => update({ plan })} />}
      <Field label="Content" hint={locked ? "Edit the saved content in the work thread’s Doc." : "Describe the goal, scope, and completion criteria in Markdown."}><textarea className="markdown-input" value={draft.content ?? ""} disabled={running || locked} onChange={(event) => update({ content: event.target.value })} maxLength={MAX_WORK_THREAD_DOCUMENT_LENGTH} rows={10} /></Field>
    </>}
    {draft.step === 1 && (planning ? <EnvironmentFields snapshot={snapshot} previousId={draft.plan?.predecessorId}
      value={environment} onChange={environment => update({ environment })} busy={running} collapseProjects /> : <>
      {snapshot.checkouts.length === 0 && <div className="callout"><span>Add or set up a project first. Your draft will be kept.</span><button type="button" className="button" onClick={() => { closeDialog(); showAllProjects(); }}>All projects</button></div>}
      {draft.workspaces.map((item, index) => {
        const status = entryState(item.entryId);
        const succeeded = status?.status === "succeeded";
        const residual = item.entryId === leftover?.entryId;
        return <section className="creation-workspace" key={item.entryId} aria-label={`Workspace ${index + 1}`}>
          <div className="creation-workspace-heading"><strong>Workspace {index + 1}{succeeded ? " · Created" : ""}</strong><button type="button" className="icon-button" aria-label={`Remove workspace ${index + 1}`} disabled={running || succeeded || residual} onClick={() => update({ workspaces: draft.workspaces.filter((entry) => entry.entryId !== item.entryId) })}><Trash2 size={15} /></button></div>
          <WorkspaceConfigurationForm workThreadId={creation?.threadId ?? null} snapshot={snapshot} value={item.configuration} disabled={running || succeeded || residual} onChange={(configuration) => update({ workspaces: draft.workspaces.map((entry) => entry.entryId === item.entryId ? { ...entry, configuration } : entry) })} />
        </section>;
      })}
      <button type="button" className="button" disabled={running || draft.workspaces.length >= 100 || snapshot.checkouts.length === 0} onClick={() => update({ workspaces: [...draft.workspaces, { entryId: crypto.randomUUID(), configuration: initialWorkspaceConfiguration(snapshot) }] })}><Plus size={14} /> Add Workspace</button>
    </>)}
    {draft.step === 2 && <>
      <strong className="creation-thread-name">{draft.name}</strong>
      <details className="creation-definition"><summary>Work Thread content</summary><pre>{draft.content || "Empty document"}</pre></details>
      <p className="creation-note">Each workspace includes a default Terminal. All workspaces must finish before this creation is complete.</p>
      <div className="creation-results" aria-live="polite">{draft.workspaces.map((item) => {
        const { configuration } = item;
        const status = entryState(item.entryId);
        const project = snapshot.projects.find((project) => project.id === configuration.projectId);
        const device = snapshot.devices.find((device) => device.id === configuration.deviceId);
        return <section className="creation-workspace" key={item.entryId}>
          <div className="creation-workspace-heading"><strong>{configuration.name}</strong><span>{({ pending: "Waiting", creating: "Creating…", succeeded: "Created", failed: "Failed" } as const)[status?.status ?? "pending"]}</span></div>
          <p>{project?.name} · {device?.name}</p>
          <p>{configuration.kind === "main" ? "Project directory" : `Isolated worktree · ${configuration.baseBranch} → work/${configuration.name}`}</p>
          {configuration.kind === "worktree" && configuration.linkPaths?.length ? <p>Linked files/folders: {configuration.linkPaths.join(", ")}</p> : null}
          <WorkspaceSharingNotice snapshot={snapshot} value={configuration} workspaceId={status?.workspaceId} />
          {status?.error && <p className="field-error">{status.error}</p>}
        </section>;
      })}</div>
    </>}
    {(error || creation?.status === "paused" || leftover) && <div className="creation-error" role="alert">{error || (leftover ? "Cleanup failed. Open the leftover workspace from the sidebar and delete it before retrying. Successfully created workspaces are preserved." : creation?.error)}{creation?.status === "paused" && !leftover && <p>Go back to correct failed or waiting workspaces, then continue. Created workspaces are preserved.</p>}</div>}
  </Modal>
    {confirmingPause && <Modal open stacked title="Move current work thread to Pending?" busy={submitting}
      description={`Saving this plan will move “${target?.name ?? "the current thread"}” to Pending. It will wait for the new predecessor to finish. Existing terminals and running programs will continue.`}
      onClose={() => setConfirmingPause(false)}
      onCloseAutoFocus={(event) => { event.preventDefault(); savePlanButton.current?.focus(); }}
      onSubmit={(event) => { event.preventDefault(); void savePlan(skipFuturePrompts); }}
      footer={<>
        <button type="button" className="button" autoFocus disabled={submitting} onClick={() => setConfirmingPause(false)}>Back to draft</button>
        <button type="submit" className="button primary" disabled={submitting}>{submitting ? "Saving…" : "Save plan and move to Pending"}</button>
      </>}>
      <label className="settings-checkbox">
        <input type="checkbox" checked={skipFuturePrompts} disabled={submitting} onChange={(event) => setSkipFuturePrompts(event.target.checked)} />
        Don’t ask again
      </label>
      {error && <p className="creation-error" role="alert">{error}</p>}
    </Modal>}
  </>;
}
