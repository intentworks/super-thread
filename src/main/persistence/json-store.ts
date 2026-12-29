import { localCalendarWeek } from "../../shared/weekly-review";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { constants } from "node:fs";
import { dirname } from "node:path";
import type { AppSnapshot, Project, Session, Todo, Workspace, WorkThread } from "../../shared/domain";
import { CURRENT_SCHEMA_VERSION, emptySnapshot, workThreadColors } from "../../shared/domain";
import { defaultAppSettings } from "../../shared/app-settings";
import { appSettingsSchema } from "../../shared/contract";
import { FILE_PREVIEW_PLUGIN_ID, type FilePreviewTab } from "../../shared/plugins/file-preview";
import { canonicalProjectCode, projectCodeSchema, repositoryCodeFromUrl } from "../../shared/project-code";

// Match the previous bundled template exactly so edited templates are preserved.
const previousDefaultWorkThreadTemplate = "## 目标\n\n这项工作要解决什么问题、实现什么结果？\n\n## 范围\n\n本次包含哪些内容、不包含哪些内容？\n\n## 完成标准\n\n怎样确认工作完成？需要哪些验证、review 或合并？\n";

export class JsonStore {
  private writes: Promise<unknown> = Promise.resolve();
  private data: AppSnapshot = emptySnapshot();

  constructor(private readonly filePath: string) {}

  async load(): Promise<AppSnapshot> {
    let source: string;
    try {
      source = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      await this.save(this.data);
      return this.snapshot();
    }
    const stored = JSON.parse(source) as StoredSnapshot;
    const migrated = migrateSnapshot(stored);
    const initializesDocumentWeek = stored.workThreads?.some(thread => thread.ongoing && !thread.documentWeek);
    const usesPreviousDefaultTemplate = migrated.settings.workThreadTemplate === previousDefaultWorkThreadTemplate;
    if (usesPreviousDefaultTemplate) {
      migrated.settings.workThreadTemplate = defaultAppSettings().workThreadTemplate;
    }
    if (stored.schemaVersion !== CURRENT_SCHEMA_VERSION || usesPreviousDefaultTemplate || initializesDocumentWeek) {
      if ((stored.schemaVersion ?? 0) < 20) {
        try { await copyFile(this.filePath, `${this.filePath}.before-v20.bak`, constants.COPYFILE_EXCL); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      }
      await this.save(migrated);
    }
    this.data = migrated;
    return this.snapshot();
  }

  snapshot(): AppSnapshot {
    return structuredClone(this.data);
  }

  // Called under exclusive() during a task read/write or mode handoff.
  async restoreTasks(taskBoards: import("../../shared/tasks").TaskBoard[]) {
    const next = { ...this.data, taskBoards };
    await this.save(next);
    this.data = next;
  }

  async restoreBusinessWrite(next: AppSnapshot) {
    const threads = new Set(next.workThreads.map(t => t.id));
    const restored = {...this.data, workThreads: next.workThreads, settings: next.settings,
      taskBoards: this.data.taskBoards?.filter(board => threads.has(board.workThreadId)),
      projects: next.projects, standaloneTodos: next.standaloneTodos, workspaces: next.workspaces,
      checkouts: next.checkouts};
    await this.save(restored);
    this.data = restored;
  }

  beforeSave?: (current: AppSnapshot, next: AppSnapshot) => Promise<(() => void) | undefined>;

  exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation);
    this.writes = result.catch(() => {});
    return result;
  }

  update(mutator: (draft: AppSnapshot) => void): Promise<AppSnapshot> {
    // Autosave and runtime updates must mutate the latest committed snapshot in order.
    return this.exclusive(async () => {
      const next = this.snapshot();
      mutator(next);
      const committed = await this.beforeSave?.(this.data, next);
      await this.save(next);
      this.data = next;
      committed?.();
      return this.snapshot();
    });
  }

  private async save(data: AppSnapshot): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    await writeFile(temporary, `${JSON.stringify(data, null, 2)}\n`, "utf8");
    await rename(temporary, this.filePath);
  }
}

