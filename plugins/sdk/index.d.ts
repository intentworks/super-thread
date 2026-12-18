/** Public plugin types. Copy this file into a standalone plugin project. */
export interface PluginContext {
  workspace: { name: string; kind: "main" | "worktree"; branch: string; baseBranch: string; status: "ready" };
  project: { name: string; code: string };
  device: { name: string; type: "local" | "remote"; status: "online" | "offline" | "unknown" };
  thread: { name: string; status: "planned" | "active" | "pending" | "finished" } | null;
  stats: { totalTerminals: number; runningTerminals: number; openTodos: number; completedTodos: number };
}

export interface PluginResult {
  type: "text";
  title: string;
  content: string;
}

export type Run = (actionId: string, context: PluginContext) => PluginResult;

export interface TextInput { text: string }

export interface ListResult {
  type: "list";
  title: string;
  format: "lines" | "json-array";
  maxSelection?: number;
  items: Array<{ id: string; label: string; description?: string; content: string }>;
}

export type ActionResult = PluginResult | ListResult;
export type ActionRun = (actionId: string, context: PluginContext | undefined, input?: TextInput) => ActionResult;

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export interface PluginFile {
  readonly id: string;
  readonly name: string;
  readonly kind: "file" | "directory";
}

export interface HttpRequest {
  url: string;
  method?: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  json?: JsonValue;
  body?: string | Uint8Array;
  timeoutMs?: number;
  /** Optional UUID created before calling request, for use with cancel. */
  requestId?: string;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  json(): Promise<unknown>;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
}

export interface PluginPageAPI {
  readonly env: Readonly<Record<string, string | undefined>>;
  workspace: { getContext(): Promise<PluginContext> };
  files: {
    pickFile(access?: "read" | "write"): Promise<PluginFile | null>;
    pickFiles(access?: "read" | "write"): Promise<PluginFile[] | null>;
    pickDirectory(access?: "read" | "write"): Promise<PluginFile | null>;
    pickSaveFile(): Promise<PluginFile | null>;
    list(directory: PluginFile, path?: string): Promise<PluginFile[]>;
    readText(file: PluginFile, path?: string): Promise<string>;
    readBytes(file: PluginFile, path?: string): Promise<Uint8Array>;
    writeText(file: PluginFile, text: string, path?: string): Promise<void>;
    writeBytes(file: PluginFile, bytes: Uint8Array, path?: string): Promise<void>;
    createFile(directory: PluginFile, path: string): Promise<PluginFile>;
  };
  http: { request(input: HttpRequest): Promise<HttpResponse>; cancel(requestId: string): Promise<void> };
  terminal: { paste(text: string): Promise<boolean> };
  storage: {
    get(key: string): Promise<JsonValue | undefined>;
    set(key: string, value: JsonValue): Promise<void>;
    keys(): Promise<string[]>;
    delete(key: string): Promise<void>;
    clear(): Promise<void>;
  };
}
