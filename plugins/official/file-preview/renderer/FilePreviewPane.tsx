import { Download, FileText, FolderOpen, LoaderCircle, RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FilePreviewState, FilePreviewTab } from "@/shared/plugins/file-preview";
import { useNativePaneLayout } from "@/renderer/src/features/workspace/use-native-pane-layout";
import { FileDownloadProgress, useWorkspaceFileDownload } from "@/renderer/src/features/workspace/components/FileDownload";
import { Modal } from "@/renderer/src/features/workspace/components/Modal";

export function FilePreviewPane({ tab, onChooseFile, shortcutsEnabled }: { tab: FilePreviewTab; onChooseFile(): void; shortcutsEnabled: boolean }): React.ReactNode {
  const [state, setState] = useState<FilePreviewState>({ id: tab.id, loading: true });
  const [error, setError] = useState("");
  const transfer = useWorkspaceFileDownload();
  const downloadButton = useRef<HTMLButtonElement>(null);
  const host = useNativePaneLayout(tab.id, !state.error && !error, window.desktop.plugins.filePreview, setError);
  useEffect(() => {
    let disposed = false, received = false;
    setState({ id: tab.id, loading: true });
    setError("");
    const unsubscribe = window.desktop.plugins.filePreview.onStateChanged((next) => {
      if (next.id === tab.id) { received = true; setState(next); }
    });
    void window.desktop.plugins.filePreview.states().then((states) => {
      const current = states.find((item) => item.id === tab.id);
      if (!disposed && !received && current) setState(current);
    }).catch((cause) => { if (!disposed) setError(String(cause)); });
    return () => { disposed = true; unsubscribe(); };
  }, [tab.id, tab.path]);
  const refresh = useCallback(async (): Promise<void> => {
    setError("");
    try { await window.desktop.plugins.filePreview.refresh(tab.id); }
    catch (cause) { setError(String(cause)); }
  }, [tab.id]);
  useEffect(() => {
    if (!shortcutsEnabled) return;
    return window.desktop.onMenuAction((action) => { if (action === "reload-tab" && !document.querySelector(".dialog-overlay")) void refresh(); });
  }, [shortcutsEnabled, refresh]);
  return <div className="browser-pane file-preview-pane no-drag">
    <div className="browser-toolbar file-preview-toolbar no-drag">
      <button type="button" className="icon-button" aria-label="Refresh file preview" onClick={() => void refresh()}>{state.loading ? <LoaderCircle size={15} className="spinning" /> : <RotateCw size={15} />}</button>
      <input aria-label="Preview file path" title={tab.path} value={tab.path} readOnly onFocus={(event) => event.target.select()} spellCheck={false} />
      <button ref={downloadButton} type="button" className="icon-button" aria-label="Download file" title="Download file to this Mac"
        disabled={Boolean(transfer.progress)} aria-busy={Boolean(transfer.progress)}
        onClick={() => void transfer.download({ previewId: tab.id })}><Download size={15} /></button>
      <button type="button" className="icon-button" aria-label="Choose preview file" title="Choose a file" onClick={onChooseFile}><FolderOpen size={15} /></button>
    </div>
    <div className="browser-content" ref={host}>
      {(error || state.error) && <div className="browser-message" role="alert"><FileText size={28} /><h3>File unavailable</h3><p className="selectable">{error || state.error}</p><button className="button" onClick={() => void refresh()}>Retry</button></div>}
    </div>
    {transfer.progress && <Modal open busy title="Download file" description={tab.path.split("/").at(-1)}
      onClose={() => {}} onCloseAutoFocus={event => { event.preventDefault(); downloadButton.current?.focus(); }}
      onSubmit={event => event.preventDefault()}
      footer={<button type="button" className="button" disabled={transfer.progress.cancelling} onClick={() => void transfer.cancel()}>Cancel download</button>}>
      <FileDownloadProgress progress={transfer.progress} />
    </Modal>}
  </div>;
}
