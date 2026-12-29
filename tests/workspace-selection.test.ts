import assert from "node:assert/strict";
import test from "node:test";
import { resolveWorkspacePage } from "../src/renderer/src/features/workspace/use-workspace-page";
import { workspaceOverview, formatDocumentUpdate, workThreadDocumentUpdate, workThreadsByDocumentUpdate, resolveSelectionId, sidebarWorkThreads, sortedWorkThreads, visibleWorkspaces, workspaceProjectName } from "../src/renderer/src/features/workspace/selection";
import { emptySnapshot, type Workspace } from "../src/shared/domain";

test("workspace selection adopts the first project added after the dialog mounts", () => {
  assert.equal(resolveSelectionId("", null, []), "");
  assert.equal(resolveSelectionId("", null, [{ id: "project-1" }]), "project-1");
});

test("workspace selection preserves valid choices and replaces stale ones", () => {
  const items = [{ id: "project-1" }, { id: "project-2" }];
  assert.equal(resolveSelectionId("project-2", "project-1", items), "project-2");
  assert.equal(resolveSelectionId("missing", "project-1", items), "project-1");
  assert.equal(resolveSelectionId("missing", "also-missing", items), "project-1");
});

test("work threads sort pinned first and keep creation order otherwise", () => {
  const threads = [
    { id: "plain-new", name: "Plain new", status: "active" as const, pinned: false, createdAt: "2026-02-01", updatedAt: "now" },
    { id: "pinned-new", name: "Pinned new", status: "active" as const, pinned: true, createdAt: "2026-03-01", updatedAt: "now" },
    { id: "plain-old", name: "Plain old", status: "active" as const, pinned: false, createdAt: "2026-01-01", updatedAt: "now" },
    { id: "pinned-old", name: "Pinned old", status: "active" as const, pinned: true, createdAt: "2026-01-01", updatedAt: "now" }
  ];

  assert.deepEqual(sortedWorkThreads(threads).map((thread) => thread.id), ["pinned-old", "pinned-new", "plain-old", "plain-new"]);
  assert.deepEqual(threads.map((thread) => thread.id), ["plain-new", "pinned-new", "plain-old", "pinned-old"]);
  const custom = threads.map((thread, index) => ({ ...thread, sidebarOrder: index }));
  assert.deepEqual(sortedWorkThreads(custom).map((thread) => thread.id), ["pinned-new", "pinned-old", "plain-new", "plain-old"]);
  assert.deepEqual(workThreadsByDocumentUpdate(custom).map((thread) => thread.id), workThreadsByDocumentUpdate(threads).map((thread) => thread.id));
});

test("sidebar prioritizes Active, Planned, Pending before color, pins and manual order", () => {
  const thread = { name: "Thread", pinned: false, createdAt: "now", updatedAt: "now" };
  const rows = sidebarWorkThreads([
    { ...thread, id: "pending", status: "pending", pinned: true, color: "red", sidebarOrder: 0 },
    { ...thread, id: "planned", status: "planned" },
    { ...thread, id: "planned-pin", status: "planned", pinned: true, color: "blue" },
    { ...thread, id: "second", status: "active", sidebarOrder: 2 },
    { ...thread, id: "first", status: "active", sidebarOrder: 1 },
    { ...thread, id: "active-blue", status: "active", color: "blue", sidebarOrder: 5 },
    { ...thread, id: "active-red", status: "active", color: "red", sidebarOrder: 9 },
    { ...thread, id: "done", status: "finished", pinned: true }
  ]);
  assert.deepEqual(rows.map((row) => row.id), ["active-red", "active-blue", "first", "second", "planned-pin", "planned", "pending"]);
});

const workspace = (id: string, workThreadId: string | undefined, projectId: string): Workspace => ({
  id,
  name: id,
  workThreadId,
  projectId,
  deviceId: "device-1",
  checkoutId: "checkout-1",
  path: `/tmp/${id}`,
  branch: `work/${id}`,
  baseBranch: "main",
  status: "ready",
  createdAt: "now",
  updatedAt: "now"
});

test("Pending workspaces open in explicit thread scope regardless of activity, while Finished stays hidden", () => {
  const snapshot = emptySnapshot();
  snapshot.workThreads.push({ id: "pending", name: "Pending", status: "pending", pinned: false, createdAt: "now", updatedAt: "now" });
  snapshot.workspaces.push(workspace("live-workspace", "pending", "project"));
  snapshot.sessions.push({ id: "live-terminal", workspaceId: "live-workspace", name: "Terminal", status: "running", shell: "zsh", createdAt: "now" });
  snapshot.runningCodexSessions = [{ terminalId: "live-terminal", runId: "ab".repeat(16), codexSessionId: "conversation", cwd: "/tmp", lastSeenAt: "now" }];
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "all-workspaces" }), []);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "pending" }).map((item) => item.id), ["live-workspace"]);
  snapshot.runningCodexSessions = [];
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "pending" }).map((item) => item.id), ["live-workspace"]);
  snapshot.workThreads[0]!.status = "finished";
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "pending" }), []);
});

