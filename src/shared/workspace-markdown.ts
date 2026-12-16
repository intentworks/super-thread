import { z } from "zod";

export const WORKSPACE_MARKDOWN_MAX_BYTES = 5 * 1024 * 1024;
export const workspaceMarkdownInputSchema = z.object({
  workspaceId: z.string().min(1).max(200),
  path: z.string().min(1).max(8192).refine((value) => !value.includes("\0"), "Invalid file path")
}).strict();
export const saveWorkspaceMarkdownSchema = workspaceMarkdownInputSchema.extend({
  content: z.string().max(WORKSPACE_MARKDOWN_MAX_BYTES),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/)
}).strict();
export const publishWorkspaceMarkdownSchema = z.object({
  mode: z.enum(["create", "update"]),
  target: z.string().trim().max(2048).optional(),
  spaceId: z.string().trim().min(1).max(64).optional(),
  parentNodeToken: z.string().trim().max(256).optional(),
  title: z.string().trim().min(1).max(200),
  content: z.string().max(WORKSPACE_MARKDOWN_MAX_BYTES)
}).strict().superRefine((value, ctx) => {
  if (value.mode === "update" && !value.target) ctx.addIssue({ code: "custom", path: ["target"], message: "A Feishu document target is required." });
  if (value.mode === "create" && !value.spaceId) ctx.addIssue({ code: "custom", path: ["spaceId"], message: "A Wiki space is required." });
  if (value.spaceId && value.spaceId !== "my_library" && !/^\d{5,30}$/.test(value.spaceId)) ctx.addIssue({ code: "custom", path: ["spaceId"], message: "Invalid Wiki space ID." });
  if (value.parentNodeToken && !/^[A-Za-z0-9_-]{4,256}$/.test(value.parentNodeToken)) ctx.addIssue({ code: "custom", path: ["parentNodeToken"], message: "Invalid Wiki node token." });
});

export const feishuWikiNodesInputSchema = z.object({
  spaceId: z.string().min(1).max(64),
  parentNodeToken: z.string().min(4).max(256).optional(),
  pageToken: z.string().max(2048).optional()
}).strict();

const feishuDocumentContextSchema = z.object({
  title: z.string().trim().min(1).max(200),
  url: z.string().url().max(2048),
  documentId: z.string().min(1).max(256),
  revisionId: z.union([z.string(), z.number()]).optional(),
  content: z.string().min(1).max(WORKSPACE_MARKDOWN_MAX_BYTES)
}).strict().superRefine((value, ctx) => {
  try {
    const url = new URL(value.url);
    if (url.protocol !== "https:" || !/(^|\.)(feishu\.cn|larksuite\.com)$/i.test(url.hostname)) throw new Error();
  } catch {
    ctx.addIssue({ code: "custom", path: ["url"], message: "A Feishu document URL is required." });
  }
});

export const sendFeishuDocumentToCodexSchema = z.object({
  workspaceId: z.string().min(1).max(200),
  terminalId: z.string().min(1).max(200),
  documents: z.array(feishuDocumentContextSchema).min(1).max(10),
  request: z.string().trim().min(1).max(4000)
}).strict().superRefine((value, ctx) => {
  const byteLength = new TextEncoder().encode(JSON.stringify(value.documents)).byteLength;
  if (byteLength > 8 * 1024 * 1024) ctx.addIssue({ code: "custom", path: ["documents"], message: "Selected Feishu documents exceed the 8 MiB context limit." });
});
export const fetchFeishuWikiDocumentSchema = z.object({
  nodeToken: z.string().regex(/^[A-Za-z0-9_-]{4,256}$/),
  title: z.string().trim().min(1).max(200)
}).strict();

export type WorkspaceMarkdownInput = z.infer<typeof workspaceMarkdownInputSchema>;
export type SaveWorkspaceMarkdownInput = z.infer<typeof saveWorkspaceMarkdownSchema>;
export type PublishWorkspaceMarkdownInput = z.infer<typeof publishWorkspaceMarkdownSchema>;
export type FeishuWikiNodesInput = z.infer<typeof feishuWikiNodesInputSchema>;
export type SendFeishuDocumentToCodexInput = z.infer<typeof sendFeishuDocumentToCodexSchema>;
export type FetchFeishuWikiDocumentInput = z.infer<typeof fetchFeishuWikiDocumentSchema>;
export interface WorkspaceMarkdownDocument { content: string; hash: string }
export interface FeishuPublishResult { url: string; title: string; mode: "create" | "update" }
export interface FeishuWikiSpace { spaceId: string; name: string }
export interface FeishuWikiNode { nodeToken: string; title: string; objToken: string; objType: string; hasChild: boolean }
export interface FeishuWikiNodesPage { nodes: FeishuWikiNode[]; hasMore: boolean; pageToken?: string }
export interface FeishuDocumentFetchResult { title: string; url: string; documentId: string; revisionId?: string | number; content: string }
