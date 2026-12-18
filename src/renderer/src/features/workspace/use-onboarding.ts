import { useEffect } from "react";
import type { AppSnapshot } from "@/shared/domain";
import { useOnboardingStore } from "../../state/onboarding-store";
import { useWorkbenchStore } from "../../state/workbench-store";
import { isNewUser, recoveredOnboardingComplete } from "./onboarding";

export function useOnboarding(snapshot?: AppSnapshot): void {
  const progress = useOnboardingStore((state) => state.progress);
  const creation = useWorkbenchStore((state) => state.workThreadCreation);
  useEffect(() => {
    if (!snapshot) return;
    const onboarding = useOnboardingStore.getState();
    if (!onboarding.progress) {
      const fresh = isNewUser(snapshot);
      onboarding.update({ status: fresh ? "active" : "existing-user" });
      if (fresh) useWorkbenchStore.getState().showOnboarding();
    } else if (onboarding.progress.status === "active" && !creation && recoveredOnboardingComplete(snapshot, onboarding.progress)) {
      onboarding.update({ status: "completed" });
    }
  }, [snapshot, progress, creation]);
}
