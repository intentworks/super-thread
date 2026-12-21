import assert from "node:assert/strict";
import test from "node:test";
import { emptySnapshot, type WorkThread } from "../src/shared/domain";
import { useWorkbenchStore, type WorkThreadPlanDraftKey } from "../src/renderer/src/state/workbench-store";

test("Plan Previous confirmation defaults on and its opt-out persists locally", () => {
  const { partialize, merge } = useWorkbenchStore.persist.getOptions();
  const initial = useWorkbenchStore.getInitialState();
  assert.equal(merge!({}, initial).confirmPauseOnPlanPrevious, true);
  for (const preference of [false, true]) {
    useWorkbenchStore.getState().setConfirmPauseOnPlanPrevious(preference);
    const persisted = partialize!(useWorkbenchStore.getState());
    assert.equal(merge!(persisted, initial).confirmPauseOnPlanPrevious, preference);
  }
});

test("Settings is a temporary page that preserves workbench and terminal navigation", () => {
  const store = useWorkbenchStore.getState();
  store.openWorkspace({ id: "settings-workspace", workThreadId: "settings-thread" });
  store.setActiveSession("settings-workspace", "settings-session");
  store.setSidebarCollapsed(true);
  const before = useWorkbenchStore.getState();
  store.showSettings();
  store.showSettings();
  assert.equal(useWorkbenchStore.getState().settingsOpen, true);
  assert.equal(useWorkbenchStore.getState().dialog, null);
  const persisted = useWorkbenchStore.persist.getOptions().partialize!(useWorkbenchStore.getState()) as Record<string, unknown>;
  assert.equal("settingsOpen" in persisted, false);
  store.closeSettings();
  const after = useWorkbenchStore.getState();
  assert.equal(after.settingsOpen, false);
  assert.deepEqual(after.scope, before.scope);
  assert.equal(after.activeWorkspaceId, before.activeWorkspaceId);
  assert.deepEqual(after.activeSessionIds, before.activeSessionIds);
  assert.equal(after.sidebarCollapsed, true);
  store.setSidebarCollapsed(false);
});

test("opening onboarding from Settings leaves the settings page", () => {
  const store = useWorkbenchStore.getState();
  store.showSettings();
  store.showOnboarding();
  assert.equal(useWorkbenchStore.getState().settingsOpen, false);
  assert.deepEqual(useWorkbenchStore.getState().scope, { type: "onboarding" });
  store.showAllWorkspaces();
});

test("creation draft survives closing, navigation and reopening without entering persisted preferences", () => {
  const store = useWorkbenchStore.getState();
  const draft = { operationId: "draft", name: "Feature", content: "Edited template", workspaces: [{ entryId: "one", configuration: { projectId: "project", deviceId: "device", name: "one", kind: "main" as const } }], step: 1 as const };
  store.beginWorkThreadDraft(draft);
  store.openDialog("workThread");
  store.closeDialog();
  store.showAllProjects();
  store.beginWorkThreadDraft({ ...draft, operationId: "another", content: "Changed settings template" });
  store.openDialog("workThread");
  assert.deepEqual(useWorkbenchStore.getState().workThreadDraft, draft);
  store.setWorkThreadDraft({ ...draft, step: 2 });
  store.setWorkThreadDraft({ ...useWorkbenchStore.getState().workThreadDraft!, step: 0 });
  assert.equal(useWorkbenchStore.getState().workThreadDraft?.content, "Edited template");
  const persisted = useWorkbenchStore.persist.getOptions().partialize!(useWorkbenchStore.getState()) as Record<string, unknown>;
  assert.equal("workThreadDraft" in persisted, false);
  assert.equal("workThreadCreation" in persisted, false);
  store.setWorkThreadDraft(null);
  assert.equal(useWorkbenchStore.getState().workThreadDraft, null);
  store.closeDialog();
});

test("each workspace remembers its last active terminal session", () => {
  useWorkbenchStore.setState({ activeWorkspaceId: null, activeSessionIds: {} });

  useWorkbenchStore.getState().setActiveWorkspace("workspace-a");
  useWorkbenchStore.getState().setActiveSession("workspace-a", "session-a2");
  useWorkbenchStore.getState().setActiveWorkspace("workspace-b");
  useWorkbenchStore.getState().setActiveSession("workspace-b", "session-b3");
  useWorkbenchStore.getState().setActiveWorkspace("workspace-a");

  const state = useWorkbenchStore.getState();
  assert.equal(state.activeSessionIds["workspace-a"], "session-a2");
  assert.equal(state.activeSessionIds["workspace-b"], "session-b3");
});

