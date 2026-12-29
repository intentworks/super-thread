import { appendFinishArchive } from "./thread-archive";
import { localCalendarWeek } from "../../shared/weekly-review";
import { randomUUID } from "node:crypto";
import {
  configureThreadSchema, createPlannedWorkThreadsSchema, createWorkThreadSchema, finishWorkThreadSchema,
  setWorkThreadColorSchema, setWorkThreadAutonomySchema, pendingNoteSchema, pendingWorkThreadSchema, setWorkThreadPlanSchema, type AgentThreadChange, type CreatedPlannedWorkThread
} from "../../shared/contract";
import type {
  AppSnapshot, CreateWorkThreadInput, CreateWorkspaceInput, DeviceConnection, PendingWorkThreadInput,
  RenameWorkThreadInput, ReorderWorkThreadsInput, SetWorkThreadPinnedInput, SetWorkThreadColorInput, SetWorkThreadAutonomyInput, Workspace, WorkThread
} from "../../shared/domain";
import { batchWorkspaceError, workspaceConfigurationError } from "../../shared/work-thread-creation";
import { threadCheckouts, type ConfigureThread, type ThreadEnvironment } from "../../shared/thread-environment";
import { predecessorCompleted, validatePredecessor, waitingThreads, type SetWorkThreadPlanInput, type WorkThreadPlan } from "../../shared/work-thread-plan";
import type { FinishWorkThreadInput, ReportFinishProgress, WorkspaceCleanupStep, WorkThreadFinishInspection, WorkspaceDeleteInspection } from "../../shared/work-thread-finish";
import { settleWorkThreadTime } from "../../shared/work-thread-age";
import { sortedWorkThreads } from "../../shared/work-thread-order";
import type { CommandRunner } from "../runtime/command-runner";
import type { CodexWorkThreadScope } from "../runtime/superthread-mcp";
import { newTodo } from "./thread-content-service";
import { canonicalName, errorMessage, id, now, requireConnection, requireWorkspace, requireWorkThread, type RecordStore } from "./records";

interface LifecycleDependencies {
  isCreatingThread(threadId: string): boolean;
  isDeletingWorkspace(workspaceId: string): boolean;
  assertWorkspaceNotPublishing(workspace: Workspace): void;
  inspectWorkspaceDelete(snapshot: AppSnapshot, workspace: Workspace): Promise<WorkspaceDeleteInspection>;
  deleteWorkspaceForFinish(workspaceId: string, force: boolean, report: (step: WorkspaceCleanupStep) => void): Promise<void>;
  createWorkspace(input: CreateWorkspaceInput, workspaceId: string): Promise<string>;
  runner(connection: DeviceConnection): CommandRunner;
  changed(): void;
}

export class WorkThreadLifecycleService {
  private readonly finishingThreadIds = new Set<string>();
  private readonly changingThreadIds = new Set<string>();
  private readonly threadStarts = new Map<string, number>();
  private readonly provisioningRuns = new Set<string>();

  constructor(private readonly store: RecordStore, private readonly deps: LifecycleDependencies) {}

  reconcile(draft: AppSnapshot): void {
    for (const thread of draft.workThreads) {
      const progress = thread.provisioning;
      if (!progress || progress.error) continue;
      const workspace = draft.workspaces.find(w => w.id === progress.currentId);
      if (workspace?.status === "ready" && draft.sessions.some(s => s.workspaceId === workspace.id)) {
        thread.environment!.workspaces.shift();
        progress.completed++;
        delete progress.currentId;
      } else if (workspace?.status === "creating") {
        workspace.status = "error";
        workspace.error = "Creation interrupted. Check the worktree directory and branch before retrying.";
      }
      if (!thread.environment?.workspaces.length) delete thread.provisioning;
      else progress.error = "Setup interrupted. Review remaining workspaces before retrying.";
    }
  }

