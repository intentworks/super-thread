import { documentLinkSchema, saveWorkThreadDocumentSchema, MAX_WORK_THREAD_DOCUMENT_LENGTH } from "../src/shared/contract";
import assert from "node:assert/strict";
import test from "node:test";
import { appSettingsSchema, createWorkThreadSchema, setWorkThreadPlanSchema, pendingWorkThreadSchema, pendingNoteSchema, finishWorkThreadSchema } from "../src/shared/contract";
import { defaultAppSettings } from "../src/shared/app-settings";

test("creation accepts optional Markdown without trimming it and bounds the content", () => {
  const content = "  ## Goal\n\n    code\n\n";
  assert.equal(createWorkThreadSchema.parse({ name: " Name ", content }).content, content);
  assert.deepEqual(createWorkThreadSchema.parse({ name: "Name" }), { name: "Name" });
  assert.equal(createWorkThreadSchema.safeParse({ name: "Name", content: "" }).success, true);
  assert.equal(createWorkThreadSchema.safeParse({ name: "Name", content: "x".repeat(MAX_WORK_THREAD_DOCUMENT_LENGTH + 1) }).success, false);
});

test("settings allow empty templates and reject invalid or unordered reminder thresholds", () => {
  const defaults = defaultAppSettings();
  assert.equal(appSettingsSchema.parse({ ...defaults, workThreadTemplate: "" }).workThreadTemplate, "");
  for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(appSettingsSchema.safeParse({ ...defaults, workThreadReminderDays: value }).success, false);
    assert.equal(appSettingsSchema.safeParse({ ...defaults, workThreadStrongReminderDays: value }).success, false);
  }
  assert.equal(appSettingsSchema.safeParse({ ...defaults, workThreadStrongReminderDays: 3 }).success, false);
  assert.equal(appSettingsSchema.safeParse({ ...defaults, workThreadStrongReminderDays: 2 }).success, false);
  assert.equal(appSettingsSchema.safeParse({ ...defaults, workThreadTemplate: "x".repeat(MAX_WORK_THREAD_DOCUMENT_LENGTH + 1) }).success, false);
  assert.equal(appSettingsSchema.safeParse({ ...defaults, unexpected: true }).success, false);
});
import { setWorkspacePinnedSchema, reorderWorkThreadsSchema, addProjectSchema, addRemoteDeviceSchema, browseDirectorySchema, createSessionSchema, createWorkspaceSchema, renameSessionSchema, renameWorkThreadSchema, renameWorkspaceSchema, reorderSessionsSchema, setupProjectSchema, updateProjectSchema, updateRemoteDeviceSchema } from "../src/shared/contract";

test("AddProject import and clone require a selected device at the contract boundary", () => {
  assert.equal(addProjectSchema.safeParse({ projectCode: "demo", mode: "import", deviceId: "dev_remote", path: "/srv/demo" }).success, true);
  assert.equal(addProjectSchema.safeParse({ projectCode: "demo", mode: "import", path: "/srv/demo" }).success, false);
  assert.equal(addProjectSchema.safeParse({ projectCode: "demo", mode: "clone", deviceId: "dev_local", repositoryUrl: "git@example.com:team/demo.git", parentDirectory: "/Users/me/code" }).success, true);
  assert.equal(addProjectSchema.safeParse({ projectCode: "demo", mode: "clone", deviceId: "dev_local", repositoryUrl: "git@example.com:team/demo.git", parentDirectory: "/Users/me/code", projectName: "demo-gpu" }).success, true);
  assert.equal(addProjectSchema.safeParse({ projectCode: "demo", mode: "clone", deviceId: "dev_local", repositoryUrl: "git@example.com:team/demo.git", parentDirectory: "/Users/me/code", projectName: "../demo" }).success, false);
  assert.equal(addProjectSchema.safeParse({ projectCode: "demo", mode: "clone", deviceId: "dev_remote", repositoryUrl: "git@example.com:team/demo.git", parentDirectory: "/srv" }).success, true);
  for (const deviceId of [undefined, "", null]) {
    assert.equal(addProjectSchema.safeParse({ projectCode: "demo", mode: "clone", deviceId, repositoryUrl: "git@example.com:team/demo.git", parentDirectory: "/srv" }).success, false);
  }
});

