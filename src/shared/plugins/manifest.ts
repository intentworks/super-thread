import { z } from "zod";
import type { ActionResult, PluginResult } from "../../../plugins/sdk";

export const pluginId = z.string().max(100).regex(/^[a-z0-9]+(?:[.-][a-z0-9]+)*$/, "Use lowercase letters, digits, dots and hyphens for IDs");
const label = z.string().trim().min(1).max(100).regex(/^[^\x00-\x1F\x7F]+$/);
const permissions = z.array(z.enum(["workspace.read", "input.markdown", "input.paste"])).min(1).max(3)
  .refine(values => new Set(values).size === values.length, "Duplicate permission");
export type PluginPermission = z.infer<typeof permissions>[number];
const actionSchema = z.object({ id: pluginId, title: label, uses: permissions.optional() }).strict();
const agentInstallSchema = z.object({
  command: z.string().trim().min(1).max(4096),
  check: z.string().trim().min(1).max(4096),
  source: z.string().url().max(2048).optional()
}).strict();
const agentSchema = z.object({
  id: pluginId,
  name: label,
  command: z.string().trim().min(1).max(256),
  args: z.array(z.string().max(256)).max(32).default([]),
  check: z.string().trim().min(1).max(4096),
  install: agentInstallSchema.optional()
}).strict();
export function actionPermissions(action: { uses?: PluginPermission[] }): readonly PluginPermission[] {
  return action.uses ?? ["workspace.read"];
}

export const manifestSchema = z.object({
  id: pluginId,
  name: label,
  version: z.string().max(50).regex(/^\d+\.\d+\.\d+$/, "Expected a version like 1.0.0"),
  apiVersion: z.literal(1),
  description: z.string().trim().max(500).default(""),
  main: z.literal("index.js"),
  permissions,
  contributes: z.object({
    workspaceActions: z.array(actionSchema).min(1).max(32)
      .refine(actions => new Set(actions.map(action => action.id)).size === actions.length, "Duplicate action ID"),
    agents: z.array(agentSchema).max(16).default([])
      .refine(agents => new Set(agents.map(agent => agent.id)).size === agents.length, "Duplicate agent ID")
  }).strict()
}).strict().refine(manifest =>
  manifest.contributes.workspaceActions.every(action => actionPermissions(action).every(permission => manifest.permissions.includes(permission))),
{ path: ["contributes", "workspaceActions"], message: "Every action permission must be declared in permissions" });

export const pluginOrigin = z.string().max(2048).transform((value, ctx) => {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) throw new Error();
    return url.origin;
  } catch {
    ctx.addIssue({ code: "custom", message: "Enter an HTTP(S) origin without a path or credentials" });
    return z.NEVER;
  }
});
export const environmentKey = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/);
const envField = z.object({
  key: environmentKey, label, description: z.string().max(500).optional(),
  required: z.boolean().optional(), secret: z.boolean().optional(), default: z.string().max(8192).optional()
}).strict().refine(field => !field.secret || field.default === undefined, "Secret defaults are not supported");
export const v2Permissions = z.enum(["workspace.read", "files.read", "files.write", "network", "terminal.input", "storage"]);
export const resourcePath = z.string().min(1).max(512).regex(/^[a-zA-Z0-9_.@+/-]+$/)
  .refine(path => path.split("/").every(part => part && part !== "." && part !== ".."));
export const pageManifestSchema = z.object({
  id: pluginId, name: label, version: z.string().max(50).regex(/^\d+\.\d+\.\d+$/),
  apiVersion: z.literal(2), description: z.string().trim().max(500).default(""),
  main: resourcePath.refine(path => path.endsWith(".html")),
  display: z.enum(["modal", "tab"]),
  permissions: z.array(v2Permissions).max(6).refine(items => new Set(items).size === items.length),
  env: z.array(envField).max(64).default([]).refine(items => new Set(items.map(field => field.key)).size === items.length),
  network: z.object({
    origins: z.array(pluginOrigin.refine(origin => origin.startsWith("https://"))).max(32)
      .refine(items => new Set(items).size === items.length)
  }).strict().optional()
}).strict().extend({
  contributes: z.object({ agents: z.array(agentSchema).max(16).default([])
    .refine(agents => new Set(agents.map(agent => agent.id)).size === agents.length, "Duplicate agent ID") }).strict().default({ agents: [] })
}).refine(item => !item.network || item.permissions.includes("network"), "Declare the network permission to specify origins");

export const installedManifestSchema = z.union([manifestSchema, pageManifestSchema]);
export type PageManifest = z.infer<typeof pageManifestSchema>;
export type PluginManifest = z.infer<typeof installedManifestSchema>;
export type AgentDefinition = z.infer<typeof agentSchema>;
export const MAX_PLUGIN_INPUT_BYTES = 1024 * 1024;
export const MAX_PLUGIN_LIST_BYTES = 2 * 1024 * 1024;
export const MAX_PLUGIN_SELECTION_BYTES = 1024 * 1024;
export const MAX_PLUGIN_SELECTION = 100;
export const MAX_PLUGIN_TEXT_BYTES = 64 * 1024;
export const textBytes = (value: string) => new TextEncoder().encode(value).length;
const boundedText = (limit: number) => z.string().max(limit).refine(value => textBytes(value) <= limit, "Text exceeds the byte limit");
export const pluginRequestIdSchema = z.string().uuid();
export const runActionSchema = z.object({
  pluginId, actionId: pluginId, workspaceId: z.string().min(1).max(200),
  requestId: pluginRequestIdSchema.optional(),
  revision: pluginRequestIdSchema.optional(),
  input: z.discriminatedUnion("type", [
    z.object({ type: z.literal("paste"), text: boundedText(MAX_PLUGIN_INPUT_BYTES) }).strict(),
    z.object({ type: z.literal("markdown"), path: z.string().min(1).max(8192)
      .refine(path => !path.startsWith("/") && !path.includes("\0") &&
        path.split("/").every(segment => segment && segment !== "." && segment !== "..") &&
        /\.(md|markdown)$/i.test(path), "Select a workspace Markdown file") }).strict()
  ]).optional()
}).strict();
export const pluginResultSchema: z.ZodType<PluginResult> = z.object({
  type: z.literal("text"), title: label, content: boundedText(MAX_PLUGIN_TEXT_BYTES)
}).strict();

const listResultSchema = z.object({
  type: z.literal("list"), title: label, format: z.enum(["lines", "json-array"]),
  maxSelection: z.number().int().min(1).max(MAX_PLUGIN_SELECTION).optional(),
  items: z.array(z.object({
    id: z.string().min(1).max(256).regex(/^[^\x00-\x1F\x7F]+$/),
    label, description: boundedText(1024).optional(),
    content: boundedText(MAX_PLUGIN_TEXT_BYTES)
  }).strict()).max(500)
}).strict().superRefine((result, ctx) => {
  function reject(message: string) { ctx.addIssue({ code: "custom", message }); }
  if (new Set(result.items.map(item => item.id)).size !== result.items.length) reject("Duplicate list item ID");
  if (textBytes(JSON.stringify(result)) > MAX_PLUGIN_LIST_BYTES) {
    reject("List exceeds 2 MiB");
    return;
  }
  if (result.format === "json-array") {
    for (const item of result.items) {
      try { JSON.parse(item.content); }
      catch { reject("Each list item must contain valid JSON"); break; }
    }
  }
});

export const actionResultSchema: z.ZodType<ActionResult> = z.union([pluginResultSchema, listResultSchema]);
