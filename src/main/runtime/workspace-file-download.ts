import { mkdtemp, open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { WorkspaceFileInput } from "../../shared/domain";
import type { DownloadWorkspaceFileInput } from "../../shared/contract";
import type { WorkspaceFileRuntime } from "./workspace-file-runtime";

interface DownloadBackend {
  workspaceDownloadScope(workspaceId: string): string;
  workspaceFiles(workspaceId: string): Pick<WorkspaceFileRuntime, "inspect" | "stream">;
  on(event: "changed", listener: () => void): void;
  off(event: "changed", listener: () => void): void;
}

/** Only the app's save dialog supplies destinations. */
export class WorkspaceFileDownloader {
  constructor(private readonly service: DownloadBackend,
    private readonly previewFile: (id: string) => WorkspaceFileInput | undefined) {}

  async download(
    source: DownloadWorkspaceFileInput["source"],
    chooseDestination: (name: string) => Promise<string | null>,
    signal: AbortSignal,
    progress: (bytesWritten: number) => void
  ): Promise<boolean> {
    if (signal.aborted) return false;
    const previewId = "previewId" in source ? source.previewId : undefined;
    const preview = previewId ? this.previewFile(previewId) : undefined;
    const selection = "workspaceId" in source ? source : preview;
    if (!selection) throw new Error("File preview no longer exists");
    const { workspaceId, path } = selection;
    const scope = this.service.workspaceDownloadScope(workspaceId);
    const controller = new AbortController();
    const transferSignal = controller.signal;
    const abort = (): void => controller.abort();
    const reconcile = (): void => {
      try {
        if (this.service.workspaceDownloadScope(workspaceId) !== scope) abort();
        if (previewId) {
          const current = this.previewFile(previewId);
          if (!current || current.workspaceId !== workspaceId || current.path !== path) abort();
        }
      } catch { abort(); }
    };
    this.service.on("changed", reconcile);
    signal.addEventListener("abort", abort, { once: true });
    let temporary: string | undefined;
    let cancelDialog: (() => void) | undefined;
    try {
      const files = this.service.workspaceFiles(workspaceId);
      const file = await files.inspect(path, transferSignal, "all");
      if (transferSignal.aborted) return false;
      if (file.kind !== "file") throw new Error("Only regular files can be downloaded");
      // A native sheet can outlive its owner. Its late result must never start a transfer.
      const cancelled = new Promise<null>(resolve => {
        cancelDialog = () => resolve(null);
        transferSignal.addEventListener("abort", cancelDialog, { once: true });
      });
      const destination = await Promise.race([chooseDestination(basename(path)), cancelled]);
      reconcile();
      if (!destination || transferSignal.aborted) return false;
      progress(0);
      // Stage on the destination filesystem so an incomplete copy cannot replace an existing file.
      temporary = await mkdtemp(join(dirname(destination), ".superthread-download-"));
      const staged = join(temporary, "file");
      const output = await open(staged, "wx", 0o600);
      let written = 0, reported = 0, lastReport = Date.now();
      try {
        await files.stream(file.path, async chunk => {
          transferSignal.throwIfAborted();
          await output.writeFile(chunk);
          written += chunk.length;
          const now = Date.now();
          if (now - lastReport >= 100) {
            lastReport = now;
            reported = written;
            progress(written);
          }
        }, transferSignal);
      } finally { await output.close(); }
      reconcile();
      if (transferSignal.aborted) return false;
      if (written !== reported) progress(written);
      if (transferSignal.aborted) return false;
      await rename(staged, destination);
      return true;
    } catch (error) {
      if (transferSignal.aborted) return false;
      throw error;
    } finally {
      this.service.off("changed", reconcile);
      signal.removeEventListener("abort", abort);
      if (cancelDialog) transferSignal.removeEventListener("abort", cancelDialog);
      if (temporary) {
        await rm(temporary, { recursive: true, force: true }).catch(error => console.warn("Could not clean up file download", error));
      }
    }
  }
}