test("SetupProject requires the path that matches the selected setup mode", () => {
  assert.equal(setupProjectSchema.safeParse({ projectId: "project-1", deviceId: "dev_remote", mode: "import", path: "/srv/demo" }).success, true);
  assert.equal(setupProjectSchema.safeParse({ projectId: "project-1", deviceId: "dev_local", mode: "clone", parentDirectory: "/Users/me/code" }).success, true);
  assert.equal(setupProjectSchema.safeParse({ projectId: "project-1", deviceId: "dev_remote", mode: "import", parentDirectory: "/srv" }).success, false);
  assert.equal(setupProjectSchema.safeParse({ projectId: "project-1", deviceId: "dev_local", mode: "clone", path: "/Users/me/code/demo" }).success, false);
});

test("CreateWorkspace accepts an omitted thread but rejects an empty or null thread ID", () => {
  const base = { projectId: "project-1", deviceId: "dev_local", name: "standalone" };
  assert.deepEqual(createWorkspaceSchema.parse({ ...base, kind: "main" }), { ...base, kind: "main" });
  assert.equal(createWorkspaceSchema.safeParse({ ...base, kind: "worktree", baseBranch: "main" }).success, true);
  for (const workThreadId of ["", null]) {
    assert.equal(createWorkspaceSchema.safeParse({ ...base, kind: "main", workThreadId }).success, false);
  }
});

test("CreateWorkspace distinguishes a main checkout from an isolated worktree", () => {
  const base = { workThreadId: "thread-1", projectId: "project-1", deviceId: "dev_local", name: "demo" };
  assert.equal(createWorkspaceSchema.safeParse({ ...base, kind: "main" }).success, true);
  assert.equal(createWorkspaceSchema.safeParse({ ...base, kind: "main", baseBranch: "main" }).success, false);
  assert.equal(createWorkspaceSchema.safeParse({ ...base, kind: "worktree", baseBranch: "main" }).success, true);
  assert.equal(createWorkspaceSchema.safeParse({ ...base, kind: "worktree" }).success, false);
});

test("workspace links only accept checkout-relative paths on worktrees", () => {
  const base = { workThreadId: "thread", projectId: "project", deviceId: "local", name: "demo", kind: "worktree", baseBranch: "main" };
  assert.equal(createWorkspaceSchema.safeParse({ ...base, linkPaths: ["node_modules", ".env", "config/local file"] }).success, true);
  for (const path of ["/tmp/file", "../file", "a/../file", "a//file", ".git", "a/.GIT/config", "a\\b", "file\0name"]) {
    assert.equal(createWorkspaceSchema.safeParse({ ...base, linkPaths: [path] }).success, false, path);
  }
  assert.equal(createWorkspaceSchema.safeParse({ ...base, linkPaths: [".env", ".env"] }).success, false);
  assert.equal(createWorkspaceSchema.safeParse({ ...base, linkPaths: Array(257).fill(".env") }).success, false);
  assert.equal(createWorkspaceSchema.safeParse({ ...base, kind: "main", baseBranch: undefined, linkPaths: [] }).success, false);
});

test("UpdateProject accepts safe names and rejects path-like names", () => {
  assert.equal(updateProjectSchema.safeParse({ code: "demo", id: "project-1", name: "Runtime Core" }).success, true);
  assert.equal(updateProjectSchema.safeParse({ code: "demo", id: "project-1", name: "../runtime" }).success, false);
});

test("BrowseDirectory accepts a selected device and optional path", () => {
  assert.deepEqual(browseDirectorySchema.parse({ deviceId: "dev_remote", path: "  /srv  " }), { deviceId: "dev_remote", path: "/srv" });
  assert.equal(browseDirectorySchema.safeParse({ path: "/srv" }).success, false);
});

