import { FolderOpen } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import type { AppSnapshot } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Modal } from "./Modal";

export function WorkThreadOpenButton({ threadId, snapshot, beforeOpen }: { threadId: string; snapshot: AppSnapshot; beforeOpen(): Promise<void> }): React.ReactNode {
  const workspaces = snapshot.workspaces.filter((workspace) => workspace.workThreadId === threadId);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const opening = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const open = async (workspaceId: string): Promise<void> => {
    if (opening.current) return;
    opening.current = true;
    setBusy(true); setError("");
    try {
      await beforeOpen();
      const latest = await window.desktop.snapshot();
      const workspace = latest.workspaces.find((item) => item.id === workspaceId && item.workThreadId === threadId);
      if (!workspace || latest.workThreads.find((thread) => thread.id === threadId)?.status === "finished") throw new Error("This workspace is no longer available.");
      setChoosing(false);
      useWorkbenchStore.getState().openWorkspace(workspace);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (choosing) setError(message);
      else toast.error(message);
    } finally { opening.current = false; setBusy(false); }
  };
  return <>
    <button ref={trigger} type="button" className="button thread-document-open" aria-label="Open workspace" data-tooltip={workspaces.length ? "Open workspace" : "No workspaces to open"} disabled={busy || !workspaces.length} onClick={() => {
      if (workspaces.length === 1) void open(workspaces[0]!.id);
      else { setError(""); setChoosing(true); }
    }}><FolderOpen size={14} aria-hidden="true" /><span>Open</span></button>
    {choosing && <div onKeyDown={(event) => event.stopPropagation()}>
      <Modal open title="Open workspace" description="Choose the workspace to open." busy={busy} onClose={() => setChoosing(false)}
        onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }}
        footer={<button type="button" className="button" disabled={busy} onClick={() => setChoosing(false)}>Cancel</button>}>
        <div className="thread-workspace-picker">
          {workspaces.map((workspace, index) => <button key={workspace.id} type="button" className="button" disabled={busy} autoFocus={index === 0} onClick={() => void open(workspace.id)}>
            <FolderOpen size={16} aria-hidden="true" /><span><strong>{workspace.name}</strong><small>{snapshot.projects.find((project) => project.id === workspace.projectId)?.name ?? "Unknown project"} · {snapshot.devices.find((device) => device.id === workspace.deviceId)?.name ?? "Unknown device"}</small></span>
          </button>)}
          {!workspaces.length && <p className="creation-note">No workspaces to open.</p>}
        </div>
        {error && <p className="creation-error" role="alert">{error}</p>}
      </Modal>
    </div>}
  </>;
}