  private validateEnvironment(draft: AppSnapshot, threadId: string, environment: ThreadEnvironment): ThreadEnvironment {
    const ids = new Set(environment.checkoutIds);
    for (const checkoutId of ids) {
      if (!draft.checkouts.some(c => c.id === checkoutId)) throw new Error("A selected checkout no longer exists.");
    }
    const duplicate = batchWorkspaceError(environment);
    if (duplicate) throw new Error(duplicate);
    for (const { configuration } of environment.workspaces) {
      const issue = workspaceConfigurationError(draft, configuration, { workThreadId: threadId });
      if (issue) throw new Error(issue);
      ids.add(draft.checkouts.find(c => c.projectId === configuration.projectId && c.deviceId === configuration.deviceId)!.id);
    }
    return { checkoutIds: [...ids], workspaces: environment.workspaces };
  }

  async configureThread(raw: ConfigureThread): Promise<void> {
    const input = configureThreadSchema.parse(raw);
    await this.store.update(draft => {
      this.assertThreadNotFinishing(input.id);
      const thread = requireWorkThread(draft, input.id);
      const progress = thread.provisioning;
      if (thread.status === "finished" || (progress && !progress.error)) throw new Error("Configuration is locked.");
      if (input.general) {
        this.assertThreadNotCreating(thread.id);
        const { name, plan, ongoing } = input.general;
        if (draft.workThreads.some(t => t.id !== thread.id && canonicalName(t.name) === canonicalName(name))) {
          throw new Error("A work thread with this name already exists.");
        }
        if (plan !== undefined) this.applyStartPlan(draft, thread, plan);
        thread.name = name;
        if (ongoing !== undefined && ongoing !== Boolean(thread.ongoing)) {
          thread.ongoing = ongoing;
          if (ongoing) thread.documentWeek = localCalendarWeek(new Date()).firstDay;
          else delete thread.documentWeek;
        }
      }
      if (input.action === "discard") {
        if (!progress?.error) throw new Error("No paused setup to discard.");
        thread.environment!.workspaces = [];
        delete thread.provisioning;
      } else {
        if (progress?.currentId && draft.workspaces.some(w => w.id === progress.currentId)) {
          throw new Error("Remove the incomplete workspace before retrying.");
        }
        const environment = input.environment ?? thread.environment;
        if (!environment) throw new Error("Missing configuration.");
        if (input.action === "retry") {
          if (thread.status !== "active" || !progress?.error || !environment.workspaces.length) throw new Error("No remaining setup to retry.");
          thread.provisioning = { completed: progress.completed };
        } else if (progress || (thread.status !== "planned" && environment.workspaces.length)) {
          throw new Error("Only Planned work threads can schedule workspaces.");
        }
        thread.environment = this.validateEnvironment(draft, input.id, environment);
      }
      thread.updatedAt = now();
    });
    this.deps.changed();
    if (input.action === "retry") this.launchProvisioning(input.id);
  }

  async setWorkThreadAutonomy(raw: SetWorkThreadAutonomyInput): Promise<void> {
    const input = setWorkThreadAutonomySchema.parse(raw);
    await this.store.update((draft) => {
      this.assertThreadNotFinishing(input.id);
      const thread = requireWorkThread(draft, input.id);
      if (thread.status === "finished") throw new Error("Finished Work Threads cannot run autonomously.");
      if (input.enabled) {
        const workspace = requireWorkspace(draft, input.workspaceId);
        if (this.deps.isDeletingWorkspace(workspace.id) || workspace.workThreadId !== thread.id || workspace.status !== "ready")
          throw new Error("Choose a ready Workspace in this Work Thread.");
      }
      thread.autonomousExecution = {
        enabled: input.enabled,
        workspaceId: input.workspaceId,
        dailyTime: input.dailyTime,
        timeZone: input.timeZone,
      };
      thread.updatedAt = now();
    });
    this.deps.changed();
  }

  async stopAutonomyForCleanup(id: string, workspaceId?: string) {
    const affects = (thread: WorkThread) => thread.autonomousExecution?.enabled &&
      (!workspaceId || thread.autonomousExecution.workspaceId === workspaceId);
    // Wait for an in-flight configuration save before inspecting its target.
    const configured = () => affects(requireWorkThread(this.store.snapshot(), id));
    if (!(this.store.exclusive ? await this.store.exclusive(async () => configured()) : configured())) return;
    // Server acknowledges disabling only once the executor has settled.
    await this.store.update(draft => {
      const thread = requireWorkThread(draft, id);
      if (affects(thread)) thread.autonomousExecution!.enabled = false;
    });
    this.deps.changed();
  }

