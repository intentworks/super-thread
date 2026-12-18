import { FILE_PREVIEW_PLUGIN_ID, type FilePreviewTab } from "../src/shared/plugins/file-preview";
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { MenuAction } from "../src/shared/contract";
import type { BrowserTab, WorkThread } from "../src/shared/domain";
import { useWorkbenchStore } from "../src/renderer/src/state/workbench-store";
import { provisioningNotice } from "../src/renderer/src/features/workspace/use-thread-provisioning";
import { subscribeWorkspaceEvents } from "../src/renderer/src/features/workspace/use-workspace-events";

const state = useWorkbenchStore.getState;
const dates = { createdAt: "now", updatedAt: "now" };
const browser: BrowserTab = { id: "browser", workspaceId: "ws", url: "", title: "Docs", order: 1, ...dates };
const file: FilePreviewTab = { pluginId: FILE_PREVIEW_PLUGIN_ID, id: "file", workspaceId: "ws", path: "report.md", fileType: "markdown", order: 2, ...dates };

function subscribe(t: TestContext) {
  const pending: Array<() => void> = [];
  let menu!: (action: MenuAction) => void;
  let openBrowser!: (tab: BrowserTab) => void;
  let openFile!: (tab: FilePreviewTab) => void;
  const removed: string[] = [];
  const dispose = subscribeWorkspaceEvents({
    onBrowserCreated(listener) { openBrowser = listener; return () => removed.push("browser"); },
    plugins: { filePreview: { onCreated(listener) { openFile = listener; return () => removed.push("file"); } } },
    onMenuAction(listener) { menu = listener; return () => removed.push("menu"); }
  }, () => new Promise<void>(resolve => pending.push(resolve)));
  t.after(() => {
    if (!removed.length) dispose();
    assert.deepEqual(removed.sort(), ["browser", "file", "menu"]);
    useWorkbenchStore.setState(useWorkbenchStore.getInitialState(), true);
  });
  return { menu, openBrowser, openFile, pending, dispose };
}

test("global menu uses the current thread and respects settings and open dialogs", t => {
  const { menu } = subscribe(t);
  state().setWorkThreadFilter("thread");
  menu("new-workspace");
  assert.equal(state().workspaceDialogThreadId, "thread");
  menu("settings");
  assert.equal(state().settingsOpen, false);
  assert.equal(state().dialog, "workspace");
  state().closeDialog();
  menu("settings");
  menu("add-device");
  assert.equal(state().dialog, null);
  state().closeSettings();
  state().showAllWorkspaces();
  menu("new-workspace");
  assert.equal(state().workspaceDialogThreadId, null);
  state().closeDialog();
  menu("add-project");
  assert.equal(state().dialog, "project");
});

test("native tabs wait for the snapshot and the latest request wins across browser and file events", async t => {
  const { openBrowser, openFile, pending } = subscribe(t);
  state().openWorkspace({ id: "ws" });
  state().setActiveSession("ws", "shell");
  openBrowser(browser);
  openFile(file);
  assert.equal(state().activeSessionIds.ws, "shell");
  pending[1]!();
  await Promise.resolve();
  assert.equal(state().activeSessionIds.ws, "file");
  pending[0]!();
  await Promise.resolve();
  assert.equal(state().activeSessionIds.ws, "file");
});

test("tab refresh cannot overwrite navigation, a manual tab switch or subscription cleanup", async t => {
  const { openBrowser, openFile, pending, dispose } = subscribe(t);
  state().openWorkspace({ id: "ws" });
  openBrowser(browser);
  state().showAllProjects();
  pending[0]!();
  await Promise.resolve();
  assert.equal(state().activeWorkspaceId, null);
  assert.equal(state().activeSessionIds.ws, undefined);
  state().openWorkspace({ id: "ws" });
  openFile(file);
  state().setActiveSession("ws", "manual");
  pending[1]!();
  await Promise.resolve();
  assert.equal(state().activeSessionIds.ws, "manual");
  openBrowser(browser);
  dispose();
  pending[2]!();
  await Promise.resolve();
  assert.equal(state().activeSessionIds.ws, "manual");
});

test("provisioning notifications follow setup transitions without repeating a paused error", () => {
  const active: WorkThread = { id: "t", name: "Thread", status: "active", pinned: false, ...dates };
  const setup = { ...active, provisioning: { completed: 0 } };
  const paused = { ...setup, provisioning: { completed: 0, error: "Offline" } };
  assert.equal(provisioningNotice(undefined, active), undefined);
  assert.equal(provisioningNotice(setup, paused), "paused");
  assert.equal(provisioningNotice(paused, { ...paused }), undefined);
  assert.equal(provisioningNotice(paused, active), undefined);
  assert.equal(provisioningNotice(setup, active), "ready");
  assert.equal(provisioningNotice({ ...active, status: "planned", environment: { checkoutIds: [], workspaces: [
    { entryId: "e", configuration: { name: "ws", kind: "main", deviceId: "d", projectId: "p" } }
  ] } }, active), "ready");
});
