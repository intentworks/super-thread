import assert from "node:assert/strict";
import test from "node:test";
import { useWorkbenchStore } from "../src/renderer/src/state/workbench-store";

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
  useWorkbenchStore.setState({ activeWorkspaceId: null, activeSessionIds: {}, focusMode: false });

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

test("focus mode toggles for the current renderer run", () => {
  useWorkbenchStore.setState({ focusMode: false });

  useWorkbenchStore.getState().enterFocusMode();
  assert.equal(useWorkbenchStore.getState().focusMode, true);

  useWorkbenchStore.getState().exitFocusMode();
  assert.equal(useWorkbenchStore.getState().focusMode, false);
});

test("focus mode is excluded from persisted workbench state", () => {
  useWorkbenchStore.setState({
    activeWorkspaceId: "workspace-a",
    activeSessionIds: { "workspace-a": "session-a2" },
    focusMode: true
  });

  const partialize = useWorkbenchStore.persist.getOptions().partialize ?? ((state) => state);
  const persisted = partialize(useWorkbenchStore.getState()) as Record<string, unknown>;

  assert.equal(persisted.activeWorkspaceId, "workspace-a");
  assert.equal("focusMode" in persisted, false);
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

test("all workspaces clears workspace selection while preserving terminal selection", () => {
  useWorkbenchStore.getState().setWorkThreadFilter("thread-a");
  useWorkbenchStore.getState().setActiveWorkspace("workspace-a");
  useWorkbenchStore.getState().setActiveSession("workspace-a", "session-a");
  useWorkbenchStore.getState().showAllWorkspaces();
  assert.deepEqual(useWorkbenchStore.getState().scope, { type: "all-workspaces" });
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, null);
  assert.equal(useWorkbenchStore.getState().activeSessionIds["workspace-a"], "session-a");
});

test("sidebar sections collapse independently without changing navigation or thread expansion", () => {
  const { setWorkThreadFilter, openWorkspace, toggleSidebarSection } = useWorkbenchStore.getState();
  const { collapsedSidebarSections } = useWorkbenchStore.getInitialState();
  assert.deepEqual(collapsedSidebarSections, { pinned: false, workThreads: false, workspaces: false });
  useWorkbenchStore.setState({ collapsedSidebarSections, expandedThreadIds: [] });

  setWorkThreadFilter("thread-a");
  openWorkspace({ id: "standalone" });
  toggleSidebarSection("workThreads");
  assert.deepEqual(useWorkbenchStore.getState().collapsedSidebarSections, { pinned: false, workThreads: true, workspaces: false });
  toggleSidebarSection("workspaces");
  assert.deepEqual(useWorkbenchStore.getState().scope, { type: "all-workspaces" });
  assert.equal(useWorkbenchStore.getState().activeWorkspaceId, "standalone");
  assert.deepEqual(useWorkbenchStore.getState().expandedThreadIds, ["thread-a"]);

  const partialize = useWorkbenchStore.persist.getOptions().partialize ?? ((state) => state);
  const persisted = partialize(useWorkbenchStore.getState()) as Record<string, unknown>;
  assert.deepEqual(persisted.collapsedSidebarSections, { pinned: false, workThreads: true, workspaces: true });
});


test("the pinned section defaults open and persists collapse independently", () => {
  const store = useWorkbenchStore.getState();
  assert.equal(useWorkbenchStore.getInitialState().collapsedSidebarSections.pinned, false);
  // Simulate preferences saved before Pinned existed.
  useWorkbenchStore.setState({ collapsedSidebarSections: { workThreads: true, workspaces: false } as typeof store.collapsedSidebarSections });
  store.toggleSidebarSection("pinned");
  assert.deepEqual(useWorkbenchStore.getState().collapsedSidebarSections, { pinned: true, workThreads: true, workspaces: false });
  const persisted = useWorkbenchStore.persist.getOptions().partialize!(useWorkbenchStore.getState()) as { collapsedSidebarSections: typeof store.collapsedSidebarSections };
  assert.equal(persisted.collapsedSidebarSections.pinned, true);
  store.toggleSidebarSection("pinned");
  assert.equal(useWorkbenchStore.getState().collapsedSidebarSections.pinned, false);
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