test("workspace Doc layout starts expanded at one third and persists independently of navigation", () => {
  const initial = useWorkbenchStore.getInitialState();
  assert.equal(initial.workspaceDocumentCollapsed, false);
  assert.equal(initial.workspaceDocumentWidth, 1 / 3);
  const store = useWorkbenchStore.getState();
  store.setWorkspaceDocumentWidth(0.45);
  store.setWorkspaceDocumentCollapsed(true);
  store.openWorkspace({ id: "workspace-doc", workThreadId: "thread-doc" });
  store.showAllWorkspaces();
  const persisted = useWorkbenchStore.persist.getOptions().partialize!(useWorkbenchStore.getState()) as Record<string, unknown>;
  assert.equal(persisted.workspaceDocumentWidth, 0.45);
  assert.equal(persisted.workspaceDocumentCollapsed, true);
  store.setWorkspaceDocumentCollapsed(false);
  assert.equal(useWorkbenchStore.getState().workspaceDocumentWidth, 0.45);
  store.setWorkspaceDocumentWidth(1 / 3);
});

test("workspace Doc width stays bounded and invalid sizes restore the default", () => {
  const store = useWorkbenchStore.getState();
  store.setWorkspaceDocumentWidth(-1);
  assert.equal(useWorkbenchStore.getState().workspaceDocumentWidth, 0.2);
  store.setWorkspaceDocumentWidth(10);
  assert.equal(useWorkbenchStore.getState().workspaceDocumentWidth, 0.65);
  for (const invalid of [NaN, Infinity, -Infinity]) {
    store.setWorkspaceDocumentWidth(invalid);
    assert.equal(useWorkbenchStore.getState().workspaceDocumentWidth, 1 / 3);
  }
});

test("clearing a missing session only removes that workspace selection", () => {
  useWorkbenchStore.setState({
    activeSessionIds: { "workspace-a": "session-a2", "workspace-b": "session-b3" }
  });

  useWorkbenchStore.getState().setActiveSession("workspace-a", null);

  assert.deepEqual(useWorkbenchStore.getState().activeSessionIds, { "workspace-b": "session-b3" });
});

test("selecting a work thread opens its document and workspace selection remains explicit", () => {
  useWorkbenchStore.setState({ activeWorkspaceId: "workspace-a", expandedThreadIds: [] });
  useWorkbenchStore.getState().setWorkThreadFilter("thread-b");
  assert.deepEqual(useWorkbenchStore.getState().scope, { type: "work-thread", id: "thread-b" });
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, null);
  useWorkbenchStore.getState().setActiveWorkspace("workspace-b");
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, "workspace-b");
  useWorkbenchStore.getState().setWorkThreadFilter("thread-b");
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, null);
});

test("workspace overview preserves the sidebar tab and terminal selection", () => {
  const store = useWorkbenchStore.getState();
  store.openWorkspace({ id: "workspace-a", workThreadId: "thread-a" });
  store.setActiveSession("workspace-a", "session-a");
  for (const sidebarTab of ["workThreads", "workspaces"] as const) {
    store.setActiveWorkspace("workspace-a");
    store.setSidebarTab(sidebarTab);
    store.showAllWorkspaces();
    const after = useWorkbenchStore.getState();
    assert.deepEqual(after.scope, { type: "all-workspaces" });
    assert.equal(after.activeWorkspaceId, null);
    assert.equal(after.activeSessionIds["workspace-a"], "session-a");
    assert.equal(after.sidebarTab, sidebarTab);
  }
});

test("sidebar tabs preserve the current document, workspace, terminal and expanded tree", () => {
  const store = useWorkbenchStore.getState();
  assert.equal(useWorkbenchStore.getInitialState().sidebarTab, "workThreads");
  store.openWorkspace({ id: "tab-workspace", workThreadId: "tab-thread" });
  store.setActiveSession("tab-workspace", "tab-terminal");
  const before = useWorkbenchStore.getState();
  store.setSidebarTab("workspaces");
  const after = useWorkbenchStore.getState();
  assert.equal(after.sidebarTab, "workspaces");
  assert.deepEqual(after.scope, before.scope);
  assert.equal(after.activeWorkspaceId, before.activeWorkspaceId);
  assert.deepEqual(after.activeSessionIds, before.activeSessionIds);
  assert.deepEqual(after.expandedThreadIds, before.expandedThreadIds);
  assert.equal(after.workThreadFilter, before.workThreadFilter);
  store.setActiveWorkspace(null);
  store.setSidebarTab("workThreads");
  assert.deepEqual(useWorkbenchStore.getState().scope, { type: "work-thread", id: "tab-thread" });
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, null);
  store.setSidebarTab("workspaces");
  store.setSidebarView("activity");
  store.setSidebarView("workspace");
  assert.equal(useWorkbenchStore.getState().sidebarTab, "workspaces");
});

