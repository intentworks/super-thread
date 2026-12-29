import { useId } from "react";

export function OngoingThreadField({ checked, disabled, onChange }: {
  checked: boolean;
  disabled: boolean;
  onChange(checked: boolean): void;
}): React.ReactNode {
  const hint = useId();
  return <div className="field no-drag">
    <label className="codex-recording-toggle">
      <input type="checkbox" checked={checked} disabled={disabled} aria-describedby={hint} onChange={(event) => onChange(event.target.checked)} />
      <span>Ongoing work</span>
    </label>
    <small id={hint}>Keep tracking active time with duration reminders off.</small>
  </div>;
}
