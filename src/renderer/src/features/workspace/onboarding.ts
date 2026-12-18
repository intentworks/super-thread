import type { AppSnapshot } from "@/shared/domain";

export interface OnboardingProgress {
  status: "active" | "skipped" | "completed" | "existing-user";
  deviceId?: string;
  projectId?: string;
  checkoutId?: string;
  operationId?: string;
  threadId?: string;
  expectedWorkspaces?: number;
  workspaceIds?: string[];
}

export function isNewUser(snapshot: AppSnapshot): boolean {
  return !snapshot.devices.some((device) => device.type === "remote")
    && snapshot.projects.length === 0 && snapshot.checkouts.length === 0
    && snapshot.workThreads.length === 0 && snapshot.workspaces.length === 0
    && snapshot.standaloneTodos.length === 0 && snapshot.sessions.length === 0;
}

/** Progress follows selected identities, never unrelated entities created elsewhere. */
export function onboardingContext(snapshot: AppSnapshot, progress: OnboardingProgress | null) {
  const device = snapshot.devices.find((item) => item.id === progress?.deviceId);
  const project = device ? snapshot.projects.find((item) => item.id === progress?.projectId) : undefined;
  const checkout = project ? snapshot.checkouts.find((item) => item.projectId === project.id && item.deviceId === device?.id) : undefined;
  const thread = checkout ? snapshot.workThreads.find((item) => item.id === progress?.threadId && item.status === "active") : undefined;
  const workspaces = thread ? snapshot.workspaces.filter((item) => item.workThreadId === thread.id && item.status === "ready") : [];
  const selectedWorkspace = workspaces.find((item) => item.projectId === project?.id && item.deviceId === device?.id);
  return { device, project, checkout, thread, workspaces, selectedWorkspace };
}

/** Only used after a restart, when the runtime creation coordinator no longer exists. */
export function recoveredOnboardingComplete(snapshot: AppSnapshot, progress: OnboardingProgress): boolean {
  const context = onboardingContext(snapshot, progress);
  return Boolean(context.selectedWorkspace && context.workspaces.length >= (progress.expectedWorkspaces ?? 1)
    && context.workspaces.every((workspace) => snapshot.sessions.some((session) => session.workspaceId === workspace.id && session.status === "running")));
}