  private launchProvisioning(threadId: string): void {
    if (this.provisioningRuns.has(threadId)) return;
    this.provisioningRuns.add(threadId);
    void this.provision(threadId).catch(error => {
      console.error("Failed to persist workspace setup progress", error);
    }).finally(() => this.provisioningRuns.delete(threadId));
  }

  private async provision(threadId: string): Promise<void> {
    try {
      while (true) {
        // Reserve the identity before touching Git so recovery can match partial work.
        const workspaceId = id("ws");
        const snapshot = await this.store.update(draft => {
          const thread = requireWorkThread(draft, threadId);
          this.validateEnvironment(draft, threadId, thread.environment!);
          thread.provisioning!.currentId = workspaceId;
        });
        const entry = requireWorkThread(snapshot, threadId).environment!.workspaces[0]!;
        const { configuration } = entry;
        const connection = requireConnection(snapshot, configuration.deviceId);
        if (configuration.kind === "main" && connection.transport !== "local") {
          // Spawning the SSH client alone cannot establish that the directory is reachable.
          const checkout = snapshot.checkouts.find(c => c.projectId === configuration.projectId && c.deviceId === configuration.deviceId)!;
          await this.deps.runner(connection).run("pwd", [], { cwd: checkout.path, timeoutMs: 15_000 });
        }
        await this.deps.createWorkspace({ ...configuration, workThreadId: threadId }, workspaceId);
        const saved = await this.store.update(draft => {
          const thread = requireWorkThread(draft, threadId);
          thread.environment!.workspaces.shift();
          thread.provisioning!.completed++;
          delete thread.provisioning!.currentId;
          if (!thread.environment!.workspaces.length) delete thread.provisioning;
        });
        this.deps.changed();
        if (!requireWorkThread(saved, threadId).provisioning) return;
      }
    } catch (error) {
      await this.store.update(draft => {
        const thread = requireWorkThread(draft, threadId);
        if (thread.provisioning) thread.provisioning.error = errorMessage(error) || "Workspace setup failed.";
      });
      this.deps.changed();
    }
  }

  async createWorkThread(input: CreateWorkThreadInput, threadId = id("thread")): Promise<string> {
    input = createWorkThreadSchema.parse(input);
    const targetId = input.insertBefore?.id;
    if (targetId) {
      if (this.changingThreadIds.has(targetId)) throw new Error("Wait for the work thread state change to finish.");
      this.changingThreadIds.add(targetId);
    }
    try {
      const timestamp = now();
      await this.store.update((draft) => { this.appendWorkThread(draft, input, threadId, timestamp); });
    } finally {
      if (targetId) this.changingThreadIds.delete(targetId);
    }
    this.deps.changed();
    return threadId;
  }

  listOpenWorkThreads(afterId = ""): WorkThread[] {
    return this.store.snapshot().workThreads
      .filter((thread) => thread.status !== "finished" && thread.id > afterId)
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }

  async createPlannedWorkThreads(scope: CodexWorkThreadScope | "personal-agent", raw: unknown, authorized: () => boolean): Promise<CreatedPlannedWorkThread[]> {
    const { threads } = createPlannedWorkThreadsSchema.parse(raw);
    const created: CreatedPlannedWorkThread[] = [];
    await this.store.update((draft) => {
      if (!authorized()) throw new Error("WorkThread access expired.");
      const ids = new Map<string, string>();
      let checkoutIds: string[];
      if (scope === "personal-agent") {
        checkoutIds = [];
      } else if ("workThreadId" in scope) {
        const source = requireWorkThread(draft, scope.workThreadId);
        ids.set("current", source.id);
        checkoutIds = threadCheckouts(draft, source);
      } else {
        const workspace = requireWorkspace(draft, scope.workspaceId);
        if (workspace.workThreadId) throw new Error("This Workspace context changed. Open a new Terminal.");
        checkoutIds = [workspace.checkoutId];
      }
      const environment = checkoutIds.length ? { checkoutIds, workspaces: [] } : undefined;
      const timestamp = now();

      // Unordered threads currently follow all explicit positions. Keep that order
      // when appending a batch with a shared creation timestamp.
      let lastOrder = draft.workThreads.reduce((last, thread) => Math.max(last, thread.sidebarOrder ?? -1), -1);
      const unorderedThreads = draft.workThreads.filter((thread) => thread.sidebarOrder === undefined)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
      for (const thread of unorderedThreads) thread.sidebarOrder = ++lastOrder;

      for (const entry of threads) {
        const threadId = `thread_${randomUUID()}`;
        try {
          const predecessorId = entry.predecessor ? ids.get(entry.predecessor) : null;
          if (predecessorId === undefined) throw new Error("This Workspace has no current Work Thread. Omit the predecessor or reference an earlier batch key.");
          const plan = predecessorId ? { predecessorId, mode: entry.activation ?? "manual" } : null;
          const input = { name: entry.name, content: entry.content, plan, environment };
          const thread = this.appendWorkThread(draft, input, threadId, timestamp, ++lastOrder);
          thread.todos = entry.todos.map((todo) => newTodo(todo, timestamp));
          created.push({ key: entry.key, id: threadId, name: thread.name, status: "planned",
            predecessorId, activation: plan?.mode ?? null, todoCount: thread.todos.length });
          ids.set(entry.key, threadId);
        } catch (error) {
          throw new Error(`Work thread "${entry.key}": ${errorMessage(error)}`);
        }
      }
    });
    this.deps.changed();
    return created;
  }

