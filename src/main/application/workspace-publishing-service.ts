import type { AppSnapshot, DeviceConnection, Workspace } from "../../shared/domain";
import { createWorkspaceMergeRequestSchema } from "../../shared/contract";
import type {
  CreateWorkspaceMergeRequestInput, GitMergeRequestPreparation, WorkspaceMergeRequest, WorkspaceMergeRequestOperation, WorkspaceMergeRequestResult
} from "../../shared/merge-request";
import { saveGitHostingConnectionSchema, type SaveGitHostingConnectionInput, type BindGitHostingConnectionInput, type GitHostingConnection } from "../../shared/git-hosting";
import { GitHostingError, gitHostingFailure } from "../runtime/git-hosting-client";
import type { MergeRequestRuntime } from "../runtime/merge-request-runtime";
import type { GitHostingService } from "./git-hosting-service";
import { requireConnection, requireWorkspace } from "./records";

interface PublishingDependencies {
  snapshot(): AppSnapshot;
  runtime(connection: DeviceConnection): Pick<MergeRequestRuntime, "prepare" | "push">;
  hosting?: Pick<GitHostingService, "list" | "save" | "verify" | "remove" | "bind" | "inspect" | "client">;
  assertCanPublish(snapshot: AppSnapshot, workspace: Workspace): void;
  hostingChanged(): void;
  operationChanged(operation: WorkspaceMergeRequestOperation): void;
}

export class WorkspacePublishingService {
  private readonly pendingMergeRequests = new Map<string, Promise<WorkspaceMergeRequestResult>>();
  private readonly mergeRequestOperations = new Map<string, WorkspaceMergeRequestOperation>();

  constructor(private readonly dependencies: PublishingDependencies) {}

  async inspectWorkspaceMergeRequest(workspaceId: string): Promise<WorkspaceMergeRequest> {
    const snapshot = this.dependencies.snapshot();
    const workspace = requireWorkspace(snapshot, workspaceId);
    if (workspace.status !== "ready") return { state: "unavailable", reason: "Workspace is not ready." };
    const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
    if (!checkout || checkout.isGit === false) return { state: "unavailable", reason: "This workspace is not a Git repository." };
    try {
      const preparation = await this.dependencies.runtime(requireConnection(snapshot, workspace.deviceId)).prepare(workspace);
      if ("state" in preparation) return preparation;
      return this.dependencies.hosting ? await this.dependencies.hosting.inspect(workspace.deviceId, preparation) : { state: "needs-connection", preparation };
    } catch { return { state: "error", failure: { code: "git", message: "Could not inspect this workspace's Git state. Check its device connection and repository, then refresh." } }; }
  }

  gitHostingConnections(): Promise<GitHostingConnection[]> { return this.hosting().list(); }
  async saveGitHostingConnection(raw: SaveGitHostingConnectionInput): Promise<GitHostingConnection> {
    const input = saveGitHostingConnectionSchema.parse(raw);
    const workspace = input.workspaceId ? requireWorkspace(this.dependencies.snapshot(), input.workspaceId) : undefined;
    const preparation = workspace ? await this.prepareWorkspaceMergeRequest(workspace) : undefined;
    const connection = await this.hosting().save(input, workspace && preparation ? { deviceId: workspace.deviceId, preparation } : undefined);
    this.dependencies.hostingChanged();
    return connection;
  }
  async verifyGitHostingConnection(id: string): Promise<void> {
    await this.hosting().verify(id);
    this.dependencies.hostingChanged();
  }

  async removeGitHostingConnection(id: string): Promise<void> {
    await this.hosting().remove(id);
    this.dependencies.hostingChanged();
  }

  async bindGitHostingConnection(input: BindGitHostingConnectionInput): Promise<void> {
    const workspace = requireWorkspace(this.dependencies.snapshot(), input.workspaceId);
    await this.hosting().bind(input, workspace.deviceId, await this.prepareWorkspaceMergeRequest(workspace));
    this.dependencies.hostingChanged();
  }

  private hosting() {
    if (!this.dependencies.hosting) throw new Error("Code hosting connections are unavailable. Restart the application and retry.");
    return this.dependencies.hosting;
  }

  private async prepareWorkspaceMergeRequest(workspace: Workspace): Promise<GitMergeRequestPreparation> {
    if (workspace.status !== "ready") throw new Error("Workspace is not ready.");
    const result = await this.dependencies.runtime(requireConnection(this.dependencies.snapshot(), workspace.deviceId)).prepare(workspace);
    if ("state" in result) throw new Error(result.reason);
    return result;
  }

