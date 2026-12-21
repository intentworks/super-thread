import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface MenuAnchor { x: number; y: number; opener: HTMLElement }

export function AgentMenu({ anchor, close, children }: { anchor: MenuAnchor; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const dismiss = useRef(close);
  dismiss.current = close;
  useLayoutEffect(() => {
    const menu = ref.current!;
    menu.style.left = Math.max(4, Math.min(anchor.x, innerWidth - menu.offsetWidth - 6)) + "px";
    menu.style.top = Math.max(4, Math.min(anchor.y, innerHeight - menu.offsetHeight - 6)) + "px";
    menu.querySelector("button")?.focus();
    const cancel = () => dismiss.current();
    const outside = (e: Event) => { if (!menu.contains(e.target as Node)) cancel(); };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", cancel);
    window.addEventListener("blur", cancel);
    window.addEventListener("scroll", outside, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", cancel);
      window.removeEventListener("blur", cancel);
      window.removeEventListener("scroll", outside, true);
    };
  }, [anchor]);
  return createPortal(<div className="context-menu no-drag" role="menu" ref={ref}
    style={{position:"fixed", right:"auto", zIndex:95, width:180}}
    onKeyDown={e => {
      if (["Escape", "Tab", "ArrowUp", "ArrowDown"].includes(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape" || e.key === "Tab") { close(); anchor.opener.focus(); return; }
        const items = Array.from(e.currentTarget.querySelectorAll("button"));
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[(index + (e.key === "ArrowUp" ? -1 : 1) + items.length) % items.length]?.focus();
      }
    }}>{children}</div>, document.body);
}