  private appendWorkThread(draft: AppSnapshot, input: CreateWorkThreadInput, threadId: string, timestamp: string, sidebarOrder?: number): WorkThread {
    const name = input.name.trim();
    if (draft.workThreads.some((item) => canonicalName(item.name) === canonicalName(name))) {
      throw new Error(`A work thread named ${name} already exists`);
    }
    if (input.plan) this.checkPlan(draft, threadId, input.plan);
    let plan = input.plan;
    if (input.insertBefore) {
      const target = requireWorkThread(draft, input.insertBefore.id);
      this.assertThreadNotFinishing(target.id);
      this.assertThreadNotCreating(target.id);
      this.assertThreadNotStarting(target.id);
      if (target.status !== input.insertBefore.expectedStatus) {
        throw new Error("The target thread changed. Reopen the plan.");
      }
      if (target.plan) this.assertThreadNotFinishing(target.plan.predecessorId);
      plan = target.plan ?? null;
      if (target.status === "active") {
        for (const w of draft.workspaces.filter(w => w.workThreadId === target.id)) {
          if (w.status === "creating" || this.deps.isDeletingWorkspace(w.id)) throw new Error("Wait for workspace changes.");
          this.deps.assertWorkspaceNotPublishing(w);
        }
        settleWorkThreadTime(target, timestamp);
        target.status = "pending";
        target.lastPending = { startedAt: timestamp, note: "" };
      }
      target.plan = { predecessorId: threadId, mode: input.insertBefore.mode };
      target.updatedAt = timestamp;
    }
    const thread: WorkThread = {
      id: threadId,
      name,
      status: input.plan === undefined ? "active" : "planned",
      ...(input.ongoing ? { ongoing: true, documentWeek: localCalendarWeek(new Date(timestamp)).firstDay } : {}),
      elapsedMs: 0,
      ...(plan === undefined ? { activeSince: timestamp } : plan ? { plan } : {}),
      ...(input.environment ? { environment: this.validateEnvironment(draft, threadId, input.environment) } : {}),
      pinned: false,
      sidebarOrder: sidebarOrder ?? (draft.workThreads.some((thread) => thread.sidebarOrder !== undefined)
        ? Math.max(...draft.workThreads.map((thread) => thread.sidebarOrder ?? -1)) + 1
        : undefined),
      document: input.content ?? "",
      documentUpdatedAt: input.content ? timestamp : undefined,
      todos: [],
      createdAt: timestamp,
      updatedAt: timestamp
    };
    draft.workThreads.push(thread);
    return thread;
  }

  async renameWorkThread(input: RenameWorkThreadInput): Promise<void> {
    const name = input.name.trim();
    if (!name) throw new Error("Work thread name is required");
    if (name.length > 80) throw new Error("Work thread name must be 80 characters or fewer");
    const snapshot = this.store.snapshot();
    const thread = requireWorkThread(snapshot, input.id);
    if (thread.name === name) return;
    await this.store.update((draft) => {
      const item = requireWorkThread(draft, input.id);
      if (draft.workThreads.some((other) => other.id !== item.id && canonicalName(other.name) === canonicalName(name))) {
        throw new Error(`A work thread named ${name} already exists`);
      }
      item.name = name;
      item.updatedAt = now();
    });
    this.deps.changed();
  }