test("workspace scopes exclude workspaces in archived work threads", () => {
  const snapshot = emptySnapshot();
  snapshot.workThreads.push(
    { id: "thread-active", name: "Active", status: "active", pinned: false, createdAt: "now", updatedAt: "now" },
    { id: "thread-archived", name: "Archived", status: "finished", pinned: false, createdAt: "now", updatedAt: "now", finishedAt: "now" }
  );
  snapshot.workspaces.push(
    workspace("workspace-a", "thread-active", "project-a"),
    workspace("workspace-b", "thread-active", "project-b"),
    workspace("workspace-hidden", "thread-archived", "project-a"),
    workspace("standalone", undefined, "project-a")
  );

  assert.deepEqual(visibleWorkspaces(snapshot, { type: "all-workspaces" }).map((item) => item.id), ["workspace-a", "workspace-b", "standalone"]);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "project", id: "project-a" }).map((item) => item.id), ["workspace-a", "standalone"]);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "thread-active" }).map((item) => item.id), ["workspace-a", "workspace-b"]);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "work-thread", id: "thread-archived" }), []);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "all-work-threads" }), []);
  assert.deepEqual(visibleWorkspaces(snapshot, { type: "all-devices" }), []);
});

test("workspace sidebar labels include the owning project name", () => {
  const snapshot = emptySnapshot();
  snapshot.projects.push({ id: "project-a", name: "Runtime", code: "runtime", repositoryUrl: "git@example.com:runtime.git", defaultBranch: "main", createdAt: "now", updatedAt: "now" });
  const item = workspace("workspace-a", "thread-active", "project-a");

  assert.equal(workspaceProjectName(snapshot, item), "Runtime");
  assert.equal(workspaceProjectName(snapshot, workspace("workspace-b", "thread-active", "missing")), "Unknown project");
});

