import type { ReactNode } from "react";
import { useOnboardingStore, type OnboardingDialog } from "../../../state/onboarding-store";
import { useWorkbenchStore } from "../../../state/workbench-store";

export function openGuidedDialog(dialog: OnboardingDialog): void {
  const workbench = useWorkbenchStore.getState();
  const progress = useOnboardingStore.getState().progress;
  if (dialog === "workspace") workbench.openWorkspaceDialog(progress?.threadId);
  else if (dialog === "setupProject" && progress?.projectId && progress.deviceId) workbench.openSetupProject(progress.projectId, progress.deviceId);
  else if (dialog !== "setupProject") workbench.openDialog(dialog);
  useOnboardingStore.getState().setDialog(dialog);
}

export function OnboardingHint({ step, children }: { step: number; children: ReactNode }): ReactNode {
  const dialog = useOnboardingStore((state) => state.dialog);
  return dialog ? <aside className="onboarding-hint" lang="zh-CN"><strong>入门引导 · 第 {step} / 4 步</strong><p>{children}</p></aside> : null;
}