  async reorderWorkThreads(input: ReorderWorkThreadsInput): Promise<void> {
    // Resolve the move inside the serialized write, so concurrent edits cannot lose threads.
    await this.store.update((draft) => {
      const thread = requireWorkThread(draft, input.id);
      const target = requireWorkThread(draft, input.targetId);
      if (thread.status === "finished" || target.status === "finished") throw new Error("Only unfinished work threads can be reordered");
      if (thread.status !== target.status) throw new Error("Reorder work threads within the same status group");
      if (thread.color !== target.color) throw new Error("Reorder work threads within the same color group");
      if (thread.pinned !== target.pinned) throw new Error("Reorder work threads within the same pinned group");
      if (thread.id === target.id) return;
      const ordered = sortedWorkThreads(draft.workThreads).filter((item) => item.id !== thread.id);
      const targetIndex = ordered.findIndex((item) => item.id === target.id);
      ordered.splice(targetIndex + (input.placement === "after" ? 1 : 0), 0, thread);
      ordered.forEach((item, index) => { item.sidebarOrder = index; });
    });
    this.deps.changed();
  }

  async setWorkThreadColor(raw: SetWorkThreadColorInput): Promise<void> {
    const input = setWorkThreadColorSchema.parse(raw);
    await this.store.update((draft) => {
      const thread = requireWorkThread(draft, input.id);
      if (input.color === null) delete thread.color;
      else thread.color = input.color;
      thread.updatedAt = now();
    });
    this.deps.changed();
  }

  async setWorkThreadPinned(input: SetWorkThreadPinnedInput): Promise<void> {
    const workThread = requireWorkThread(this.store.snapshot(), input.id);
    if (workThread.pinned === input.pinned) return;
    await this.store.update((draft) => {
      const item = draft.workThreads.find((candidate) => candidate.id === input.id);
      if (item) {
        item.pinned = input.pinned;
        item.updatedAt = now();
      }
    });
    this.deps.changed();
  }

  private assertFinishable(thread: WorkThread): void {
    if (thread.status === "finished") throw new Error("This work thread is already finished.");
    if (thread.status === "planned") throw new Error("Start this planned work thread before finishing it.");
    if (thread.plan) this.assertThreadNotFinishing(thread.plan.predecessorId);
  }

  async inspectWorkThreadFinish(workThreadId: string, report?: ReportFinishProgress): Promise<WorkThreadFinishInspection> {
    this.assertThreadNotFinishing(workThreadId);
    this.assertThreadNotCreating(workThreadId);
    const snapshot = this.store.snapshot();
    this.assertFinishable(requireWorkThread(snapshot, workThreadId));
    const workspaces: WorkspaceDeleteInspection[] = [];
    const targets = snapshot.workspaces.filter((item) => item.workThreadId === workThreadId);
    for (const workspace of targets) {
      report?.({ step: "inspect", name: workspace.name, position: workspaces.length + 1, total: targets.length });
      workspaces.push(await this.deps.inspectWorkspaceDelete(snapshot, workspace));
    }
    return { threadId: workThreadId, workspaces };
  }

