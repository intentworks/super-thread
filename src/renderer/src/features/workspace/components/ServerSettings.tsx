import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Device } from "@/shared/domain";
import type { ModeStatus, ServerCommand, DeploymentCommand } from "@/shared/server-mode";
import { flushDocuments } from "../document-autosave";
import { Field } from "./Modal";

export function ServerSettings({ devices }: { devices: Device[] }) {
  const remotes = devices.filter((device) => device.type === "remote");
  const [deviceId, setDeviceId] = useState("");
  const client = useQueryClient();
  const recent = client.getQueryData<string>(["deployment-selection"]);
  const firstRemote = useRef(remotes.find((device) => device.id === recent)?.id ?? remotes[0]?.id);
  const log = useRef<HTMLPreElement>(null);
  const [status, setStatus] = useState<ModeStatus>();
  const [host, setHost] = useState("");
  const [zone, setZone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    void window.desktop
      .serverMode({ action: "status" })
      .then((result) => {
        setStatus(result);
        setHost(result.deviceId ? "" : (result.host ?? ""));
        setDeviceId(result.deviceId ?? (result.host ? "" : (firstRemote.current ?? "")));
        setZone(result.zone);
      })
      .catch((reason) => setError(String(reason)));
  }, []);
  const key = ["server-deployment", deviceId];
  const deployment = useQuery({
    queryKey: key,
    enabled: Boolean(deviceId),
    queryFn: () => window.desktop.serverDeployment({ action: "status", deviceId }),
    refetchInterval: (query) => (query.state.data?.phase === "running" ? 500 : false),
  });
  const job = deployment.data;
  const running = job?.phase === "running";
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [job?.log]);
  async function manage(action: DeploymentCommand["action"]) {
    setBusy(true);
    setError("");
    try {
      client.setQueryData(["deployment-selection"], deviceId);
      await client.cancelQueries({ queryKey: key });
      const result = await window.desktop.serverDeployment({ action, deviceId });
      client.setQueryData(key, result);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }
  async function submit(action: ServerCommand["action"]) {
    setBusy(true);
    setError("");
    try {
      if (action === "upload" || action === "activate" || action === "local") await flushDocuments();
      const result = await window.desktop.serverMode({
        action,
        ...(deviceId ? { deviceId } : { host: host.trim() }),
        zone: zone.trim(),
      });
      setStatus(result);
      await client.invalidateQueries();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      setStatus(await window.desktop.serverMode({ action: "status" }));
    } finally {
      setBusy(false);
    }
  }
  const local = status?.mode === "local";
  const active = status?.mode === "server";
  const matches = deviceId
    ? status?.deviceId === deviceId
    : !status?.deviceId && status?.host === host.trim();
  const ready = status?.uploaded !== undefined && matches && status.zone === zone.trim();
  const blocked = busy || running || (!deviceId && !host.trim());
  const run = status?.run;
  return (
    <div className="settings-form no-drag">
      {status && (
        <section className="settings-group">
          <h3>{local ? "Local mode" : active ? "Server mode" : "Switch pending"}</h3>
          <p className="settings-hint">
            The server stores work records, documents, Todos, memory and preferences. Files, terminals and
            device credentials stay on their devices.
          </p>
          <div className="form-grid two">
            <Field label="Remote device" hint="Choose a saved SSH device or enter a host manually.">
              <select
                disabled={busy || !local}
                value={deviceId}
                onChange={(event) => {
                  setError("");
                  setDeviceId(event.target.value);
                }}
              >
                <option value="">Manual SSH host</option>
                {remotes.map((device) => (
                  <option key={device.id} value={device.id}>
                    {device.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Time zone" hint="Memory runs daily at midnight when Personal Agent is enabled.">
              <input
                disabled={busy || !local}
                value={zone}
                onChange={(event) => setZone(event.target.value)}
              />
            </Field>
          </div>
          {!deviceId ? (
            <Field label="SSH host" hint="Use an SSH alias or user@host with key authentication.">
              <input
                disabled={busy || !local}
                value={host}
                onChange={(event) => setHost(event.target.value)}
              />
            </Field>
          ) : (
            <>
              <p className="settings-hint">
                Requires Node.js 24 or newer. On macOS, keep the user signed in and the Mac awake for
                overnight runs. On Linux, deployment enables systemd lingering. Sign in to Codex on the
                device before connecting.
              </p>
              <div className="server-actions">
                <button
                  className="button"
                  disabled={busy || running || (!local && !active)}
                  onClick={() => void manage("deploy")}
                >
                  {running
                    ? "Deploying…"
                    : job?.phase === "failed"
                      ? "Retry deployment"
                      : job?.phase === "ready"
                        ? "Redeploy server"
                        : "Deploy server"}
                </button>
                <button className="button" disabled={busy} onClick={() => void manage("logs")}>
                  {job?.serviceLog ? "Refresh service logs" : "View service logs"}
                </button>
              </div>
              {job?.startedAt && (
                <div className="server-progress">
                  <p role="status" className={job.phase === "failed" ? "field-error" : "settings-hint"}>
                    {job.phase === "failed" && "Failed · "}
                    {job.step} · {Math.floor(((job.finishedAt ?? Date.now()) - job.startedAt) / 1000)}s
                  </p>
                  {running && <progress aria-label="Deploying server" />}
                  {job.log && (
                    <pre ref={log} className="server-log" tabIndex={0} aria-label="Deployment log">
                      {job.log}
                    </pre>
                  )}
                </div>
              )}
              {job?.serviceLog && (
                <pre className="server-log" tabIndex={0} aria-label="Service logs">
                  {job.serviceLog}
                </pre>
              )}
              {deployment.error && (
                <p className="field-error" role="alert">
                  {deployment.error.message}
                </p>
              )}
            </>
          )}
          <p className="settings-hint" role="status">
            {!matches
              ? "Connection unchecked"
              : busy
                ? "Working…"
                : status.online === false
                  ? "Offline · viewing cached records"
                  : status.online
                    ? "Connected"
                    : "Connection unchecked"}
            {matches && status.codex && " · " + status.codex}
          </p>
          {ready && local && (
            <p>Upload verified · {status.uploaded} work threads. Switching includes your latest changes.</p>
          )}
          {active && run && (
            <p className="settings-hint">
              Memory · {run.day} · {run.processed} threads ·{" "}
              {run.error ||
                (run.completed
                  ? "Completed " + new Date(run.completed).toLocaleString()
                  : "Started " + new Date(run.started).toLocaleString())}
            </p>
          )}
          <div className="server-actions">
            <button className="button" disabled={blocked} onClick={() => void submit("check")}>
              {local ? "Check connection" : active ? "Refresh status" : "Retry switch"}
            </button>
            {active && status.pendingConflict && (
              <button className="button" disabled={blocked} onClick={() => void submit("use-server-copy")}>
                Back up pending edit and use Server copy
              </button>
            )}
            {local && (
              <button className="button" disabled={blocked} onClick={() => void submit("upload")}>
                Upload local data
              </button>
            )}
            {local && (
              <button
                className="button primary"
                disabled={blocked || !ready}
                onClick={() => void submit("activate")}
              >
                Switch to Server
              </button>
            )}
            {active && (
              <button className="button" disabled={blocked} onClick={() => void submit("local")}>
                Download and switch to Local
              </button>
            )}
          </div>
          {status.pendingBackup && <p className="settings-hint">Local pending edit backup: {status.pendingBackup}</p>}
        </section>
      )}
      {(error || (matches && status?.error)) && (
        <p role="alert" className="field-error">
          {error || status?.error}
        </p>
      )}
    </div>
  );
}
