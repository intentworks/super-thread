import { AlertCircle, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import type { DeviceInitializationStep, GitTrackingSetupAction } from "@/shared/domain";
import { desktopError } from "../desktop-error";
import { Modal } from "./Modal";

const stepLabels: Record<DeviceInitializationStep, string> = {
  "windows-terminal": "Preparing the Windows terminal",
  connection: "Connecting to the device",
  terminal: "Preparing the terminal environment",
  "git-hook": "Installing or updating the Git commit tracking hook",
  skill: "Checking the built-in Codex skill",
  mcp: "Connecting SuperThread MCP"
};

export function useWorkspaceDeviceInitialization(workspaceId: string | undefined, deviceId?: string) {
  const target = workspaceId ? `workspace:${workspaceId}` : deviceId ? `device:${deviceId}` : undefined;
  const [request, setRequest] = useState<{ target?: string; attempt: number; action: GitTrackingSetupAction }>({ attempt: 0, action: "check" });
  const { attempt, action } = request.target === target ? request : { attempt: 0, action: deviceId ? "retry" as const : "check" as const };
  const [result, setResult] = useState<{ workspaceId: string; attempt: number; error?: string }>();
  useEffect(() => {
    setResult(undefined);
    if (!target) return;
    let current = true;
    const initialize = workspaceId ? window.desktop.initializeWorkspaceDevice(workspaceId, action) :
      window.desktop.initializeDevice(deviceId!, action);
    void initialize.then(
      () => { if (current) setResult({ workspaceId: target, attempt }); },
      error => { if (current) setResult({ workspaceId: target, attempt, error: desktopError(error) }); }
    );
    return () => { current = false; };
  }, [workspaceId, deviceId, target, attempt, action]);
  const checked = result && result.workspaceId === target && result.attempt === attempt ? result : undefined;
  return {
    blocked: Boolean(target && (!checked || checked.error)),
    error: checked?.error,
    retry: () => setRequest({ target, attempt: attempt + 1, action: "retry" }),
    skip: () => setRequest({ target, attempt: attempt + 1, action: "skip" })
  };
}

function InitializationStatus({ task, error, busy }: { task: string; error?: string; busy?: boolean }) {
  return <div className="device-initialization-step" role={error ? "alert" : "status"}>
    {error ? <AlertCircle size={17} aria-hidden="true" /> : busy && <LoaderCircle className="spinning" size={17} aria-hidden="true" />}
    <div><strong>{task}</strong>{error && <p className="creation-error selectable">{error}</p>}</div>
  </div>;
}

export function DeviceInitializationDialog({ workspace, device, step, error, retry, skip, back }: {
  workspace: string;
  device?: string;
  step?: DeviceInitializationStep;
  error?: string;
  retry(): void;
  skip?(): void;
  back(): void;
}) {
  const task = step ? stepLabels[step] : "Checking device readiness";
  const gitFailure = Boolean(error && step === "git-hook");
  return <Modal open title={gitFailure ? "Git commit tracking unavailable" : error ? "Device initialization failed" : "Initializing device…"}
    description={device ? `${workspace} · ${device}` : workspace} onClose={back}
    footer={error ? <>
      <button type="button" className="button" onClick={back}>Back to Workspaces</button>
      {gitFailure && skip && <button type="button" className="button" onClick={skip}>Continue without tracking</button>}
      <button type="button" className="button primary" onClick={retry}>Retry</button>
    </> : false}>
    <InitializationStatus task={task} error={error} busy />
    {gitFailure && <p>Main workspace commits will be missing while tracking is unavailable on this device.</p>}
  </Modal>;
}

export function WindowsStartup({ children }: { children: React.ReactNode }) {
  const [phase, setPhase] = useState<"start" | "ready" | "error">("start");
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (phase !== "start") return;
    let active = true;
    void window.desktop.initializeWindowsTerminal().then(() => {
      if (active) setPhase("ready");
    }, reason => {
      if (active) { setError(desktopError(reason)); setPhase("error"); }
    });
    return () => { active = false; };
  }, [phase]);
  if (phase === "ready") return <>{children}</>;
  return <Modal open busy={phase === "start"} title={phase === "error" ? "Windows PowerShell could not start" : "Starting Windows PowerShell…"} onClose={() => {}}
    footer={phase === "error" && <button type="button" className="button primary" onClick={() => { setError(undefined); setPhase("start"); }}>Retry</button>}>
    <InitializationStatus task={phase === "start" ? "Preparing the Windows terminal" : "Windows PowerShell could not start"} error={error} busy={phase === "start"} />
  </Modal>;
}
