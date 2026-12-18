import { useId } from "react";

export function CodexRecordingHelp({ id }: { id: string }): React.ReactNode {
  return <details className="codex-recording-help">
    <summary>About Codex session recording</summary>
    <div id={id}>
      <p>Requires Python 3, bash or zsh, and a recent Codex CLI. After enabling or reinstalling, open a new embedded terminal in a Work Thread and run <code>codex</code> to record sessions while keeping desktop sharing. Disabling keeps existing records.</p>
      <p>Custom server/configuration launches may not record. Explicit <code>--no-daemon</code> recording requires trusted SuperThread hooks in Codex <code>/hooks</code>.</p>
    </div>
  </details>;
}

export function CodexRecordingField({ enabled, onChange, disabled = false, helpId }: { enabled: boolean; onChange(enabled: boolean): void; disabled?: boolean; helpId?: string }): React.ReactNode {
  const id = useId();
  const hintId = helpId ?? `${id}-help`;
  return <div className="codex-recording-field">
    <label className="codex-recording-toggle" htmlFor={id}><input id={id} type="checkbox" name="codexRecordingEnabled" checked={enabled} disabled={disabled} aria-describedby={hintId} onChange={(event) => onChange(event.target.checked)} /><span>Enable Codex Session Recording</span></label>
    {!helpId && <CodexRecordingHelp id={hintId} />}
  </div>;
}
