import { Terminal } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import type { ActivityEntry } from "../activity-entries";

export function ActivityRow({ entry, selected, open, onOpen, onClose, onSelect }: {
  entry: ActivityEntry; selected: boolean; open: boolean;
  onOpen(): void; onClose(): void; onSelect(): void;
}): React.ReactNode {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const tooltip = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hovered = useRef(false);
  const cancel = (): void => { clearTimeout(timer.current); };
  const leave = (): void => {
    hovered.current = false;
    cancel();
    timer.current = setTimeout(() => {
      if (!hovered.current && document.activeElement !== button.current) onClose();
    }, 160);
  };
  useEffect(() => () => { clearTimeout(timer.current); }, []);
  useLayoutEffect(() => {
    if (!open || !tooltip.current || !button.current) return;
    const element = tooltip.current;
    // Electron 33 lacks hint support. One React owner and explicit dismissal
    // preserve hover/focus behavior without requiring newer interest invokers.
    element.showPopover();
    const anchor = button.current.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(anchor.right + 8, window.innerWidth - rect.width - 8))}px`;
    element.style.top = `${Math.max(8, Math.min(anchor.top, window.innerHeight - rect.height - 8))}px`;
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault(); event.stopPropagation();
      cancel(); onClose();
    };
    const dismiss = (): void => { cancel(); onClose(); };
    const outside = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!element.contains(target) && !button.current?.contains(target)) dismiss();
    };
    const scroll = (event: Event): void => {
      if (!(event.target instanceof Node) || !element.contains(event.target)) dismiss();
    };
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    window.addEventListener("scroll", scroll, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", scroll, true);
      document.removeEventListener("pointerdown", outside, true);
      if (element.matches(":popover-open")) element.hidePopover();
    };
  }, [open, entry.title]);
  return <li>
    <button ref={button} type="button" className={`workspace-tree-row activity-row ${selected ? "selected" : ""}`}
      aria-current={selected ? "page" : undefined} aria-describedby={open ? id : undefined}
      title={entry.codex ? undefined : entry.tooltip}
      onPointerEnter={entry.codex ? () => {
        hovered.current = true; cancel(); timer.current = setTimeout(onOpen, 350);
      } : undefined}
      onPointerLeave={entry.codex ? leave : undefined}
      onFocus={entry.codex ? () => { cancel(); onOpen(); } : undefined}
      onBlur={entry.codex ? () => { if (!hovered.current) leave(); } : undefined}
      onClick={() => { cancel(); onClose(); onSelect(); }}>
      <Terminal size={14} aria-hidden="true" />
      <span className="workspace-tree-label"><strong>{entry.title}</strong><small>{entry.context}</small></span>
    </button>
    {open && <div ref={tooltip} id={id} role="tooltip" popover="manual" className="activity-title-tooltip no-drag"
      onPointerEnter={() => { hovered.current = true; cancel(); }} onPointerLeave={leave}
      onToggle={(event) => { if ((event.nativeEvent as ToggleEvent).newState === "closed") onClose(); }}>
      {entry.title}
    </div>}
  </li>;
}