type StoredSession = Omit<Session, "kind"> & {
  kind?: string;
  tmuxSessionName?: string; tmuxClientSessionName?: string; tmuxWindowKey?: string; tmuxWindowName?: string;
  fallbackMessage?: string;
};
type StoredProject = Omit<Project, "code"> & { code?: string };
type StoredTodo = Todo & { type?: unknown };
type StoredSnapshot = Omit<Partial<AppSnapshot>, "sessions" | "projects" | "workThreads" | "standaloneTodos"> & {
  filePreviewTabs?: Omit<FilePreviewTab, "pluginId">[];
  sessions?: StoredSession[];
  projects?: StoredProject[];
  workThreads?: StoredWorkThread[];
  standaloneTodos?: StoredTodo[];
};

function migrateSnapshot(stored: StoredSnapshot): AppSnapshot {
  const base = emptySnapshot();
  const storedSessions: StoredSession[] = stored.sessions ?? base.sessions;
  const tmuxSessionNames = new Map(storedSessions
    .filter((session) => session.kind === "tmux" && session.tmuxSessionName)
    .map((session) => [session.workspaceId, session.tmuxSessionName!]));
  const { filePreviewTabs, ...current } = stored;
  const data: AppSnapshot = {
    ...base,
    ...current,
    schemaVersion: CURRENT_SCHEMA_VERSION,
    settings: appSettingsSchema.parse({ ...base.settings, ...stored.settings }),
    workThreads: (stored.workThreads ?? base.workThreads).map((thread) => normalizeWorkThread(thread, (stored.schemaVersion ?? 0) < 20)),
    standaloneTodos: (stored.standaloneTodos ?? []).map(({ type: _legacyType, ...todo }) => todo),
    projects: migrateProjects(stored.projects ?? []),
    devices: stored.devices ?? base.devices,
    connections: stored.connections ?? base.connections,
    checkouts: stored.checkouts ?? base.checkouts,
    workspaces: (stored.workspaces ?? base.workspaces).map((workspace) => normalizeWorkspace(workspace, tmuxSessionNames.get(workspace.id))),
    browserTabs: stored.browserTabs ?? [],
    pluginTabs: [...(stored.pluginTabs ?? []), ...(filePreviewTabs ?? []).map(tab => ({
      ...tab, pluginId: FILE_PREVIEW_PLUGIN_ID
    }))],
    sessions: storedSessions.filter((session) => session.kind !== "tmux").map(normalizeSession)
  };
  if ((stored.schemaVersion ?? 0) < 11) {
    for (const workspace of data.workspaces) {
      data.sessions.filter((session) => session.workspaceId === workspace.id)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .forEach((session, index) => { session.order = index; });
    }
  }
  if ((stored.schemaVersion ?? 0) < 20) {
    const archivedIds = new Set((stored.workThreads ?? []).filter((thread) => thread.status === "archived").map((thread) => thread.id));
    const removed = new Set<string>();
    for (const workspace of data.workspaces) {
      if (!workspace.workThreadId || !archivedIds.has(workspace.workThreadId)) continue;
      removed.add(workspace.id);
      const thread = data.workThreads.find((thread) => thread.id === workspace.workThreadId)!;
      thread.projectIds = [...new Set([...(thread.projectIds ?? []), workspace.projectId])];
      if (workspace.deletion && !thread.workspaceChanges?.some((record) => record.workspaceId === workspace.id)) {
        (thread.workspaceChanges ??= []).push(workspace.deletion);
      }
    }
    // Metadata-only retirement. Never invoke Git, SSH, PTYs or filesystem cleanup here.
    data.workspaces = data.workspaces.filter((workspace) => !removed.has(workspace.id));
    data.sessions = data.sessions.filter((session) => !removed.has(session.workspaceId));
    data.browserTabs = data.browserTabs.filter((tab) => !removed.has(tab.workspaceId));
    data.pluginTabs = data.pluginTabs?.filter(tab => !removed.has(tab.workspaceId));
  }
  return data;
}

