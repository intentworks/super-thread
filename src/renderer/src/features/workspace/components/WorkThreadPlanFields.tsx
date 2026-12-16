import type { WorkThread } from "@/shared/domain";
import { predecessorCompleted, type WorkThreadPlan } from "@/shared/work-thread-plan";
import { Field } from "./Modal";

export function planDescription(thread: WorkThread, threads: WorkThread[]): string {
  if (!thread.plan) return thread.status === "planned" ? "Ready to start" : "";
  const previous = threads.find((item) => item.id === thread.plan?.predecessorId);
  if (!previous) return "Previous thread unavailable · Edit plan";
  if (predecessorCompleted(previous)) return `Ready · ${previous.name} completed`;
  if (previous.status === "finished") return `${previous.name} was cancelled · Edit plan or reopen the previous thread`;
  return `Waiting for ${previous.name} · ${thread.plan.mode === "automatic" ? "Automatic" : "Manual"} start`;
}

export function WorkThreadPlanFields({ threads, id, value, disabled, onChange }: {
  threads: WorkThread[]; id?: string; value: WorkThreadPlan | null; disabled: boolean;
  onChange(plan: WorkThreadPlan | null): void;
}): React.ReactNode {
  const previous = threads.find((item) => item.id === value?.predecessorId);
  const options = threads.filter((item) => item.id !== id && (item.status !== "finished" || item === previous));
  return <>
    <Field label="Previous work thread" hint={!value ? "Start manually whenever you’re ready." : undefined}>
      <select disabled={disabled} value={value?.predecessorId ?? ""} onChange={(event) => {
        const predecessorId = event.target.value;
        onChange(predecessorId ? { predecessorId, mode: value?.mode ?? "manual" } : null);
      }}>
        <option value="">None</option>
        {value && !previous && <option disabled value={value.predecessorId}>Unavailable</option>}
        {options.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.status}</option>)}
      </select>
    </Field>
    {value && <Field label="After completion" hint={previous?.status === "finished" ? "Remove or replace this link to change the start plan." : "Cancelled threads do not trigger a start."}>
      <select disabled={disabled || previous?.status === "finished"} value={value.mode} onChange={(event) => onChange({ ...value, mode: event.target.value === "automatic" ? "automatic" : "manual" })}>
        <option value="manual">Let me choose when to start</option>
        <option value="automatic">Start automatically</option>
      </select>
    </Field>}
  </>;
}
