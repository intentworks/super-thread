import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { Workspace, WorkspaceFileEntry } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { desktopError } from "../desktop-error";
import { FileDownloadProgress, useWorkspaceFileDownload } from "./FileDownload";
import { Modal } from "./Modal";
import { WorkspaceFilePicker } from "./WorkspaceFilePicker";

export function WorkspaceFilesDialog({ workspace, preview, initialFilter = "all", initialDirectory, title = "Files", onClose, restoreFocus }: {
  workspace: Workspace;
  preview?: { open(path: string): Promise<{ id: string }>; disabled?: boolean };
  initialFilter?: "all" | "preview";
  initialDirectory?: string;
  title?: string;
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
    if (!file?.fileType || !preview || preview.disabled || opening) return;
    setOpening(true);
    setError("");
    try {
      const tab = await preview.open(file.path);
      await query.invalidateQueries({ queryKey: ["snapshot"] });
      if (!alive.current) return;
      useWorkbenchStore.getState().setActiveSession(workspace.id, tab.id);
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
  const previewPrimary = initialFilter === "preview" && Boolean(file?.fileType) && preview && !preview.disabled;
  return <Modal open title={title} description={`Choose a file in ${workspace.name}.`} busy={opening || Boolean(transfer.progress)}
    onClose={onClose} onCloseAutoFocus={restoreFocus} onSubmit={event => event.preventDefault()}
    footer={transfer.progress
      ? <button type="button" className="button" disabled={transfer.progress.cancelling} onClick={() => void transfer.cancel()}>Cancel download</button>
      : <>
          <button type="button" className="button" disabled={opening} onClick={onClose}>Cancel</button>
          {preview && file?.fileType && <button type="button" className={previewPrimary ? "button primary" : "button"} disabled={preview.disabled || opening}
            title={preview.disabled ? "Continue this work thread before opening new tabs" : undefined} onClick={() => void openPreview()}>
            {opening ? "Opening…" : "Preview"}
          </button>}
          <button type="button" className={previewPrimary ? "button" : "button primary"} disabled={!file || opening} onClick={() => void download()}>Download…</button>
        </>}>
    <WorkspaceFilePicker workspace={workspace} initialDirectory={initialDirectory} initialFilter={initialFilter} showFilter={Boolean(preview)}
      selectedFile={file} disabled={opening || Boolean(transfer.progress)}
      onBrowse={() => { setFile(undefined); setError(""); }} onFile={entry => { setFile(entry); setError(""); }} />
    {error && <p className="field-error selectable" role="alert">{error}</p>}
    {transfer.progress && <FileDownloadProgress progress={transfer.progress} />}
  </Modal>;
}