  async finishWorkThread(raw: FinishWorkThreadInput, report?: ReportFinishProgress): Promise<void> {
    const input = finishWorkThreadSchema.parse(raw);
    this.assertThreadNotFinishing(input.id);
    this.assertThreadNotCreating(input.id);
    this.assertThreadNotStarting(input.id);
    if (this.changingThreadIds.has(input.id)) throw new Error("Wait for the work thread state change to finish.");
    const starts: string[] = [];
    this.finishingThreadIds.add(input.id);
    let deleted = 0;
    let deletingName: string | undefined;
    try {
      const snapshot = this.store.snapshot();
      this.assertFinishable(requireWorkThread(snapshot, input.id));
      const successors = waitingThreads(snapshot.workThreads, input.id);
      for (const next of successors) this.assertThreadNotFinishing(next.id);
      const selected = new Set(input.startThreadIds);
      if ([...selected].some((id) => !successors.some((next) => next.id === id && next.plan?.mode === "manual"))) {
        throw new Error("The next work threads changed. Review them before finishing.");
      }
      const workspaces = snapshot.workspaces.filter((item) => item.workThreadId === input.id);
      const confirmedIds = new Set(input.workspaceIds);
      if (workspaces.length !== confirmedIds.size || workspaces.some((item) => !confirmedIds.has(item.id))) throw new Error("Workspaces changed. Refresh the checks and confirm the current list before finishing.");
      await this.stopAutonomyForCleanup(input.id);
      // Check the entire group before deleting anything, then recheck each workspace at deletion.
      for (const [index, workspace] of workspaces.entries()) {
        report?.({ step: "validate", name: workspace.name, position: index + 1, total: workspaces.length });
        if (this.deps.isDeletingWorkspace(workspace.id)) throw new Error(`Deletion of ${workspace.name} is already in progress.`);
        this.deps.assertWorkspaceNotPublishing(workspace);
        const inspection = await this.deps.inspectWorkspaceDelete(snapshot, workspace);
        if (inspection.error) throw new Error(`${workspace.name}: ${inspection.error}`);
        if (inspection.risks.length && !input.forceWorkspaceIds.includes(workspace.id)) throw new Error(`Workspace delete blocked: ${workspace.name}: ${inspection.risks.join("; ")}. Refresh the checks and explicitly approve force deletion.`);
      }
      for (const workspace of workspaces) {
        deletingName = workspace.name;
        await this.deps.deleteWorkspaceForFinish(workspace.id, input.forceWorkspaceIds.includes(workspace.id), step => {
          report?.({ step, name: workspace.name, position: deleted + 1, total: workspaces.length });
        });
        deleted += 1;
      }
      deletingName = undefined;
      report?.({ step: "finish" });
      await this.store.update((draft) => {
        if (draft.workspaces.some((item) => item.workThreadId === input.id)) throw new Error("Workspaces remain. Finish again after reviewing the current list.");
        const thread = requireWorkThread(draft, input.id);
        const timestamp = now();
        appendFinishArchive(thread, draft.projects, timestamp);
        settleWorkThreadTime(thread, timestamp);
        if (thread.lastPending && !thread.lastPending.endedAt) thread.lastPending.endedAt = timestamp;
        delete thread.plan;
        Object.assign(thread, { status: "finished", finishedAt: timestamp, finishedAtEstimated: undefined, updatedAt: timestamp,
          completion: { outcome: input.outcome, note: input.note, finishedAt: timestamp, workspaceIds: input.workspaceIds } });
        // Commit completion and direct starts together, only after all cleanup succeeded.
        if (input.outcome === "completed") {
          for (const next of waitingThreads(draft.workThreads, thread.id)) {
            if (next.plan?.mode === "automatic" || selected.has(next.id)) {
              this.beginActiveInterval(next, timestamp);
              if (next.provisioning) starts.push(next.id);
            }
          }
        }
      });
      this.deps.changed();
      for (const id of starts) this.launchProvisioning(id);
    } catch (error) {
      throw new Error(`${deletingName ? `${deletingName}: ` : ""}${errorMessage(error)}\n${deleted} workspace(s) deleted. The work thread was not finished; review the remaining workspaces and retry.`);
    } finally {
      this.finishingThreadIds.delete(input.id);
    }
  }