test("all work threads sort by document update, falling back to creation rather than metadata updates", () => {
  const threads = [
    { id: "pinned", name: "Pinned", status: "active" as const, pinned: true, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-10T00:00:00Z", documentUpdatedAt: "2026-10-02T00:00:00Z" },
    { id: "plain", name: "Plain", status: "active" as const, pinned: false, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-08T00:00:00Z", documentUpdatedAt: "2026-10-08T00:00:00Z" },
    { id: "new", name: "Unedited", status: "active" as const, pinned: false, createdAt: "2026-10-05T00:00:00Z", updatedAt: "2026-10-11T00:00:00Z" },
    { id: "finished", name: "Archived", status: "finished" as const, pinned: false, createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-12T00:00:00Z", documentUpdatedAt: "2026-10-03T00:00:00Z" }
  ];
  assert.deepEqual(workThreadsByDocumentUpdate(threads).map((thread) => thread.id), ["plain", "new", "finished", "pinned"]);
  assert.equal(workThreadDocumentUpdate(threads[2]!), "2026-10-05T00:00:00Z");
  assert.deepEqual(threads.map((thread) => thread.id), ["pinned", "plain", "new", "finished"]);
  threads[0]!.documentUpdatedAt = "2026-10-09T00:00:00Z";
  assert.equal(workThreadsByDocumentUpdate(threads)[0]?.id, "pinned");
});

test("document update labels use zero-padded local yyyy-MM-dd HH:mm in 24-hour time", () => {
  assert.equal(formatDocumentUpdate(new Date(2026, 9, 8, 9, 5).toISOString()), "2026-10-08 09:05");
  assert.equal(formatDocumentUpdate(new Date(2026, 0, 2, 0, 7).toISOString()), "2026-01-02 00:07");
  assert.equal(formatDocumentUpdate(new Date(2025, 11, 31, 23, 59).toISOString()), "2025-12-31 23:59");
  assert.equal(formatDocumentUpdate("invalid"), "—");
});


test("workspace overview distinguishes local activity from remote connections and sorts active workspaces without mutating them", () => {
  const snapshot = emptySnapshot();
  snapshot.workThreads = [
    { id: "active", name: "Active", status: "active", pinned: false, createdAt: "now", updatedAt: "now" },
    { id: "finished", name: "Archived", status: "finished", pinned: false, createdAt: "now", updatedAt: "now" }
  ];
  snapshot.workspaces = [workspace("empty", "active", "project"), workspace("one", "active", "project"), workspace("two", "active", "project"), workspace("tie", "active", "project"), workspace("hidden", "finished", "project")];
  snapshot.sessions = [
    { id: "legacy", workspaceId: "one", status: "running" },
    { id: "shell", workspaceId: "two", kind: "shell", status: "running" },
    { id: "remote", workspaceId: "two", kind: "shell", status: "running", activityStatus: "unknown" },
    { id: "tie", workspaceId: "tie", kind: "shell", status: "running", activityStatus: "unknown" },
    { id: "hidden", workspaceId: "hidden", kind: "shell", status: "running" },
    { id: "exited", workspaceId: "empty", kind: "shell", status: "exited" },
    { id: "failed", workspaceId: "empty", kind: "shell", status: "restore-failed" },
    { id: "idle-shell", workspaceId: "empty", kind: "shell", status: "running", activityStatus: "idle" },
    { id: "waiting-shell", workspaceId: "empty", kind: "shell", status: "running", activityStatus: "waiting-input" },
    { id: "idle-shell-2", workspaceId: "empty", kind: "shell", status: "running", activityStatus: "idle" },
    { id: "unknown", workspaceId: "empty", kind: "shell", status: "running", activityStatus: undefined }
  ].map((session) => ({ name: session.id, shell: "/bin/zsh", createdAt: "now", activityStatus: "busy", ...session })) as typeof snapshot.sessions;
  snapshot.browserTabs = [{ id: "browser", workspaceId: "empty", title: "Browser", url: "https://example.com", order: 0, createdAt: "now", updatedAt: "now" }];
  assert.deepEqual(workspaceOverview(snapshot).map(({ workspace, terminals, connected }) => [workspace.id, terminals, connected]), [["two", 1, 1], ["one", 1, 0], ["tie", 0, 1], ["empty", 0, 0]]);
  assert.equal(snapshot.workspaces[0]?.id, "empty");
  snapshot.sessions[2]!.activityStatus = "waiting-input";
  assert.deepEqual(workspaceOverview(snapshot).map((row) => row.workspace.id), ["one", "two", "tie", "empty"]);
});

test("workbench resolves the overview, project fallback and thread document independently", () => {
  const snapshot = emptySnapshot();
  const thread = { id: "thread", name: "Thread", status: "active" as const, pinned: false, createdAt: "now", updatedAt: "now" };
  const first = workspace("one", "thread", "p");
  const second = workspace("two", "thread", "p");
  snapshot.workThreads.push(thread);
  snapshot.workspaces.push(first, second);
  snapshot.projects.push({ id: "empty", name: "New", code: "new", createdAt: "now", updatedAt: "now" });
  const overview = { type: "all-workspaces" } as const;
  const scope = { type: "work-thread", id: "thread" } as const;
  assert.deepEqual(resolveWorkspacePage(snapshot, overview, "deleted"), overview);
  assert.deepEqual(resolveWorkspacePage(snapshot, overview, "two"), { type: "workspace", workspace: second });
  assert.deepEqual(resolveWorkspacePage(snapshot, { type: "project", id: "p" }, "deleted"), { type: "workspace", workspace: first });
  assert.deepEqual(resolveWorkspacePage(snapshot, { type: "project", id: "empty" }, "two"), { type: "empty-project", title: "New" });
  assert.deepEqual(resolveWorkspacePage(snapshot, scope, null), { type: "document", thread });
  assert.deepEqual(resolveWorkspacePage(snapshot, scope, "deleted"), { type: "workspace", workspace: first, thread });
  assert.deepEqual(resolveWorkspacePage(snapshot, scope, "two"), { type: "workspace", workspace: second, thread });
  for (const type of ["all-projects", "all-work-threads", "all-devices", "all-todos", "agent-tasks", "onboarding"] as const) {
    assert.deepEqual(resolveWorkspacePage(snapshot, { type }, "two"), { type });
  }
});

test("pending workspaces remain accessible in their thread and finished or missing threads fall back safely", () => {
  const snapshot = emptySnapshot();
  const scope = { type: "work-thread", id: "thread" } as const;
  snapshot.workThreads.push({ id: "thread", name: "Thread", status: "pending", pinned: false, createdAt: "now", updatedAt: "now" });
  snapshot.workspaces.push(workspace("one", "thread", "p"));
  assert.equal(resolveWorkspacePage(snapshot, scope, "one").type, "workspace");
  assert.equal(resolveWorkspacePage(snapshot, { type: "all-workspaces" }, "one").type, "all-workspaces");
  snapshot.workThreads[0]!.status = "finished";
  assert.equal(resolveWorkspacePage(snapshot, scope, "one").type, "document");
  snapshot.workThreads = [];
  assert.equal(resolveWorkspacePage(snapshot, scope, "one").type, "all-work-threads");
});
