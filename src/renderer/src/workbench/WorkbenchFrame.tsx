import { PanelLeftOpen } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { useWorkbenchStore } from "../state/workbench-store";

interface WorkbenchFrameProps {
  settings: ReactNode;
  sidebar: ReactNode;
  children: ReactNode;
  dialogs: ReactNode;
  blocked?: boolean;
}

export function WorkbenchFrame({ settings, sidebar, children, dialogs, blocked }: WorkbenchFrameProps): ReactNode {
  const collapsed = useWorkbenchStore(state => state.sidebarCollapsed);
  const hidden = settings != null;
  const returnFocus = useRef<HTMLElement | null>(null);
  const wasHidden = useRef(hidden);
  useEffect(() => {
    const restoring = wasHidden.current && !hidden;
    wasHidden.current = hidden;
    if (!restoring) return;
    const frame = requestAnimationFrame(() => {
      const target = returnFocus.current?.isConnected ? returnFocus.current : document.querySelector<HTMLElement>("[data-settings-entry]");
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [hidden]);

  return <>
    {settings}
    <div className={`app-frame ${collapsed ? "sidebar-is-collapsed" : ""}`} hidden={hidden} inert={hidden || blocked}
      onFocusCapture={event => { returnFocus.current = event.target; }}>
      {sidebar}
      <div className="workbench">{children}</div>
      {dialogs}
    </div>
  </>;
}

export function SidebarReopenButton(): ReactNode {
  const collapsed = useWorkbenchStore(state => state.sidebarCollapsed);
  const setCollapsed = useWorkbenchStore(state => state.setSidebarCollapsed);
  if (!collapsed) return null;
  return <button className="sidebar-reopen no-drag" onClick={() => setCollapsed(false)} aria-label="Show sidebar" title="Show sidebar">
    <PanelLeftOpen size={16} aria-hidden="true" />
  </button>;
}