  async pendingWorkThread(raw: PendingWorkThreadInput): Promise<void> {
    const input = pendingWorkThreadSchema.parse(raw);
    this.assertThreadNotCreating(input.id);
    this.assertThreadNotFinishing(input.id);
    this.assertThreadNotStarting(input.id);
    if (this.changingThreadIds.has(input.id)) throw new Error("Wait for the work thread state change to finish.");
    this.changingThreadIds.add(input.id);
    try {
      await this.store.update((draft) => {
        this.assertThreadNotCreating(input.id);
        this.assertThreadNotFinishing(input.id);
        this.assertThreadNotStarting(input.id);
        const thread = requireWorkThread(draft, input.id);
        if (thread.status === "pending") return;
        if (thread.status === "planned") throw new Error("Start this planned work thread before marking it Pending.");
        if (thread.status !== "active") throw new Error("Reopen this finished work thread before marking it Pending.");
        if (input.plan) {
          this.checkPlan(draft, thread.id, input.plan);
          thread.plan = input.plan;
        }
        for (const workspace of draft.workspaces.filter((item) => item.workThreadId === input.id)) {
          if (workspace.status === "creating" || this.deps.isDeletingWorkspace(workspace.id)) throw new Error("Wait for workspace creation or deletion to finish.");
          this.deps.assertWorkspaceNotPublishing(workspace);
        }
        const timestamp = now();
        settleWorkThreadTime(thread, timestamp);
        thread.status = "pending";
        thread.lastPending = { startedAt: timestamp, note: input.note };
        thread.updatedAt = timestamp;
      });
      this.deps.changed();
    } finally { this.changingThreadIds.delete(input.id); }
  }

  async updateWorkThreadPendingNote(raw: Omit<PendingWorkThreadInput, "plan">): Promise<void> {
    const input = pendingNoteSchema.parse(raw);
    await this.store.update((draft) => {
      this.assertThreadNotFinishing(input.id);
      const thread = requireWorkThread(draft, input.id);
      if (thread.status !== "pending" || !thread.lastPending) throw new Error("This work thread is no longer pending.");
      thread.lastPending.note = input.note;
      thread.updatedAt = now();
    });
    this.deps.changed();
  }

  private checkPlan(snapshot: AppSnapshot, id: string, plan: WorkThreadPlan): void {
    this.assertThreadNotFinishing(plan.predecessorId);
    validatePredecessor(snapshot.workThreads, id, plan.predecessorId);
    if (requireWorkThread(snapshot, plan.predecessorId).status === "finished") {
      throw new Error("The previous work thread has finished. Choose an unfinished thread or remove the dependency.");
    }
  }

  private applyStartPlan(draft: AppSnapshot, thread: WorkThread, plan: WorkThreadPlan | null): void {
    if (thread.status !== "planned" && thread.status !== "pending") throw new Error("Only Planned and Pending work threads can change their start plan.");
    if (thread.plan) this.assertThreadNotFinishing(thread.plan.predecessorId);
    if (plan) {
      if (thread.plan?.predecessorId !== plan.predecessorId || thread.plan.mode !== plan.mode) {
        this.checkPlan(draft, thread.id, plan);
      }
      thread.plan = plan;
    } else delete thread.plan;
  }

  async setWorkThreadPlan(raw: SetWorkThreadPlanInput): Promise<void> {
    const input = setWorkThreadPlanSchema.parse(raw);
    await this.store.update((draft) => {
      this.assertThreadNotFinishing(input.id);
      const thread = requireWorkThread(draft, input.id);
      this.applyStartPlan(draft, thread, input.plan);
      if (input.note !== undefined) {
        if (thread.status !== "pending" || !thread.lastPending) throw new Error("Only Pending threads can have a pending note.");
        thread.lastPending.note = input.note;
      }
      thread.updatedAt = now();
    });
    this.deps.changed();
  }

  async startWorkThread(workThreadId: string): Promise<void> {
    await this.activateWorkThread(workThreadId, "planned");
  }

  async continueWorkThread(workThreadId: string): Promise<void> {
    await this.activateWorkThread(workThreadId, "pending");
  }

  async reopenWorkThread(workThreadId: string): Promise<void> {
    await this.activateWorkThread(workThreadId, "finished");
  }

  private async activateWorkThread(workThreadId: string, from: "planned" | "pending" | "finished"): Promise<void> {
    const saved = await this.store.update((draft) => {
      this.assertThreadNotCreating(workThreadId);
      this.assertThreadNotFinishing(workThreadId);
      const thread = requireWorkThread(draft, workThreadId);
      if (thread.status === "active") return;
      if (thread.status !== from) {
        const action = { planned: "Start", pending: "Continue", finished: "Reopen" }[thread.status];
        throw new Error(`${action} this ${thread.status} work thread.`);
      }
      if (thread.plan && !predecessorCompleted(requireWorkThread(draft, thread.plan.predecessorId))) {
        throw new Error("Wait for the previous work thread to complete or edit the start plan.");
      }
      this.beginActiveInterval(thread, now());
    });
    if (requireWorkThread(saved, workThreadId).provisioning) this.launchProvisioning(workThreadId);
    this.deps.changed();
  }

