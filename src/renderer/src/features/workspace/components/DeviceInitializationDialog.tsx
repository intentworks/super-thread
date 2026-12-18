import { AlertCircle, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import type { DeviceInitializationStep } from "@/shared/domain";
import { desktopError } from "../desktop-error";
import { Modal } from "./Modal";

const stepLabels: Record<DeviceInitializationStep, string> = {
  connection: "Connecting to the device",
  terminal: "Preparing the terminal environment",
  skill: "Checking the built-in Codex skill",
  mcp: "Connecting SuperThread MCP"
};

export function useWorkspaceDeviceInitialization(workspaceId: string | undefined) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ workspaceId: string; attempt: number; error?: string }>();
  useEffect(() => {
    setResult(undefined);
    if (!workspaceId) return;
    let current = true;
    void window.desktop.initializeWorkspaceDevice(workspaceId).then(
      () => { if (current) setResult({ workspaceId, attempt }); },
      error => { if (current) setResult({ workspaceId, attempt, error: desktopError(error) }); }
    );
    return () => { current = false; };
  }, [workspaceId, attempt]);
  const checked = result && result.workspaceId === workspaceId && result.attempt === attempt ? result : undefined;
  return {
    blocked: Boolean(workspaceId && (!checked || checked.error)),
    error: checked?.error,
    retry: () => setAttempt(count => count + 1)
  };
}

export function DeviceInitializationDialog({ workspace, device, step, error, retry, back }: {
  workspace: string;
  device?: string;
  step?: DeviceInitializationStep;
  error?: string;
  retry(): void;
  back(): void;
}) {
  const task = step ? stepLabels[step] : "Checking device readiness";
  return <Modal open busy={!error} title={error ? "Device initialization failed" : "Initializing device…"}
    description={device ? `${workspace} · ${device}` : workspace} onClose={back}
    footer={error ? <>
      <button type="button" className="button" onClick={back}>Back to Workspaces</button>
      <button type="button" className="button primary" onClick={retry}>Retry</button>
    </> : false}>
    <div className="device-initialization-step" role={error ? "alert" : "status"}>
      {error ? <AlertCircle size={17} aria-hidden="true" /> : <LoaderCircle className="spinning" size={17} aria-hidden="true" />}
      <div><strong>{task}</strong>{error && <p className="creation-error selectable">{error}</p>}</div>
    </div>
  </Modal>;
}
