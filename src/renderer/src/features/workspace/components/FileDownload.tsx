import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { DownloadWorkspaceFileInput } from "@/shared/contract";
import { desktopError } from "../desktop-error";

interface DownloadProgress {
  bytesWritten?: number;
  cancelling?: boolean;
}

export function useWorkspaceFileDownload() {
  const [progress, setProgress] = useState<DownloadProgress>();
  const running = useRef<{ requestId: string; unsubscribe(): void } | null>(null);
  useEffect(() => () => {
    const operation = running.current;
    if (!operation) return;
    running.current = null;
    operation.unsubscribe();
    void window.desktop.cancelWorkspaceFileDownload(operation.requestId).catch(() => {});
  }, []);

  const download = async (source: DownloadWorkspaceFileInput["source"]): Promise<boolean> => {
    if (running.current) return false;
    const requestId = crypto.randomUUID();
    const unsubscribe = window.desktop.onWorkspaceFileDownloadProgress(update => {
      if (update.requestId === requestId && running.current?.requestId === requestId) {
        setProgress(previous => ({ ...previous, bytesWritten: update.bytesWritten }));
      }
    });
    running.current = { requestId, unsubscribe };
    setProgress({});
    try {
      const saved = await window.desktop.downloadWorkspaceFile({ requestId, source });
      if (running.current?.requestId !== requestId) return false;
      if (saved) toast.success("File saved to this Mac");
      return saved;
    } catch (cause) {
      if (running.current?.requestId === requestId) toast.error(`Download failed: ${desktopError(cause)}`);
      return false;
    } finally {
      if (running.current?.requestId === requestId) {
        running.current = null;
        unsubscribe();
        setProgress(undefined);
      }
    }
  };

  const cancel = async (): Promise<void> => {
    const requestId = running.current?.requestId;
    if (!requestId) return;
    setProgress(previous => ({ ...previous, cancelling: true }));
    try {
      await window.desktop.cancelWorkspaceFileDownload(requestId);
    } catch (cause) {
      if (running.current?.requestId !== requestId) return;
      setProgress(previous => ({ ...previous, cancelling: false }));
      toast.error(desktopError(cause));
    }
  };
  return { progress, download, cancel };
}

export function FileDownloadProgress({ progress }: { progress: DownloadProgress }): React.ReactNode {
  const label = progress.cancelling ? "Cancelling…" : progress.bytesWritten === undefined
    ? "Choose where to save the file." : `${progress.bytesWritten.toLocaleString()} bytes copied`;
  return <p className="file-picker-status"><LoaderCircle aria-hidden="true" size={16} className="spinning" /><span role="status">{label}</span></p>;
}
