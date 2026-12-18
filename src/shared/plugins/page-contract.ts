import { z } from "zod";
import type { JsonValue } from "../../../plugins/sdk";
import type { BrowserLayoutInput, PluginTab } from "../domain";
import { environmentKey, pluginId, pluginOrigin } from "./manifest";

export const pluginPageChannels = {
  invoke: "plugin-page:invoke", environment: "plugin-page:environment",
  open: "plugins:open-page", close: "plugins:close-page", layout: "plugins:layout-page",
  closed: "plugins:page-closed", pasted: "plugins:terminal-pasted", activeTerminal: "plugins:active-terminal", prompt: "plugins:prompt", answer: "plugins:answer",
  configuration: "plugins:configuration", configure: "plugins:configure", clearStorage: "plugins:clear-storage", restoreData: "plugins:restore-data"
} as const;

export const jsonValue: z.ZodType<JsonValue> = z.lazy(() => z.union([
  z.null(), z.boolean(), z.number().finite(), z.string(), z.array(jsonValue), z.record(jsonValue)
]));
export const workspaceKey = z.string().min(1).max(200);
export const pageOpenSchema = z.object({
  pluginId, workspaceId: workspaceKey, revision: z.string().uuid(), tabId: workspaceKey.optional()
}).strict();
export const configurationSchema = z.object({
  values: z.array(z.object({ key: environmentKey, value: z.string().max(8192).nullable(), secret: z.boolean() }).strict()).max(64),
  origins: z.array(pluginOrigin).max(32)
}).strict();
export interface PluginConfiguration {
  values: Array<{ key: string; value?: string; secret: boolean }>;
  origins: string[];
  storageBytes: number;
  retained?: boolean;
}

export type PluginPrompt = {
  id: string; plugin: string; workspaceId: string; pageId: string;
} & ({
  kind: "file" | "files" | "directory" | "save"; writable: boolean;
} | {
  kind: "terminal"; terminalId: string; terminal: string; text: string;
} | {
  kind: "overwrite"; file: string;
});
export type PromptAnswer = null | boolean | { paths: string[] } | { bracketedPaste: boolean };

export interface PluginPageBridge {
  openPage(input: z.input<typeof pageOpenSchema>): Promise<{ pageId: string; tab?: PluginTab }>;
  closePage(id: string, tab: boolean): Promise<void>;
  pageLayout(input: BrowserLayoutInput & { focus?: boolean }): Promise<void>;
  noteTerminal(workspaceId: string, id: string | null): Promise<void>;
  onTerminalPasted(listener: (workspaceId: string, terminalId: string, pageId: string) => void): () => void;
  onPageClosed(listener: (id: string) => void): () => void;
  onPrompt(listener: (prompt: PluginPrompt | { id: string; kind: "cancel" }) => void): () => void;
  answer(id: string, answer: PromptAnswer): Promise<void>;
  configuration(id: string): Promise<PluginConfiguration>;
  configure(id: string, input: z.input<typeof configurationSchema>): Promise<void>;
  clearStorage(id: string): Promise<void>;
  restoreData(id: string, restore: boolean): Promise<void>;
}