test("sidebar tab preferences survive restart and ignore legacy collapsed sections", () => {
  const initial = useWorkbenchStore.getInitialState();
  const merge = useWorkbenchStore.persist.getOptions().merge!;
  const restored = merge({ sidebarTab: "workspaces", collapsedSidebarSections: { workThreads: true, pending: true, workspaces: true } }, initial);
  assert.equal(restored.sidebarTab, "workspaces");
  assert.equal("collapsedSidebarSections" in restored, false);
  for (const sidebarTab of [undefined, null, "unknown"]) {
    assert.equal(merge({ sidebarTab }, initial).sidebarTab, "workThreads");
  }
  useWorkbenchStore.getState().setSidebarTab("workspaces");
  const persisted = useWorkbenchStore.persist.getOptions().partialize!(useWorkbenchStore.getState()) as Record<string, unknown>;
  assert.equal(persisted.sidebarTab, "workspaces");
  assert.equal("collapsedSidebarSections" in persisted, false);
});

test("opening a thread or standalone workspace reveals its sidebar tab", () => {
  const store = useWorkbenchStore.getState();
  store.setSidebarTab("workspaces");
  store.setWorkThreadFilter("reveal-thread");
  assert.equal(useWorkbenchStore.getState().sidebarTab, "workThreads");
  store.openWorkspace({ id: "reveal-standalone" });
  assert.equal(useWorkbenchStore.getState().sidebarTab, "workspaces");
  store.openWorkspace({ id: "reveal-child", workThreadId: "reveal-thread" });
  assert.equal(useWorkbenchStore.getState().sidebarTab, "workThreads");
  store.setSidebarTab("workspaces");
  store.showAllWorkThreads();
  assert.equal(useWorkbenchStore.getState().sidebarTab, "workThreads");
});

test("switching sidebar views preserves the workspace and exact terminal selection", () => {
  const store = useWorkbenchStore.getState();
  store.openWorkspace({ id: "workspace-b", workThreadId: "thread-b" });
  store.setActiveSession("workspace-b", "terminal-b");
  store.setSidebarView("activity");
  assert.equal(useWorkbenchStore.getState().sidebarView, "activity");
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, "workspace-b");
  assert.equal(useWorkbenchStore.getState().activeSessionIds["workspace-b"], "terminal-b");
  const persisted = useWorkbenchStore.persist.getOptions().partialize!(useWorkbenchStore.getState()) as { sidebarView: string };
  assert.equal(persisted.sidebarView, "activity");
  store.setSidebarView("workspace");
});


test("Workspace is the default sidebar view and legacy Codex preferences reset without losing navigation", () => {
  const initial = useWorkbenchStore.getInitialState();
  assert.equal(initial.sidebarView, "workspace");
  const merge = useWorkbenchStore.persist.getOptions().merge!;
  for (const sidebarView of ["codex", "workspaces", undefined]) {
    const restored = merge({ sidebarView, activeWorkspaceId: "saved-workspace", activeSessionIds: { "saved-workspace": "saved-terminal" } }, initial);
    assert.equal(restored.sidebarView, "workspace");
    assert.equal(restored.activeWorkspaceId, "saved-workspace");
    assert.equal(restored.activeSessionIds["saved-workspace"], "saved-terminal");
  }
  assert.equal(merge({ sidebarView: "activity" }, initial).sidebarView, "activity");
});