test("RenameSession requires a bounded non-empty name", () => {
  assert.equal(renameSessionSchema.safeParse({ id: "session-1", name: "logs" }).success, true);
  assert.equal(renameSessionSchema.safeParse({ id: "session-1", name: "" }).success, false);
  assert.equal(renameSessionSchema.safeParse({ id: "session-1", name: "x".repeat(81) }).success, false);
});

test("RenameWorkThread trims and bounds the name", () => {
  assert.deepEqual(renameWorkThreadSchema.parse({ id: "thread-1", name: "  Runtime work  " }), { id: "thread-1", name: "Runtime work" });
  for (const name of [" ", "x".repeat(81)]) {
    assert.equal(renameWorkThreadSchema.safeParse({ id: "thread-1", name }).success, false);
  }
  assert.equal(renameWorkThreadSchema.safeParse({ id: "thread-1", name: "Runtime", pinned: true }).success, false);
});

test("RenameWorkspace keeps workspace names path-safe and trims whitespace", () => {
  assert.deepEqual(renameWorkspaceSchema.parse({ id: "workspace-1", name: "  nvfp4-kernel  " }), { id: "workspace-1", name: "nvfp4-kernel" });
  for (const name of ["", "x".repeat(81), "a/b", "a\\b", "spaced name", "日本語"]) {
    assert.equal(renameWorkspaceSchema.safeParse({ id: "workspace-1", name }).success, false, name);
  }
  assert.equal(renameWorkspaceSchema.safeParse({ id: "workspace-1", name: "demo", kind: "main" }).success, false);
});

test("CreateSession supports managed terminal kinds and reorder validates workspace ownership input", () => {
  assert.equal(createSessionSchema.safeParse({ workspaceId: "workspace-1", kind: "shell" }).success, true);
  assert.equal(createSessionSchema.safeParse({ workspaceId: "workspace-1", kind: "codex" }).success, false);
  assert.equal(createSessionSchema.safeParse({ workspaceId: "workspace-1", kind: "tmux" }).success, false);
  assert.equal(createSessionSchema.safeParse({ workspaceId: "workspace-1", kind: "screen" }).success, false);
  assert.equal(reorderSessionsSchema.safeParse({ workspaceId: "workspace-1", sessionIds: ["session-2", "session-1"] }).success, true);
  assert.equal(reorderSessionsSchema.safeParse({ workspaceId: "workspace-1", sessionIds: [] }).success, false);
});

test("remote device tunnels validate both forwarding directions and reject duplicate bindings", () => {
  const base = { name: "GPU", host: "gpu.example", user: "builder", port: 22 };
  const tunnels = [
    { direction: "local-to-remote", sourcePort: 3000, destinationHost: "127.0.0.1", destinationPort: 3000 },
    { direction: "remote-to-local", sourcePort: 3000, destinationHost: "127.0.0.1", destinationPort: 4000 }
  ];
  assert.equal(addRemoteDeviceSchema.safeParse({ ...base, tunnels }).success, true);
  assert.equal(updateRemoteDeviceSchema.safeParse({ ...base, id: "dev_remote", tunnels }).success, true);
  assert.equal(addRemoteDeviceSchema.safeParse({ ...base, tunnels: [...tunnels, tunnels[0]] }).success, false);
  assert.equal(addRemoteDeviceSchema.safeParse({ ...base, tunnels: [{ ...tunnels[0], sourcePort: 0 }] }).success, false);
});


