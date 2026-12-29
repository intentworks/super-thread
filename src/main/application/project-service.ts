import { posix } from "node:path";
import { addProjectSchema, updateProjectSchema } from "../../shared/contract";
import type { AddProjectInput, AppSnapshot, Device, DeviceConnection, Project, ProjectCheckout, SetupProjectInput, UpdateProjectInput } from "../../shared/domain";
import { projectCodeError } from "../../shared/project-code";
import type { GitRuntime, RepositoryInfo } from "../runtime/git-runtime";
import { id, now, requireConnection, requireDevice, requireProject, type RecordStore } from "./records";

const unsafeProjectName = (name: string): string | null => {
  const trimmed = name.trim();
  if (!trimmed) return "Project name is required";
  if (trimmed.length > 80) return "Project name must be 80 characters or fewer";
  if (trimmed === "." || trimmed === ".." || /[\\/]/.test(trimmed)) return "Project name cannot contain path separators or reserved directory names";
  return null;
};
const repositoryNameFromUrl = (repositoryUrl: string): string => repositoryUrl.trim().split(/[/:]/).at(-1)?.replace(/\.git$/, "") || "repository";

function checkoutFor(projectId: string, deviceId: string, info: RepositoryInfo): ProjectCheckout {
  return {
    id: id("checkout"), projectId, deviceId, path: info.root,
    isGit: info.defaultBranch !== undefined, defaultBranch: info.defaultBranch, createdAt: now()
  };
}

function assertNotConfigured(snapshot: AppSnapshot, project: Project, device: Device) {
  if (snapshot.checkouts.some(item => item.projectId === project.id && item.deviceId === device.id)) {
    throw new Error(`${project.name} is already set up on ${device.name}`);
  }
}

export class ProjectService {
  constructor(
    private readonly store: RecordStore,
    private readonly git: (device: Device, connection: DeviceConnection) => Pick<GitRuntime, "inspect" | "clone">,
    private readonly changed: () => void
  ) {}

  async addProject(input: AddProjectInput): Promise<{ projectId: string; checkoutId: string }> {
    input = addProjectSchema.parse(input);
    const snapshot = this.store.snapshot();
    this.assertProjectCodeAvailable(snapshot, input.projectCode);
    const requestedName = input.projectName?.trim();
    const device = requireDevice(snapshot, input.deviceId);
    if (input.mode === "import") {
      const info = await this.git(device, requireConnection(snapshot, device.id)).inspect(input.path);
      return this.recordProjectAndCheckout(info, device.id, input.projectCode, requestedName);
    }
    const unsafe = unsafeProjectName(requestedName || repositoryNameFromUrl(input.repositoryUrl));
    if (unsafe) throw new Error(unsafe);
    const info = await this.git(device, requireConnection(snapshot, device.id)).clone(input.repositoryUrl, input.parentDirectory);
    return this.recordProjectAndCheckout(info, device.id, input.projectCode, requestedName);
  }

  async updateProject(input: UpdateProjectInput): Promise<void> {
    input = updateProjectSchema.parse(input);
    const { name, code } = input;
    await this.store.update((draft) => {
      const item = requireProject(draft, input.id);
      this.assertProjectCodeAvailable(draft, code, item.id);
      if (input.baseBranch !== undefined) {
        if (input.baseBranch) item.baseBranch = input.baseBranch;
        else delete item.baseBranch;
      }
      Object.assign(item, { name, code, updatedAt: now() });
    });
    this.changed();
  }

  async deleteProject(projectId: string): Promise<void> {
    await this.store.update((draft) => {
      requireProject(draft, projectId);
      if (draft.workspaces.some((workspace) => workspace.projectId === projectId)) {
        throw new Error("Remove this project’s workspaces before deleting it");
      }
      const checkoutIds = new Set(draft.checkouts.filter(c => c.projectId === projectId).map(c => c.id));
      for (const thread of draft.workThreads) {
        if (thread.environment?.workspaces.some(entry => entry.configuration.projectId === projectId)) {
          throw new Error(`Remove the planned workspace in “${thread.name}” before deleting this project.`);
        }
        if (thread.environment) thread.environment.checkoutIds = thread.environment.checkoutIds.filter(id => !checkoutIds.has(id));
      }
      draft.checkouts = draft.checkouts.filter((checkout) => checkout.projectId !== projectId);
      draft.projects = draft.projects.filter((project) => project.id !== projectId);
      for (const thread of draft.workThreads) {
        if (thread.projectIds) thread.projectIds = thread.projectIds.filter((id) => id !== projectId);
      }
    });
    this.changed();
  }

  async setupProject(input: SetupProjectInput): Promise<void> {
    const snapshot = this.store.snapshot();
    const project = requireProject(snapshot, input.projectId);
    const device = requireDevice(snapshot, input.deviceId);
    assertNotConfigured(snapshot, project, device);
    const runtime = this.git(device, requireConnection(snapshot, device.id));
    if (input.mode === "clone" && !project.repositoryUrl) throw new Error("This project has no Git remote. Import an existing directory instead.");
    const info = input.mode === "import"
      ? await runtime.inspect(input.path)
      : await runtime.clone(project.repositoryUrl!, input.parentDirectory);
    await this.store.update((draft) => {
      requireProject(draft, project.id);
      requireDevice(draft, device.id);
      assertNotConfigured(draft, project, device);
      this.assertProjectPathAvailable(draft, device.id, info.root);
      draft.checkouts.push(checkoutFor(project.id, device.id, info));
    });
    this.changed();
  }

  private async recordProjectAndCheckout(info: RepositoryInfo, deviceId: string, projectCode: string, requestedName?: string): Promise<{ projectId: string; checkoutId: string }> {
    const projectId = id("proj");
    const checkout = checkoutFor(projectId, deviceId, info);
    const projectName = requestedName?.trim() || info.name;
    const unsafe = unsafeProjectName(projectName);
    if (unsafe) throw new Error(unsafe);
    await this.store.update((draft) => {
      requireDevice(draft, deviceId);
      this.assertProjectPathAvailable(draft, deviceId, info.root);
      this.assertProjectCodeAvailable(draft, projectCode);
      const project: Project = { id: projectId, code: projectCode, name: projectName, repositoryUrl: info.remote, defaultBranch: info.defaultBranch, createdAt: now(), updatedAt: now() };
      draft.projects.push(project);
      draft.checkouts.push(checkout);
    });
    this.changed();
    return { projectId, checkoutId: checkout.id };
  }

  private assertProjectPathAvailable(snapshot: AppSnapshot, deviceId: string, path: string): void {
    if (snapshot.checkouts.some((checkout) => checkout.deviceId === deviceId && posix.resolve(checkout.path) === posix.resolve(path))) {
      throw new Error(`A project at ${path} already exists on this device`);
    }
  }

  private assertProjectCodeAvailable(snapshot: AppSnapshot, code: string, excludeId?: string): void {
    const error = projectCodeError(code, snapshot.projects, excludeId);
    if (error) throw new Error(error);
  }
}
