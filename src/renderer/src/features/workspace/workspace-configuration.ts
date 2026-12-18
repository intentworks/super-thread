import type { AppSnapshot } from "@/shared/domain";
import { createWorkspaceSchema } from "@/shared/contract";
import { workspaceConfigurationError, type WorkspaceConfiguration } from "@/shared/work-thread-creation";

export function initialWorkspaceConfiguration(snapshot: AppSnapshot, projectId?: string, deviceId?: string): WorkspaceConfiguration {
  const checkout = snapshot.checkouts.find((item) => item.projectId === projectId && item.deviceId === deviceId)
    ?? snapshot.checkouts.find((item) => item.projectId === projectId) ?? (!projectId ? snapshot.checkouts[0] : undefined);
  const project = snapshot.projects.find((item) => item.id === (checkout?.projectId ?? projectId));
  const common = { projectId: checkout?.projectId ?? projectId ?? "", deviceId: checkout?.deviceId ?? deviceId ?? snapshot.devices[0]?.id ?? "", name: "" };
  return checkout?.isGit === false ? { ...common, kind: "main" } : { ...common, kind: "worktree", baseBranch: checkout?.defaultBranch ?? project?.defaultBranch ?? "main" };
}

export function configurationError(snapshot: AppSnapshot, configuration: WorkspaceConfiguration, workThreadId?: string | null): string | undefined {
  const parsed = createWorkspaceSchema.safeParse(configuration);
  if (!parsed.success) return "Enter a valid name (letters, numbers, dots, dashes, underscores) and base branch.";
  return workspaceConfigurationError(snapshot, parsed.data, { workThreadId });
}