  private beginActiveInterval(thread: WorkThread, timestamp: string): void {
    if (thread.lastPending && !thread.lastPending.endedAt) thread.lastPending.endedAt = timestamp;
    if (thread.status === "planned" && thread.environment?.workspaces.length) thread.provisioning = { completed: 0 };
    thread.status = "active";
    thread.activeSince = timestamp;
    thread.elapsedMs ??= 0;
    // Consume the plan once. Reopening a predecessor never restarts active work.
    delete thread.plan;
    delete thread.finishedAt;
    delete thread.finishedAtEstimated;
    thread.updatedAt = timestamp;
  }

  async deleteWorkThread(workThreadId: string, expected?: Extract<AgentThreadChange, {kind: "delete"}>): Promise<void> {
    await this.store.update((draft) => {
      this.assertThreadNotFinishing(workThreadId);
      this.assertThreadNotCreating(workThreadId);
      const thread = requireWorkThread(draft, workThreadId);
      if (thread.plan) this.assertThreadNotFinishing(thread.plan.predecessorId);
      const successors = waitingThreads(draft.workThreads, workThreadId);
      const dependent = successors[0];
      if (expected && (expected.updatedAt !== thread.updatedAt || expected.threadName !== thread.name ||
          expected.baseRevision !== (thread.documentRevision ?? 0) || expected.successors.length !== successors.length ||
          successors.some(next => !expected.successors.some(saved => saved.id === next.id && saved.name === next.name)))) {
        throw new Error("The work thread or its dependencies changed. Ask for a new preview.");
      }
      if (dependent && thread.status !== "planned") throw new Error(`Edit the start plan for “${dependent.name}” before deleting its previous work thread.`);
      if (draft.workspaces.some((workspace) => workspace.workThreadId === workThreadId)) {
        throw new Error("Remove every workspace from this work thread before deleting it");
      }
      for (const successor of successors) {
        this.assertThreadNotFinishing(successor.id);
        delete successor.plan;
        successor.updatedAt = now();
      }
      draft.workThreads = draft.workThreads.filter((item) => item.id !== workThreadId);
      if (draft.taskBoards) draft.taskBoards = draft.taskBoards.filter(board => board.workThreadId !== workThreadId);
    });
    this.deps.changed();
  }

  assertThreadActive(snapshot: AppSnapshot, threadId: string): void {
    this.assertThreadNotFinishing(threadId);
    if (this.changingThreadIds.has(threadId)) throw new Error("Wait for the work thread state change to finish.");
    const thread = requireWorkThread(snapshot, threadId);
    if (thread.status === "planned") throw new Error("Start this planned work thread before starting new work.");
    if (thread.status !== "active") throw new Error(thread.status === "pending" ? "Continue this pending work thread before starting new work." : "Reopen this finished work thread before starting new work.");
  }

  private assertThreadNotStarting(threadId: string): void {
    if (this.threadStarts.get(threadId)) throw new Error("Wait for workspace or terminal initialization to finish.");
  }

  async withThreadStart<T>(threadId: string | undefined, operation: () => Promise<T>): Promise<T> {
    if (!threadId) return operation();
    this.assertThreadActive(this.store.snapshot(), threadId);
    this.threadStarts.set(threadId, (this.threadStarts.get(threadId) ?? 0) + 1);
    try { return await operation(); }
    finally {
      const remaining = (this.threadStarts.get(threadId) ?? 1) - 1;
      if (remaining) this.threadStarts.set(threadId, remaining);
      else this.threadStarts.delete(threadId);
    }
  }

  assertThreadNotFinishing(threadId: string): void {
    if (this.finishingThreadIds.has(threadId)) throw new Error("Work thread finish is in progress. Wait for it to complete.");
  }

  private assertThreadNotCreating(threadId: string): void {
    if (this.store.snapshot().workThreads.find(t => t.id === threadId)?.provisioning) throw new Error("Complete or discard remaining workspace setup first.");
    if (this.deps.isCreatingThread(threadId)) throw new Error("Wait for workspace creation to finish before changing this work thread.");
  }
}
