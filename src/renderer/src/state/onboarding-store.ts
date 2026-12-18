import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type { OnboardingProgress } from "../features/workspace/onboarding";
import type { WorkThreadCreation } from "@/shared/work-thread-creation";

export type OnboardingDialog = "device" | "project" | "setupProject" | "workThread" | "workspace";

interface OnboardingState {
  progress: OnboardingProgress | null;
  dialog: OnboardingDialog | null;
  checkedDeviceId: string | null;
  markDeviceChecked(deviceId: string): void;
  update(update: Partial<OnboardingProgress>): void;
  selectDevice(deviceId: string): void;
  selectProject(projectId: string, deviceId: string, checkoutId?: string): void;
  setDialog(dialog: OnboardingDialog | null): void;
  trackCreation(creation: WorkThreadCreation): void;
}

export const useOnboardingStore = create<OnboardingState>()(persist((set) => ({
  progress: null,
  dialog: null,
  checkedDeviceId: null,
  markDeviceChecked: (checkedDeviceId) => set({ checkedDeviceId }),
  update: (update) => set((state) => ({ progress: { status: "active", ...state.progress, ...update } })),
  selectDevice: (deviceId) => set((state) => state.progress?.deviceId === deviceId ? state : { checkedDeviceId: null, progress: { status: "active", deviceId } }),
  selectProject: (projectId, deviceId, checkoutId) => set((state) => ({ progress: state.progress?.projectId === projectId && state.progress.deviceId === deviceId
    ? { ...state.progress, checkoutId } : { status: "active", deviceId, projectId, checkoutId } })),
  setDialog: (dialog) => set({ dialog }),
  trackCreation: (creation) => set((state) => {
    if (state.progress?.operationId !== creation.operationId) return state;
    return { progress: { ...state.progress, threadId: creation.threadId,
      expectedWorkspaces: creation.entries.length,
      workspaceIds: creation.entries.flatMap((entry) => entry.workspaceId ? [entry.workspaceId] : []),
      // Skipping or leaving the guide never cancels a running creation.
      status: creation.status === "completed" && state.progress.status === "active" ? "completed" : state.progress.status } };
  })
}), {
  name: "superthread-onboarding",
  storage: createJSONStorage(() => typeof window === "undefined" ? { getItem: () => null, setItem: () => {}, removeItem: () => {} } : window.localStorage),
  partialize: (state) => ({ progress: state.progress })
}));
