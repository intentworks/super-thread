import type { BrowserWindow, IpcMainInvokeEvent } from "electron";
import type { RecordStore } from "@/main/application/records";
import type { WorkspaceService } from "@/main/application/workspace-service";
import { browserLayoutSchema, nativePaneIdSchema, workspaceFileInputSchema } from "@/shared/contract";
import { filePreviewChannels as channels, navigateFilePreviewSchema } from "@/shared/plugins/file-preview";
import { FilePreviewRuntime, FILE_PREVIEW_SCHEME } from "./file-preview-runtime";
import { FilePreviewTabs } from "./file-preview-tabs";

type Handle = (channel: string, listener: (event: IpcMainInvokeEvent, input: unknown) => unknown) => void;

export const filePreviewProtocol = {
  scheme: FILE_PREVIEW_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
};

export function createFilePreviewPlugin(store: RecordStore, service: WorkspaceService) {
  const installation = new FilePreviewTabs(store, service);
  const runtime = new FilePreviewRuntime(service, installation);
  return {
    installation,
    attach: (window: BrowserWindow) => runtime.attach(window),
    fileForDownload: (id: string) => installation.get(id),
    registerHandlers(handle: Handle) {
      handle(channels.open, (_event, input) => installation.open(workspaceFileInputSchema.parse(input)));
      handle(channels.navigate, (_event, input) => runtime.navigate(navigateFilePreviewSchema.parse(input)));
      handle(channels.refresh, (_event, id) => runtime.refresh(nativePaneIdSchema.parse(id)));
      handle(channels.states, () => runtime.states());
      handle(channels.capture, (_event, id) => runtime.capture(nativePaneIdSchema.parse(id)));
      handle(channels.layout, (_event, input) => runtime.setLayout(browserLayoutSchema.parse(input)));
    }
  };
}