test("planning drafts are isolated by source thread and direction", async () => {
  const { planNextThread } = await import("../src/renderer/src/features/workspace/work-thread-draft");
  const store = useWorkbenchStore.getState();
  const snapshot = emptySnapshot();
  const first: WorkThread = { id: "first", status: "active", pinned: false, name: "First", createdAt: "now", updatedAt: "now" };
  const second: WorkThread = { ...first, id: "second", name: "Second" };
  const general = { operationId: "general", name: "Standalone", content: "Keep this too", step: 1 as const, workspaces: [] };
  const open = (thread: WorkThread, before = false) => {
    store.closeDialog();
    planNextThread(snapshot, thread, before);
    const state = useWorkbenchStore.getState();
    const key: WorkThreadPlanDraftKey = `${before ? "previous" : "next"}:${thread.id}`;
    assert.equal(state.dialog, "workThread");
    assert.equal(state.workThreadPlanDraftKey, key);
    return state.workThreadPlanDrafts[key]!;
  };
  store.beginWorkThreadDraft(general);
  try {
    const firstNext = open(first);
    assert.equal(firstNext.plan?.predecessorId, first.id);
    const editedNext = { ...firstNext, name: "Next", content: "Next notes", plan: { predecessorId: second.id, mode: "automatic" as const }, environment: { checkoutIds: ["checkout"], workspaces: [] } };
    store.setWorkThreadPlanDraft("next:first", editedNext);

    const firstPrevious = open(first, true);
    assert.equal(firstPrevious.name, "");
    assert.equal(firstPrevious.insertBefore?.id, first.id);
    const editedPrevious = { ...firstPrevious, name: "Previous", content: "Previous notes", insertBefore: { ...firstPrevious.insertBefore!, mode: "automatic" as const } };
    store.setWorkThreadPlanDraft("previous:first", editedPrevious);

    const secondNext = open(second);
    const secondPrevious = open(second, true);
    assert.equal(secondNext.name, "");
    assert.equal(secondNext.plan?.predecessorId, second.id);
    assert.equal(secondPrevious.name, "");
    assert.equal(secondPrevious.insertBefore?.id, second.id);
    assert.equal(new Set([firstNext, firstPrevious, secondNext, secondPrevious].map((draft) => draft.operationId)).size, 4);

    assert.deepEqual(open(first, true), editedPrevious);
    assert.equal(open({ ...first, status: "pending" }, true).insertBefore?.expectedStatus, "pending");
    assert.deepEqual(open(first), editedNext);
    store.setWorkThreadPlanDraft("next:first", null);
    assert.equal(open(first).name, "");
    assert.deepEqual(open(first, true), editedPrevious);
    assert.equal(open(second), secondNext);

    store.openDialog("workThread");
    const state = useWorkbenchStore.getState();
    assert.equal(state.workThreadPlanDraftKey, null);
    assert.equal(state.workThreadDraft, general);
    const persisted = useWorkbenchStore.persist.getOptions().partialize!(state) as Record<string, unknown>;
    assert.equal("workThreadPlanDrafts" in persisted, false);
    assert.equal("workThreadPlanDraftKey" in persisted, false);
  } finally {
    store.closeDialog();
    store.setWorkThreadDraft(null);
    for (const key of ["next:first", "previous:first", "next:second", "previous:second"] as const) store.setWorkThreadPlanDraft(key, null);
  }
});

test("Personal Agent remembers its own chat list width and visibility", () => {
  const { partialize, merge } = useWorkbenchStore.persist.getOptions();
  const initial = useWorkbenchStore.getInitialState();
  const store = useWorkbenchStore.getState();
  const before = store.sidebarWidth;
  assert.equal(merge!({}, initial).chatListWidth, null);
  store.setChatListWidth(100);
  assert.equal(useWorkbenchStore.getState().chatListWidth, 184);
  store.setChatListWidth(700);
  assert.equal(useWorkbenchStore.getState().chatListWidth, 340);
  store.setChatListWidth(264);
  store.toggleChatList();
  const restored = merge!(partialize!(useWorkbenchStore.getState()), initial);
  assert.equal(restored.chatListWidth, 264);
  assert.equal(restored.chatListCollapsed, true);
  assert.equal(restored.sidebarWidth, before);
  store.toggleChatList();
  store.setChatListWidth(null);
});

test("chat list starts collapsed on launch while retaining its independent width", () => {
  const initial = useWorkbenchStore.getInitialState();
  const { merge, partialize } = useWorkbenchStore.persist.getOptions();
  assert.equal(initial.chatListCollapsed, true);
  assert.equal(merge!({ chatListCollapsed: false }, initial).chatListCollapsed, true);
  useWorkbenchStore.setState({ chatListCollapsed: true });
  useWorkbenchStore.getState().toggleChatList();
  assert.equal(useWorkbenchStore.getState().chatListCollapsed, false);
  useWorkbenchStore.getState().setChatListWidth(280);
  const saved = partialize!(useWorkbenchStore.getState());
  const restored = merge!(saved, initial);
  assert.equal(restored.chatListCollapsed, true);
  assert.equal(restored.chatListWidth, 280);
  useWorkbenchStore.getState().toggleChatList();
  useWorkbenchStore.getState().setChatListWidth(null);
});
