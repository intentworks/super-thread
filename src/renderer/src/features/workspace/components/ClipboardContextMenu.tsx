import { BookmarkPlus, Send, ClipboardPaste, Copy, Scissors } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";

export interface ClipboardMenuPosition {
  x: number;
  y: number;
}

export interface ClipboardShortcuts {
  copy?: string;
  cut?: string;
  paste?: string;
}

export function clipboardShortcuts(platform: string, context: "document" | "terminal"): ClipboardShortcuts {
  if (context === "document") {
    const modifier = platform === "darwin" ? "⌘" : "Ctrl+";
    return { copy: `${modifier}C`, cut: `${modifier}X`, paste: `${modifier}V` };
  }
  if (platform === "darwin") return { copy: "⌘C", paste: "⌘V" };
  if (platform === "win32") return { copy: "Ctrl+Shift+C", paste: "Ctrl+Shift+V" };
  return {};
}

export function ClipboardContextMenu({ position, canCopy, canCut, shortcuts, onSendContext, onRemember, onCopy, onCut, onPaste, onClose }: {
  position: ClipboardMenuPosition;
  canCopy: boolean;
  canCut: boolean;
  shortcuts?: ClipboardShortcuts;
  onRemember?(): void;
  onSendContext?(): void;
  onCopy(): void;
  onCut(): void;
  onPaste(): void;
  onClose(): void;
}): ReactNode {
  const menu = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const dismiss = useRef(onClose);
  dismiss.current = onClose;

  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    element.style.left = `${Math.max(4, Math.min(position.x, innerWidth - element.offsetWidth - 6))}px`;
    element.style.top = `${Math.max(4, Math.min(position.y, innerHeight - element.offsetHeight - 6))}px`;
    element.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    const outside = (event: Event): void => {
      if (!element.contains(event.target as Node)) dismiss.current();
    };
    const close = (): void => dismiss.current();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("scroll", outside, true);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("scroll", outside, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [position]);

  const items = (): HTMLButtonElement[] => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const buttons = items();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      opener.current?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const offset = event.key === "ArrowDown" ? 1 : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (current + offset + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  const action = (run: () => void): (() => void) => () => {
    onClose();
    run();
    opener.current?.focus();
  };

  return createPortal(<div ref={menu} className="context-menu clipboard-context-menu no-drag" role="menu" aria-label="Clipboard actions" style={{ position: "fixed", left: position.x, top: position.y, right: "auto", zIndex: 95, width: onSendContext ? 220 : 180 }} onKeyDown={moveFocus}>
    <button type="button" role="menuitem" disabled={!canCopy} onClick={action(onCopy)}><Copy size={14} /> Copy{shortcuts?.copy && <kbd aria-hidden="true">{shortcuts.copy}</kbd>}</button>
    <button type="button" role="menuitem" disabled={!canCut} onClick={action(onCut)}><Scissors size={14} /> Cut{shortcuts?.cut && <kbd aria-hidden="true">{shortcuts.cut}</kbd>}</button>
    <button type="button" role="menuitem" onClick={action(onPaste)}><ClipboardPaste size={14} /> Paste{shortcuts?.paste && <kbd aria-hidden="true">{shortcuts.paste}</kbd>}</button>
    {onSendContext && <><div className="context-menu-separator" />
      <button type="button" role="menuitem" onClick={action(onSendContext)}><Send size={14} /> Send context to…</button></>}
    {onRemember && <button type="button" role="menuitem" onClick={action(onRemember)}><BookmarkPlus size={14} /> Remember this…</button>}
  </div>, document.body);
}
