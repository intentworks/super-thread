import type { InsertBefore, ThreadEnvironment } from "@/shared/thread-environment";
import type { WorkThreadPlan } from "@/shared/work-thread-plan";
import { useOnboardingStore } from "./onboarding-store";
import type { WorkThreadCreation, WorkThreadCreationInput } from "@/shared/work-thread-creation";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";
import type { Workspace } from "@/shared/domain";

export type WorkspaceScope =
  | { type: "personal-agent" }
  | { type: "onboarding" }
  | { type: "all-workspaces" }
  | { type: "all-projects" }
  | { type: "all-work-threads" }
  | { type: "all-devices" }
  | { type: "all-todos" }
  | { type: "project"; id: string }
  | { type: "work-thread"; id: string };

type SidebarTab = "workThreads" | "workspaces";

type DialogName = "configuration" | "pendingThread" | "mergeRequest" | "deleteWorkspace" | "finishThread" | "project" | "setupProject" | "device" | "workThread" | "workspace" | null;

const memoryStorage: StateStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {}
};

export interface WorkThreadCreationDraft extends WorkThreadCreationInput { step: 0 | 1 | 2; environment?: ThreadEnvironment; insertBefore?: InsertBefore; plan?: WorkThreadPlan | null; }
export type WorkThreadPlanDraftKey = `next:${string}` | `previous:${string}`;

interface WorkbenchState {
  settingsOpen: boolean;
  showSettings(): void;
  closeSettings(): void;
  mergeRequestWorkspaceId: string | null;
  mergeRequestDrafts: Record<string, { title: string; description: string }>;
  openMergeRequest(workspaceId: string): void;
  setMergeRequestDraft(workspaceId: string, draft: { title: string; description: string }): void;
  workThreadDraft: WorkThreadCreationDraft | null;
  workThreadPlanDraftKey: WorkThreadPlanDraftKey | null;
  workThreadPlanDrafts: Partial<Record<WorkThreadPlanDraftKey, WorkThreadCreationDraft>>;
  workThreadCreation: WorkThreadCreation | null;
  confirmPauseOnPlanPrevious: boolean;
  setConfirmPauseOnPlanPrevious(confirm: boolean): void;
  beginWorkThreadDraft(draft: WorkThreadCreationDraft): void;
  setWorkThreadDraft(draft: WorkThreadCreationDraft | null): void;
  openWorkThreadPlanDraft(key: WorkThreadPlanDraftKey, draft: WorkThreadCreationDraft): void;
  setWorkThreadPlanDraft(key: WorkThreadPlanDraftKey, draft: WorkThreadCreationDraft | null): void;
  setWorkThreadCreation(creation: WorkThreadCreation | null): void;
  scope: WorkspaceScope;
  projectFilter: string | null;
  workThreadFilter: string | null;
  activeWorkspaceId: string | null;
  activeSessionIds: Record<string, string>;
  sidebarCollapsed: boolean;
  sidebarWidth: number;
  chatListWidth: number | null;
  chatListCollapsed: boolean;
  setChatListWidth(width: number | null): void;
  toggleChatList(): void;
  sidebarView: "workspace" | "activity";
  setSidebarView(view: "workspace" | "activity"): void;
  sidebarTab: SidebarTab;
  setSidebarTab(tab: SidebarTab): void;
  workspaceDocumentCollapsed: boolean;
  workspaceDocumentWidth: number;
  setWorkspaceDocumentCollapsed(collapsed: boolean): void;
  setWorkspaceDocumentWidth(ratio: number): void;
  expandedThreadIds: string[];
  dialog: DialogName;
  finishThreadId: string | null;
  pendingThreadId: string | null;
  editingPlan: boolean;
  openPendingWorkThread(id: string, editingPlan?: boolean): void;
  deleteWorkspaceId: string | null;
  openDeleteWorkspace(id: string): void;
  openFinishWorkThread(id: string): void;
  configurationThreadId: string | null;
  workspaceDialogThreadId: string | null;
  setupProjectTarget: { projectId: string; deviceId: string } | null;
  newAgentChatRequested: boolean;
  showPersonalAgent(newAgentChatRequested?: boolean): void;
  showOnboarding(): void;
  showAllWorkspaces(): void;
  showAllProjects(): void;
  showAllWorkThreads(): void;
  showAllDevices(): void;
  showAllTodos(): void;
  setProjectFilter(id: string | null): void;
  setWorkThreadFilter(id: string, workspaceId?: string): void;
  openWorkspace(workspace: Pick<Workspace, "id" | "workThreadId">): void;
  setActiveWorkspace(id: string | null): void;
  setActiveSession(workspaceId: string, id: string | null): void;
  setSidebarCollapsed(collapsed: boolean): void;
  setSidebarWidth(width: number): void;
  toggleThreadExpanded(id: string): void;
  openDialog(name: Exclude<DialogName, "workspace" | null>): void;
  openWorkspaceDialog(workThreadId?: string): void;
  openSetupProject(projectId: string, deviceId: string): void;
  closeDialog(): void;
}

