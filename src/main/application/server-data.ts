import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { emptySnapshot, type AppSnapshot } from "../../shared/domain";
import type { AgentData, Assistant } from "./assistant";
import type { AssistantInput } from "../../shared/assistant";
import type { RunStatus } from "../../shared/server-mode";

export function businessData(snapshot: AppSnapshot) {
  const { settings, projects, standaloneTodos, schemaVersion } = snapshot;
  return {
    schemaVersion,
    settings,
    standaloneTodos,
    projects: projects.map(({ repositoryUrl: _localRemote, ...project }) => project),
    workThreads: snapshot.workThreads.map((thread) => ({
      ...thread,
      document: thread.document ?? "",
      todos: thread.todos ?? [],
      environment: undefined,
      provisioning: undefined,
      workspaceChanges: thread.workspaceChanges?.map((change) => ({ ...change, path: "" })),
      codexSessions: thread.codexSessions?.map((session) => ({ ...session, cwd: "" })),
    })),
    links: snapshot.workspaces.map((workspace) => {
      const target = snapshot.workThreads.some((thread) => thread.autonomousExecution?.workspaceId === workspace.id);
      const connection = target ? snapshot.connections.find((item) => item.deviceId === workspace.deviceId) : undefined;
      return {
        id: workspace.id,
        projectId: workspace.projectId,
        workThreadId: workspace.workThreadId,
        ...(target && {
          deviceId: workspace.deviceId,
          path: workspace.path,
          transport: connection?.transport,
          host: connection?.config.host,
          user: connection?.config.user,
          port: connection?.config.port,
        }),
      };
    }),
  };
}
export type BusinessData = ReturnType<typeof businessData>;
export function fingerprint(data: unknown) {
  return createHash("sha256").update(JSON.stringify(data)).digest("hex");
}

// Compare the JSON wire representation. Object key order can change on cache reload;
// array order, values and the original wire digest used for compare-and-swap still matter.
export function sameWireData(left: unknown, right: unknown) {
  return isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)));
}

export function serverSnapshot(data: BusinessData): AppSnapshot {
  const base = emptySnapshot();
  if (data.schemaVersion !== base.schemaVersion && data.schemaVersion !== base.schemaVersion - 1)
    throw Error("Incompatible server schema.");
  const ids = new Set(data.workThreads.map((thread) => thread.id));
  const projects = new Set(data.projects.map((project) => project.id));
  if (
    ids.size !== data.workThreads.length ||
    projects.size !== data.projects.length ||
    data.links.some(
      (link) => !projects.has(link.projectId) || (link.workThreadId && !ids.has(link.workThreadId)),
    )
  )
    throw Error("Invalid workspace references.");
  for (const thread of data.workThreads) {
    const config = thread.autonomousExecution;
    if (!config) continue;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(config.dailyTime) || !config.timeZone)
      throw Error("Invalid autonomous execution settings.");
    try { new Intl.DateTimeFormat("en", { timeZone: config.timeZone }); }
    catch { throw Error("Invalid autonomous execution time zone."); }
    const target = data.links.find((link) => link.id === config.workspaceId);
    if (config.enabled && (!config.workspaceId || !target || target.workThreadId !== thread.id || !target.deviceId || !target.path))
      throw Error("Autonomous execution Workspace is unavailable.");
  }
  // Assistant only reads the project and thread links.
  return { ...base, ...data, schemaVersion: base.schemaVersion, workspaces: data.links as unknown as AppSnapshot["workspaces"] };
}

export interface Transfer {
  taskBoards?: import("../../shared/tasks").TaskBoard[];
  data: BusinessData;
  agent: AgentData;
  zone: string;
  serverDeviceId?: string;
}
export type Operation =
  | { action: "health" | "check" | "read" | "status" | "return" | "activate" }
  | { action: "tasks"; input: import("../../shared/tasks").TaskCommand }
  | { action: "run-queue" | "cancel-thread"; workThreadId: string; serverDeviceId?: string }
  | { action: "upload"; transfer: Transfer }
  | { action: "commit"; base: string; data: BusinessData }
  | { action: "assistant"; input: AssistantInput }
  | { action: "lookup"; args: Parameters<Assistant["lookup"]> };
export interface Envelope {
  version: 1;
  owner: string;
  generation: string;
  operation: Operation;
}
export interface ServerReply {
  activity?: import("../../shared/tasks").TaskView["activity"];
  board?: import("../../shared/tasks").TaskBoard;
  taskBoards?: import("../../shared/tasks").TaskBoard[];
  taskProtocol?: number;
  protocol?: number;
  digest?: string;
  codex?: string;
  serverBundleDigest?: string;
  run?: RunStatus;
  autonomousRuns?: import("../../shared/server-mode").AutonomousRun[];
  agent?: AgentData;
  data?: BusinessData;
  value?: unknown;
}

// Restore shared records while keeping device-only execution coordinates local.
export function mergeBusinessData(cache: AppSnapshot, data: BusinessData): AppSnapshot {
  serverSnapshot(data);
  const previous = new Map(cache.workThreads.map((thread) => [thread.id, thread]));
  const restored = {
    ...cache,
    settings: data.settings,
    standaloneTodos: data.standaloneTodos,
    projects: data.projects.map((project) => ({
      ...project,
      repositoryUrl: cache.projects.find((local) => local.id === project.id)?.repositoryUrl,
    })),
    workThreads: data.workThreads.map((thread) => {
      const local = previous.get(thread.id);
      return {
        ...thread,
        environment: local?.environment,
        provisioning: local?.provisioning,
        workspaceChanges: thread.workspaceChanges?.map((change) => ({
          ...change,
          path: local?.workspaceChanges?.find((item) => item.workspaceId === change.workspaceId)?.path ?? "",
        })),
        codexSessions: thread.codexSessions?.map((session) => ({
          ...session,
          cwd:
            local?.codexSessions?.find(
              (item) => item.codexSessionId === session.codexSessionId && item.deviceId === session.deviceId,
            )?.cwd ?? "",
        })),
      };
    }),
  };
  if (!sameWireData(businessData(restored).links, data.links))
    throw Error("Workspace bindings changed. Recover the matching device backup.");
  return restored;
}
