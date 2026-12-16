import assert from "node:assert/strict";
import test from "node:test";
import { emptySnapshot } from "../src/shared/domain";
import { isNewUser, onboardingContext, recoveredOnboardingComplete, type OnboardingProgress } from "../src/renderer/src/features/workspace/onboarding";
import { useOnboardingStore } from "../src/renderer/src/state/onboarding-store";
import { useWorkbenchStore } from "../src/renderer/src/state/workbench-store";
import type { WorkThreadCreation } from "../src/shared/work-thread-creation";

function fixture() {
  const snapshot = emptySnapshot();
  snapshot.devices.push({ id: "local", name: "This Mac", type: "local", status: "online", createdAt: "now" });
  snapshot.projects.push({ id: "project", name: "App", code: "app", createdAt: "now", updatedAt: "now" });
  snapshot.checkouts.push({ id: "checkout", projectId: "project", deviceId: "local", path: "/tmp/app", isGit: false, createdAt: "now" });
  snapshot.workThreads.push({ id: "thread", name: "First work", pinned: false, status: "active", createdAt: "now", updatedAt: "now" });
  snapshot.workspaces.push({ id: "workspace", name: "first", projectId: "project", deviceId: "local", checkoutId: "checkout", workThreadId: "thread", kind: "main", path: "/tmp/app", branch: "", baseBranch: "", status: "ready", createdAt: "now", updatedAt: "now" });
  snapshot.sessions.push({ id: "terminal", workspaceId: "workspace", kind: "shell", name: "Terminal", shell: "/bin/zsh", status: "running", createdAt: "now" });
  const progress: OnboardingProgress = { status: "active", deviceId: "local", projectId: "project", checkoutId: "checkout", threadId: "thread", expectedWorkspaces: 1 };
  return { snapshot, progress };
}

test("only an unused installation is automatically eligible, including the built-in local device", () => {
  const snapshot = emptySnapshot();
  snapshot.devices.push(fixture().snapshot.devices[0]!);
  assert.equal(isNewUser(snapshot), true);
  snapshot.devices.push({ id: "remote", name: "Server", type: "remote", status: "offline", createdAt: "now" });
  assert.equal(isNewUser(snapshot), false);
  for (const key of ["projects", "checkouts", "workThreads", "workspaces", "sessions"] as const) {
    const used = emptySnapshot();
    Object.assign(used, { [key]: fixture().snapshot[key] });
    assert.equal(isNewUser(used), false, key);
  }
  const used = emptySnapshot();
  used.standaloneTodos.push({ id: "todo", title: "Existing work", date: "2026-12-11", createdAt: "now", updatedAt: "now" });
  assert.equal(isNewUser(used), false);
});

test("progress requires a checkout on the chosen device and follows missing entity dependencies", () => {
  const { snapshot, progress } = fixture();
  assert.equal(onboardingContext(snapshot, progress).selectedWorkspace?.id, "workspace");
  snapshot.devices = [];
  assert.equal(onboardingContext(snapshot, progress).checkout, undefined);
  assert.equal(onboardingContext(snapshot, progress).thread, undefined);
  snapshot.devices = fixture().snapshot.devices;
  snapshot.checkouts[0]!.deviceId = "another-device";
  assert.equal(onboardingContext(snapshot, progress).checkout, undefined);
  snapshot.checkouts = fixture().snapshot.checkouts;
  snapshot.projects = [];
  assert.equal(onboardingContext(snapshot, progress).thread, undefined);
});

test("restart recovery waits for the whole batch, initialized terminals, and matching project/device", () => {
  const { snapshot, progress } = fixture();
  assert.equal(recoveredOnboardingComplete(snapshot, progress), true);
  assert.equal(recoveredOnboardingComplete(snapshot, { ...progress, expectedWorkspaces: 2 }), false);
  snapshot.sessions[0]!.status = "exited";
  assert.equal(recoveredOnboardingComplete(snapshot, progress), false);
  snapshot.sessions[0]!.status = "running";
  snapshot.workspaces[0]!.projectId = "other";
  assert.equal(recoveredOnboardingComplete(snapshot, progress), false);
  snapshot.workspaces[0]!.projectId = "project";
  snapshot.workspaces[0]!.status = "error";
  assert.equal(recoveredOnboardingComplete(snapshot, progress), false);
});

test("changing a selected device/project resets only guide associations, and cancelled dialogs do not advance", () => {
  useOnboardingStore.setState({ progress: fixture().progress, dialog: null });
  const guide = useOnboardingStore.getState();
  guide.setDialog("device");
  useWorkbenchStore.getState().closeDialog();
  assert.deepEqual(useOnboardingStore.getState().progress, fixture().progress);
  assert.equal(useOnboardingStore.getState().dialog, null);
  guide.selectDevice("remote");
  assert.deepEqual(useOnboardingStore.getState().progress, { status: "active", deviceId: "remote" });
  guide.markDeviceChecked("remote");
  assert.equal(useOnboardingStore.getState().checkedDeviceId, "remote");
  guide.selectProject("new-project", "remote", "new-checkout");
  const persisted = useOnboardingStore.persist.getOptions().partialize!(useOnboardingStore.getState());
  assert.deepEqual(persisted, { progress: { status: "active", deviceId: "remote", projectId: "new-project", checkoutId: "new-checkout" } });
  guide.selectDevice("another-remote");
  assert.equal(useOnboardingStore.getState().checkedDeviceId, null);
});

test("creation tracking ignores unrelated work and retains identity through partial failure and retries", () => {
  useOnboardingStore.setState({ progress: { ...fixture().progress, operationId: "mine" }, dialog: null });
  const creation: WorkThreadCreation = { operationId: "other", name: "First", status: "completed", workspaces: [], entries: [] };
  useOnboardingStore.getState().trackCreation(creation);
  assert.equal(useOnboardingStore.getState().progress?.status, "active");
  Object.assign(creation, { operationId: "mine", threadId: "thread", status: "paused", entries: [{ entryId: "one", workspaceId: "workspace", status: "succeeded" }, { entryId: "two", status: "failed" }] });
  useOnboardingStore.getState().trackCreation(creation);
  assert.equal(useOnboardingStore.getState().progress?.expectedWorkspaces, 2);
  assert.deepEqual(useOnboardingStore.getState().progress?.workspaceIds, ["workspace"]);
  assert.equal(useOnboardingStore.getState().progress?.status, "active");
  creation.status = "completed";
  useOnboardingStore.getState().trackCreation(creation);
  assert.equal(useOnboardingStore.getState().progress?.status, "completed");
  useOnboardingStore.getState().update({ status: "skipped" });
  useOnboardingStore.getState().trackCreation(creation);
  assert.equal(useOnboardingStore.getState().progress?.status, "skipped");
});