export const useWorkbenchStore = create<WorkbenchState>()(
  persist((set, get) => ({
    settingsOpen: false,
    showSettings: () => { useOnboardingStore.getState().setDialog(null); set({ settingsOpen: true, dialog: null }); },
    closeSettings: () => set({ settingsOpen: false }),
    mergeRequestWorkspaceId: null,
    mergeRequestDrafts: {},
    openMergeRequest: (mergeRequestWorkspaceId) => set({ dialog: "mergeRequest", mergeRequestWorkspaceId }),
    setMergeRequestDraft: (workspaceId, draft) => set((state) => ({ mergeRequestDrafts: { ...state.mergeRequestDrafts, [workspaceId]: draft } })),
    workThreadDraft: null,
    workThreadPlanDraftKey: null,
    workThreadPlanDrafts: {},
    workThreadCreation: null,
    confirmPauseOnPlanPrevious: true,
    setConfirmPauseOnPlanPrevious: (confirmPauseOnPlanPrevious) => set({ confirmPauseOnPlanPrevious }),
    beginWorkThreadDraft: (workThreadDraft) => set((state) => ({ workThreadDraft: state.workThreadDraft ?? workThreadDraft })),
    setWorkThreadDraft: (workThreadDraft) => set({ workThreadDraft }),
    openWorkThreadPlanDraft: (key, draft) => {
      useOnboardingStore.getState().setDialog(null);
      set((state) => ({ dialog: "workThread", workThreadPlanDraftKey: key, workThreadPlanDrafts: { ...state.workThreadPlanDrafts, [key]: draft } }));
    },
    setWorkThreadPlanDraft: (key, draft) => set((state) => {
      const workThreadPlanDrafts = { ...state.workThreadPlanDrafts };
      if (draft) workThreadPlanDrafts[key] = draft;
      else delete workThreadPlanDrafts[key];
      return { workThreadPlanDrafts };
    }),
    setWorkThreadCreation: (workThreadCreation) => set({ workThreadCreation }),
    scope: { type: "all-workspaces" },
    projectFilter: null,
    workThreadFilter: null,
    activeWorkspaceId: null,
    activeSessionIds: {},
    sidebarCollapsed: false,
    sidebarWidth: 240,
    chatListWidth: null,
    chatListCollapsed: true,
    setChatListWidth: width => set({ chatListWidth: width === null ? null : Math.max(184, Math.min(340, Math.round(width))) }),
    toggleChatList: () => set(state => ({ chatListCollapsed: !state.chatListCollapsed })),
    sidebarView: "workspace",
    setSidebarView: (sidebarView) => set({ sidebarView }),
    sidebarTab: "workThreads",
    setSidebarTab: (sidebarTab) => set({ sidebarTab }),
    workspaceDocumentCollapsed: false,
    workspaceDocumentWidth: 1 / 3,
    setWorkspaceDocumentCollapsed: (workspaceDocumentCollapsed) => set({ workspaceDocumentCollapsed }),
    setWorkspaceDocumentWidth: (ratio) => set({ workspaceDocumentWidth: Number.isFinite(ratio) ? Math.min(0.65, Math.max(0.2, ratio)) : 1 / 3 }),
    expandedThreadIds: [],
    setupProjectTarget: null,
    dialog: null,
    finishThreadId: null,
    pendingThreadId: null,
    editingPlan: false,
    openPendingWorkThread: (pendingThreadId, editingPlan = false) => set({ dialog: "pendingThread", pendingThreadId, editingPlan }),
    deleteWorkspaceId: null,
    openDeleteWorkspace: (deleteWorkspaceId) => set({ dialog: "deleteWorkspace", deleteWorkspaceId }),
    openFinishWorkThread: (finishThreadId) => set({ dialog: "finishThread", finishThreadId }),
    configurationThreadId: null,
    workspaceDialogThreadId: null,
    newAgentChatRequested: false,
    showPersonalAgent: (newAgentChatRequested = false) => set({
      newAgentChatRequested,
      scope: { type: "personal-agent" }, activeWorkspaceId: null, workThreadFilter: null, projectFilter: null
    }),
    showOnboarding: () => { useOnboardingStore.getState().setDialog(null); set({ scope: { type: "onboarding" }, activeWorkspaceId: null, dialog: null, settingsOpen: false }); },
    showAllWorkspaces: () => set({ scope: { type: "all-workspaces" }, projectFilter: null, workThreadFilter: null, activeWorkspaceId: null }),
    showAllProjects: () => set({ scope: { type: "all-projects" }, projectFilter: null, workThreadFilter: null, activeWorkspaceId: null }),
    showAllWorkThreads: () => set({ scope: { type: "all-work-threads" }, projectFilter: null, workThreadFilter: null, activeWorkspaceId: null, sidebarTab: "workThreads" }),
    showAllTodos: () => set({ scope: { type: "all-todos" }, projectFilter: null, workThreadFilter: null, activeWorkspaceId: null }),
    showAllDevices: () => set({ scope: { type: "all-devices" }, projectFilter: null, workThreadFilter: null, activeWorkspaceId: null }),
    setProjectFilter: (projectFilter) => set({
      scope: projectFilter ? { type: "project", id: projectFilter } : { type: "all-workspaces" },
      projectFilter,
      workThreadFilter: null
    }),
    setWorkThreadFilter: (workThreadFilter, workspaceId) => set((state) => ({
      scope: { type: "work-thread", id: workThreadFilter },
      activeWorkspaceId: workspaceId ?? null,
      projectFilter: null,
      workThreadFilter,
      sidebarTab: "workThreads",
      expandedThreadIds: state.expandedThreadIds.includes(workThreadFilter) ? state.expandedThreadIds : [...state.expandedThreadIds, workThreadFilter]
    })),
    openWorkspace: (workspace) => {
      if (workspace.workThreadId) get().setWorkThreadFilter(workspace.workThreadId, workspace.id);
      else set({ scope: { type: "all-workspaces" }, projectFilter: null, workThreadFilter: null, activeWorkspaceId: workspace.id, sidebarTab: "workspaces" });
    },
    setActiveWorkspace: (activeWorkspaceId) => set({ activeWorkspaceId }),
    setActiveSession: (workspaceId, id) => set((state) => {
      const activeSessionIds = { ...state.activeSessionIds };
      if (id) activeSessionIds[workspaceId] = id;
      else delete activeSessionIds[workspaceId];
      return { activeSessionIds };
    }),
    setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
    setSidebarWidth: (sidebarWidth) => set({ sidebarWidth: Math.min(340, Math.max(184, sidebarWidth)) }),
    toggleThreadExpanded: (id) => set((state) => ({
      expandedThreadIds: state.expandedThreadIds.includes(id)
        ? state.expandedThreadIds.filter((item) => item !== id)
        : [...state.expandedThreadIds, id]
    })),
    openDialog: (dialog) => { useOnboardingStore.getState().setDialog(null); set({ dialog, workThreadPlanDraftKey: null }); },
    openWorkspaceDialog: (workThreadId) => { useOnboardingStore.getState().setDialog(null); set({ dialog: "workspace", workspaceDialogThreadId: workThreadId ?? null }); },
    openSetupProject: (projectId, deviceId) => { useOnboardingStore.getState().setDialog(null); set({ dialog: "setupProject", setupProjectTarget: { projectId, deviceId } }); },
    closeDialog: () => { useOnboardingStore.getState().setDialog(null); set({ dialog: null, workThreadPlanDraftKey: null }); }
  }), {
    name: "superthread-workbench",
    storage: createJSONStorage(() => typeof window === "undefined" ? memoryStorage : window.localStorage),
    merge: (persisted, current) => {
      const { collapsedSidebarSections: _legacySections, workThreadType: _legacyThreadType, chatListCollapsed: _legacyChatListCollapsed, ...saved } = (persisted ?? {}) as Partial<WorkbenchState> & { collapsedSidebarSections?: unknown; workThreadType?: unknown };
      return { ...current, ...saved, sidebarView: saved.sidebarView === "activity" ? "activity" : "workspace", sidebarTab: saved.sidebarTab === "workspaces" ? "workspaces" : "workThreads", confirmPauseOnPlanPrevious: saved.confirmPauseOnPlanPrevious !== false };
    },
    partialize: (state) => ({
      confirmPauseOnPlanPrevious: state.confirmPauseOnPlanPrevious,
      scope: state.scope,
      projectFilter: state.projectFilter,
      workThreadFilter: state.workThreadFilter,
      activeWorkspaceId: state.activeWorkspaceId,
      activeSessionIds: state.activeSessionIds,
      sidebarCollapsed: state.sidebarCollapsed,
      sidebarWidth: state.sidebarWidth,
      chatListWidth: state.chatListWidth,
      sidebarView: state.sidebarView,
      sidebarTab: state.sidebarTab,
      workspaceDocumentCollapsed: state.workspaceDocumentCollapsed,
      workspaceDocumentWidth: state.workspaceDocumentWidth,
      expandedThreadIds: state.expandedThreadIds
    })
  })
);
