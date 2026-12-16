import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { WorkThread } from "@/shared/domain";
import { todoThreadOptions } from "@/shared/todos";

export function TodoThreadSelect({ threads, value, disabled, onChange }: {
  threads: WorkThread[]; value: string; disabled: boolean; onChange(value: string): void;
}): React.ReactNode {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const options = [{ id: "", name: "No work thread" }, ...todoThreadOptions(threads, query).map((thread) => ({ ...thread, name: `${thread.name}${thread.status === "planned" ? " · Planned" : thread.status === "pending" ? " · Pending" : ""}` }))];
  const activeIndex = Math.min(active, options.length - 1);
  const selectedLabel = value ? threads.find((thread) => thread.id === value)?.name ?? "Choose an Active or Pending work thread…" : "No work thread";
  const close = (): void => { setOpen(false); setQuery(""); setActive(0); };
  const choose = (threadId: string): void => { onChange(threadId); close(); };
  useEffect(() => {
    if (open) list.current?.children[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex, query]);
  useEffect(() => {
    const blur = (): void => { setOpen(false); setQuery(""); setActive(0); };
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, []);
  return <div className="todo-thread-select" onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) close();
  }}>
    <label htmlFor={id}>Work thread</label>
    <div className="todo-thread-input">
      <input ref={input} id={id} role="combobox" aria-autocomplete="list" aria-expanded={open}
        aria-controls={`${id}-options`} aria-activedescendant={open ? `${id}-option-${activeIndex}` : undefined}
        autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
        placeholder="Search Active or Pending work threads…" disabled={disabled} value={open ? query : selectedLabel}
        title={selectedLabel} onFocus={() => { setQuery(""); setActive(0); setOpen(true); }}
        onClick={() => { if (!open) { setQuery(""); setActive(0); setOpen(true); } }}
        onChange={(event) => { setQuery(event.target.value); setActive(event.target.value.trim() ? 1 : 0); setOpen(true); }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
            setActive(open ? (activeIndex + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length : 0);
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (open) choose(options[activeIndex]!.id);
            else setOpen(true);
          } else if (event.key === "Escape" && open) {
            event.preventDefault(); event.stopPropagation(); close();
          } else if (event.key === "Tab") close();
        }} />
      <ChevronDown size={13} aria-hidden="true" />
    </div>
    {open && <div className="todo-thread-options" id={`${id}-options`} ref={list} role="listbox" aria-label="Work threads">
      {options.map((option, index) => <div key={option.id} id={`${id}-option-${index}`} role="option"
        aria-selected={value === option.id} className={activeIndex === index ? "active" : ""}
        onMouseDown={(event) => event.preventDefault()} onMouseMove={() => setActive(index)}
        onClick={() => { choose(option.id); input.current?.focus(); }}>
        <span>{option.name}</span>{value === option.id && <Check size={13} aria-hidden="true" />}
      </div>)}
      {options.length === 1 && query.trim() && <p className="todo-hint" role="status">No matching Active or Pending work threads</p>}
    </div>}
  </div>;
}