test("document IPC preserves whitespace and rejects invalid or oversized content", () => {
  const content = "  # Notes\n\n";
  assert.deepEqual(saveWorkThreadDocumentSchema.parse({ id: "thread", content, baseRevision: 3 }), { id: "thread", content, baseRevision: 3 });
  assert.equal(saveWorkThreadDocumentSchema.safeParse({ id: "thread", content: "", baseRevision: 0 }).success, true);
  for (const input of [{ id: "", content, baseRevision: 0 }, { id: "thread", content, baseRevision: -1 }, { id: "thread", content }, { id: "thread", content: null, baseRevision: 0 }, { id: "thread", content, path: "/tmp/notes.md", baseRevision: 0 }, { id: "thread", content: "x".repeat(MAX_WORK_THREAD_DOCUMENT_LENGTH + 1), baseRevision: 0 }]) {
    assert.equal(saveWorkThreadDocumentSchema.safeParse(input).success, false);
  }
});


test("document links allow web/email URLs and reject local or executable protocols", () => {
  for (const url of ["https://example.com/docs", "http://localhost:3000", "mailto:hello@example.com"]) {
    assert.equal(documentLinkSchema.safeParse(url).success, true);
  }
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "vscode://file/tmp", "./relative.md"]) {
    assert.equal(documentLinkSchema.safeParse(url).success, false);
  }
});


test("work thread moves validate identity and insertion placement", () => {
  assert.equal(reorderWorkThreadsSchema.safeParse({ id: "a", targetId: "b", placement: "before" }).success, true);
  for (const input of [
    { id: "", targetId: "b", placement: "before" },
    { id: "a", targetId: "", placement: "after" },
    { id: "a", targetId: "b", placement: "above" },
    { id: "a", targetId: "b", placement: "before", pinned: true }
  ]) assert.equal(reorderWorkThreadsSchema.safeParse(input).success, false);
});

test("project mutations require a safe project code at the IPC boundary", () => {
  const input = { mode: "import", deviceId: "dev_local", path: "/code/demo" };
  assert.equal(addProjectSchema.safeParse(input).success, false);
  assert.equal(updateProjectSchema.safeParse({ id: "project", name: "Demo" }).success, false);
  for (const code of ["", " ", ".", "..", "../demo", "a/b", "a\\b", "a\0b", "x".repeat(81)]) {
    assert.equal(addProjectSchema.safeParse({ ...input, projectCode: code }).success, false);
    assert.equal(updateProjectSchema.safeParse({ id: "project", name: "Demo", code }).success, false);
  }
  assert.equal(addProjectSchema.parse({ ...input, projectCode: " demo-core " }).projectCode, "demo-core");
  assert.equal(updateProjectSchema.parse({ id: "project", name: "Demo", code: "demo.core-2" }).code, "demo.core-2");
});


test("workspace pin IPC accepts only an ID and a real boolean", () => {
  for (const pinned of [true, false]) assert.deepEqual(setWorkspacePinnedSchema.parse({ id: "workspace", pinned }), { id: "workspace", pinned });
  for (const input of [{ id: "", pinned: true }, { id: "workspace" }, { id: "workspace", pinned: "true" }, { id: "workspace", pinned: true, path: "/tmp/other" }]) {
    assert.equal(setWorkspacePinnedSchema.safeParse(input).success, false);
  }
});

test("work thread plans strictly validate links, activation modes and manual Finish selections", () => {
  const plan = { predecessorId: "first", mode: "automatic" };
  assert.equal(pendingNoteSchema.safeParse({ id: "next", plan }).success, false);
  for (const invalid of [{}, { ...plan, mode: "now" }, { ...plan, predecessorId: "  " }, { ...plan, other: true }]) {
    assert.equal(createWorkThreadSchema.safeParse({ name: "later", plan: invalid }).success, false);
    assert.equal(setWorkThreadPlanSchema.safeParse({ id: "next", plan: invalid }).success, false);
    assert.equal(pendingWorkThreadSchema.safeParse({ id: "next", plan: invalid }).success, false);
  }
  const finish = { id: "first", workspaceIds: [], forceWorkspaceIds: [] };
  assert.equal(finishWorkThreadSchema.safeParse({ ...finish, startThreadIds: ["next", "next"] }).success, false);
  assert.equal(finishWorkThreadSchema.safeParse({ ...finish, outcome: "cancelled", startThreadIds: ["next"] }).success, false);
});