  workspaceMergeRequestOperation(workspaceId: string): WorkspaceMergeRequestOperation | null {
    requireWorkspace(this.dependencies.snapshot(), workspaceId);
    const operation = this.mergeRequestOperations.get(workspaceId);
    return operation ? structuredClone(operation) : null;
  }

  private publishMergeRequest(operation: WorkspaceMergeRequestOperation): void {
    this.mergeRequestOperations.set(operation.workspaceId, structuredClone(operation));
    this.dependencies.operationChanged(structuredClone(operation));
  }

  createWorkspaceMergeRequest(raw: CreateWorkspaceMergeRequestInput): Promise<WorkspaceMergeRequestResult> {
    const input = createWorkspaceMergeRequestSchema.parse(raw);
    const snapshot = this.dependencies.snapshot();
    const workspace = requireWorkspace(snapshot, input.workspaceId);
    if (workspace.status !== "ready") throw new Error("Workspace is not ready");
    this.dependencies.assertCanPublish(snapshot, workspace);
    const checkout = snapshot.checkouts.find((item) => item.id === workspace.checkoutId);
    if (!checkout || checkout.isGit === false) throw new Error("This workspace is not a Git repository.");
    const key = this.workspacePublishKey(workspace);
    const pending = this.pendingMergeRequests.get(key);
    if (pending) return pending;
    const creating = this.createMergeRequestOnce(workspace, input).finally(() => this.pendingMergeRequests.delete(key));
    this.pendingMergeRequests.set(key, creating);
    return creating;
  }

  private async createMergeRequestOnce(workspace: Workspace, input: CreateWorkspaceMergeRequestInput): Promise<WorkspaceMergeRequestResult> {
    const operation: WorkspaceMergeRequestOperation = { workspaceId: workspace.id, context: input.context, stage: "checking", title: input.title, description: input.description, pushed: false };
    this.publishMergeRequest(operation);
    try {
      const inspection = await this.inspectWorkspaceMergeRequest(workspace.id);
      if (inspection.state === "existing") {
        const result = { url: inspection.url, created: false };
        this.publishMergeRequest({ ...operation, stage: "succeeded", result });
        return result;
      }
      if (inspection.state !== "available") {
        if (inspection.state === "unavailable") throw new GitHostingError("validation", inspection.reason);
        throw new GitHostingError(inspection.failure?.code ?? "authentication", inspection.failure?.message ?? "Connect this code hosting platform before creating an MR.");
      }
      const context = inspection.context;
      for (const key of ["branch", "targetBranch", "remoteUrl", "headCommit", "connectionId", "connectionVersion", "repository", "provider"] as const) {
        if (context[key] !== input.context[key]) throw new GitHostingError("validation", "The workspace or connection changed. Refresh and review before creating the MR.");
      }
      if (inspection.mergedRequestUrl && inspection.mergedRequestUrl !== input.confirmedMergedRequestUrl) {
        throw new GitHostingError("validation", "Review the merged request for this branch and confirm before creating a new one.");
      }
      const client = await this.hosting().client(context.connectionId);
      const repository = await client.repository(context.repository);
      operation.stage = "pushing"; this.publishMergeRequest(operation);
      await this.dependencies.runtime(requireConnection(this.dependencies.snapshot(), workspace.deviceId)).push(workspace, context);
      operation.pushed = true; operation.stage = "creating"; this.publishMergeRequest(operation);
      let result: WorkspaceMergeRequestResult;
      try { result = { url: await client.create(repository, context.branch, context.targetBranch, input.title, input.description), created: true }; }
      catch (error) {
        const requests = await client.findBranchRequests(repository, context.branch).catch(() => undefined);
        if (!requests?.existingUrl) throw error;
        result = { url: requests.existingUrl, created: false };
      }
      this.publishMergeRequest({ ...operation, stage: "succeeded", result });
      return result;
    } catch (error) {
      const failure = gitHostingFailure(error);
      this.publishMergeRequest({ ...operation, stage: "failed", failure });
      throw new Error(`${operation.pushed ? "Branch pushed, but MR creation failed. " : ""}${failure.message}`);
    }
  }

  // Threads can share a checkout. A push locks the device path across all its workspaces.
  private workspacePublishKey(workspace: Workspace): string {
    return `${workspace.deviceId}\0${workspace.path}`;
  }

  assertWorkspaceNotPublishing(workspace: Workspace): void {
    if (this.pendingMergeRequests.has(this.workspacePublishKey(workspace))) throw new Error("Wait for push and MR creation to finish before deleting this workspace.");
  }
}