function migrateProjects(projects: StoredProject[]): Project[] {
  // Reserve explicit codes first so legacy backfills cannot take an existing code.
  const reserved = new Set(projects.flatMap((project) => {
    const parsed = projectCodeSchema.safeParse(project.code);
    return parsed.success ? [canonicalProjectCode(parsed.data)] : [];
  }));
  const assigned = new Set<string>();
  return projects.map((project) => {
    const parsed = projectCodeSchema.safeParse(project.code);
    let code: string;
    if (parsed.success && !assigned.has(canonicalProjectCode(parsed.data))) {
      code = parsed.data;
    } else {
      const source = parsed.success ? parsed.data : (project.repositoryUrl ? repositoryCodeFromUrl(project.repositoryUrl) : "") || project.name;
      const candidate = source.trim().replace(/[\\/\u0000-\u001f\u007f]/g, "-").slice(0, 80).trim();
      const base = projectCodeSchema.safeParse(candidate).success ? candidate : "project";
      code = base;
      for (let suffix = 2; reserved.has(canonicalProjectCode(code)) || assigned.has(canonicalProjectCode(code)); suffix += 1) {
        const ending = `-${suffix}`;
        code = `${base.slice(0, 80 - ending.length)}${ending}`;
      }
    }
    assigned.add(canonicalProjectCode(code));
    return { ...project, code };
  });
}

function normalizeWorkspace(workspace: Workspace, legacyTmuxSessionName?: string): Workspace {
  return { ...workspace, kind: workspace.kind ?? "worktree", tmuxSessionName: workspace.tmuxSessionName ?? legacyTmuxSessionName };
}

/** Legacy persisted threads may carry a priority ("high" | "normal" | "low") instead of pinned. */
type StoredWorkThread = Omit<WorkThread, "pinned" | "status"> & { status: WorkThread["status"] | "archived"; archivedAt?: string; pinned?: boolean; priority?: unknown; type?: unknown };

function normalizeWorkThread(workThread: StoredWorkThread, initializeTiming: boolean): WorkThread {
  const { priority, archivedAt, type: _legacyType, color, ...rest } = workThread;
  const validColor = workThreadColors.find(candidate => candidate === color);
  const thread: WorkThread = {
    ...rest,
    status: rest.status === "archived" ? "finished" : rest.status,
    pinned: rest.pinned ?? priority === "high",
    ...(validColor ? { color: validColor } : {}),
    sidebarOrder: Number.isSafeInteger(rest.sidebarOrder) && rest.sidebarOrder! >= 0 ? rest.sidebarOrder : undefined,
    document: workThread.document ?? "",
    ...(rest.ongoing && !rest.documentWeek ? { documentWeek: localCalendarWeek(new Date()).firstDay } : {}),
    todos: workThread.todos ?? []
  };
  if (rest.status === "archived") {
    const created = Date.parse(rest.createdAt);
    const timestamp = [archivedAt, rest.completion?.finishedAt, rest.updatedAt].find((value) => value && Number.isFinite(Date.parse(value)) && (!Number.isFinite(created) || Date.parse(value) >= created));
    thread.finishedAt = timestamp;
    thread.finishedAtEstimated = timestamp !== archivedAt || !timestamp;
    thread.elapsedMs = timestamp && Number.isFinite(created) ? Math.max(0, Date.parse(timestamp) - created) : undefined;
    thread.timingUnknown = thread.elapsedMs === undefined;
    delete thread.activeSince;
  } else if (initializeTiming && thread.status === "active") {
    thread.elapsedMs ??= 0;
    thread.activeSince ??= thread.createdAt;
  }
  return thread;
}

function normalizeSession(session: StoredSession): Session {
  const { codexResultUnread, fallbackMessage: _fallback,
    tmuxSessionName: _tmux, tmuxClientSessionName: _client, tmuxWindowKey: _key, tmuxWindowName: _window,
    kind, ...current } = session;
  const resultUnread = current.resultUnread ?? codexResultUnread;
  return {
    kind: "shell",
    order: 0,
    cwd: undefined,
    ...current,
    // Keep the tab and cwd, but never auto-launch removed managed tools.
    ...(kind === "codex" ? { status: "exited" as const, pid: undefined, shell: "shell", exitReason: "runtime-stopped" as const, restoreError: undefined } : {}),
    activityStatus: kind !== "codex" && session.status === "running" ? resultUnread ? "waiting-input" : current.activityStatus ?? "idle" : undefined,
    resultUnread
  };
}
