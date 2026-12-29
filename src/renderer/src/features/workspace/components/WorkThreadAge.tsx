import { AlertTriangle, Clock, Repeat } from "lucide-react";
import { createContext, useContext, useEffect, useId, useState, type ReactNode } from "react";
import type { AppSettings, WorkThread } from "@/shared/domain";
import { formatThreadDuration, workThreadElapsedMs, workThreadAge } from "@/shared/work-thread-age";

const AgeContext = createContext<{ settings: AppSettings; now: number } | null>(null);

export function WorkThreadAgeProvider({ settings, children }: { settings: AppSettings; children: ReactNode }): ReactNode {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const refresh = (): void => setNow(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  return <AgeContext.Provider value={{ settings, now }}>{children}</AgeContext.Provider>;
}

export function WorkThreadAge({ thread, compact = false, iconOnly = false }: { thread: WorkThread; compact?: boolean; iconOnly?: boolean }): ReactNode {
  const context = useContext(AgeContext);
  const tooltipId = useId();
  const ongoing = Boolean(thread.ongoing);
  if (thread.status === "planned" && (!ongoing || !compact)) return null;
  const age = context && workThreadAge(thread, context.settings, context.now);
  const elapsed = context && workThreadElapsedMs(thread, context.now);
  if (elapsed === null && (!ongoing || !compact)) return null;

  const level = age?.level ?? "normal";
  const label = age ? age.days === 0 ? "Less than 1 day active" : `${age.days} ${age.days === 1 ? "day" : "days"} active`
    : elapsed === null ? "Duration unavailable" : `Elapsed ${formatThreadDuration(elapsed)}`;
  const advice = level === "strong" ? "Consider wrapping up or splitting the remaining work into smaller work threads. Review and merge completed changes."
    : level === "reminder" ? "Check your completion criteria. Review and merge finished changes, then wrap up or split the remaining work." : "";
  const ongoingLabel = `Ongoing work · ${label} · Duration reminders are off`;
  if (ongoing && compact) return <span className="thread-age compact" role="img" aria-label={ongoingLabel} title={ongoingLabel}><Repeat size={12} aria-hidden="true" /></span>;
  const Icon = ongoing ? Repeat : level === "strong" ? AlertTriangle : Clock;
  if (iconOnly) return <div className={`thread-age thread-age-icon ${level}`}>
    <span role="img" tabIndex={0} aria-label="Work thread activity" aria-describedby={tooltipId}><Icon size={16} aria-hidden="true" /></span>
    <div id={tooltipId} className="thread-age-tooltip" role="tooltip">{ongoing ? ongoingLabel : advice ? <><strong>{label}</strong><span>{advice}</span></> : label}</div>
  </div>;

  const tooltip = ongoing ? ongoingLabel : age ? `Created ${new Date(thread.createdAt).toLocaleString()} · ${label} · Accumulated Active time${advice ? `. ${advice}` : ""}`
    : "Accumulated Active time; Pending and Finished freeze the clock";
  return <span className={`thread-age ${level} ${compact ? "compact" : ""}`} title={tooltip} aria-label={age ? tooltip : undefined}>
    {age && !compact && <Icon size={12} aria-hidden="true" />}{age && compact && level !== "normal" && <span aria-hidden="true">{level === "strong" ? "!" : "·"}</span>}
    {age && compact ? age.days === 0 ? "<1d" : `${age.days}d` : label}
  </span>;
}

export function WorkThreadPendingTime({ thread }: { thread: WorkThread }): ReactNode {
  const context = useContext(AgeContext);
  if (!thread.lastPending || !context) return null;
  const started = Date.parse(thread.lastPending.startedAt);
  const ended = thread.lastPending.endedAt ? Date.parse(thread.lastPending.endedAt) : context.now;
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return null;
  return <span title={`Pending since ${new Date(started).toLocaleString()}`}>Waiting {formatThreadDuration(Math.max(0, ended - started))} · <time dateTime={thread.lastPending.startedAt}>{new Date(started).toLocaleDateString()}</time></span>;
}
