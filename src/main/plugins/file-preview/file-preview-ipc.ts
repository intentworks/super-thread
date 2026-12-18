import type { IpcMainInvokeEvent } from "electron";
import { browserLayoutSchema, nativePaneIdSchema, workspaceFileInputSchema } from "../../../shared/contract";
import { filePreviewChannels as channels, navigateFilePreviewSchema } from "../../../shared/plugins/file-preview";
import type { FilePreviewRuntime } from "./file-preview-runtime";
import type { FilePreviewTabs } from "./file-preview-tabs";

type Handle = (channel: string, listener: (event: IpcMainInvokeEvent, input: unknown) => unknown) => void;

export function registerFilePreviewHandlers(handle: Handle, tabs: FilePreviewTabs, previews: FilePreviewRuntime) {
  handle(channels.open, (_event, input) => tabs.open(workspaceFileInputSchema.parse(input)));
  handle(channels.navigate, (_event, input) => previews.navigate(navigateFilePreviewSchema.parse(input)));
  handle(channels.refresh, (_event, id) => previews.refresh(nativePaneIdSchema.parse(id)));
  handle(channels.states, () => previews.states());
  handle(channels.capture, (_event, id) => previews.capture(nativePaneIdSchema.parse(id)));
  handle(channels.layout, (_event, input) => previews.setLayout(browserLayoutSchema.parse(input)));
}
