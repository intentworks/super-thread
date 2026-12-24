import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { FilePreviewTab } from "@/shared/plugins/file-preview";
import type { Workspace, WorkspaceFileEntry } from "@/shared/domain";
import { useWorkbenchStore } from "@/renderer/src/state/workbench-store";
import { desktopError } from "@/renderer/src/features/workspace/desktop-error";
import { FileDownloadProgress, useWorkspaceFileDownload } from "@/renderer/src/features/workspace/components/FileDownload";
import { Modal } from "@/renderer/src/features/workspace/components/Modal";
import { WorkspaceFilePicker } from "@/renderer/src/features/workspace/components/WorkspaceFilePicker";

export function FilesDialog({ workspace, canOpenPreview = true, tab, onClose, restoreFocus }: {
  workspace: Workspace;
  canOpenPreview?: boolean;
  tab?: FilePreviewTab;
  onClose(): void;
  restoreFocus?(event: Event): void;
}): React.ReactNode {
  const query = useQueryClient();
  const [file, setFile] = useState<WorkspaceFileEntry>();
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const transfer = useWorkspaceFileDownload();
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const openPreview = async (): Promise<void> => {
    if (!file?.fileType || !canOpenPreview || opening) return;
    setOpening(true);
    setError("");
    try {
      const opened = tab
        ? await window.desktop.plugins.filePreview.navigate({ id: tab.id, path: file.path })
        : await window.desktop.plugins.filePreview.open({ workspaceId: workspace.id, path: file.path });
      await query.invalidateQueries({ queryKey: ["snapshot"] });
      if (!alive.current) return;
      useWorkbenchStore.getState().setActiveSession(workspace.id, opened.id);
      onClose();
    } catch (cause) {
      if (alive.current) setError(desktopError(cause));
    } finally {
      if (alive.current) setOpening(false);
    }
  };
  const download = async (): Promise<void> => {
    if (!file) return;
    setError("");
    if (await transfer.download({ workspaceId: workspace.id, path: file.path })) onClose();
  };
  const previewPrimary = Boolean(tab && file?.fileType && canOpenPreview);
  return <Modal open title="Files" description={`Choose a file in ${workspace.name}.`} busy={opening || Boolean(transfer.progress)}
    onClose={onClose} onCloseAutoFocus={restoreFocus} onSubmit={event => event.preventDefault()}
    footer={transfer.progress
      ? <button type="button" className="button" disabled={transfer.progress.cancelling} onClick={() => void transfer.cancel()}>Cancel download</button>
      : <>
          <button type="button" className="button" disabled={opening} onClick={onClose}>Cancel</button>
          {file?.fileType && <button type="button" className={previewPrimary ? "button primary" : "button"} disabled={!canOpenPreview || opening}
            title={!canOpenPreview ? "Continue this work thread before opening new tabs" : undefined} onClick={() => void openPreview()}>
            {opening ? "Opening…" : "Preview"}
          </button>}
          <button type="button" className={previewPrimary ? "button" : "button primary"} disabled={!file || opening} onClick={() => void download()}>Download…</button>
        </>}>
    <WorkspaceFilePicker workspace={workspace} initialDirectory={tab?.path.split("/").slice(0, -1).join("/")} initialFilter={tab ? "preview" : "all"} showFilter
      selectedFile={file} disabled={opening || Boolean(transfer.progress)}
      onBrowse={() => { setFile(undefined); setError(""); }} onFile={entry => { setFile(entry); setError(""); }} />
    {error && <p className="field-error selectable" role="alert">{error}</p>}
    {transfer.progress && <FileDownloadProgress progress={transfer.progress} />}
  </Modal>;
}
