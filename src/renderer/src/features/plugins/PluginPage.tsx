import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { PluginTab, Workspace } from "@/shared/domain";
import type { InstalledPlugin } from "@/shared/plugins/contract";
import { Modal } from "../workspace/components/Modal";
import { pluginError } from "./use-plugins";

const plugins = () => window.desktop.plugins;

function PluginSurface({ id, modal }: { id: string; modal: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const container = modal ? element.closest(".dialog-content") : null;
    let frame = 0;
    let previous = "";
    let focused = false;
    const sync = () => {
      frame = 0;
      const bounds = element.getBoundingClientRect();
      const covered = [...document.querySelectorAll(".dialog-overlay, .context-menu, .terminal-kind-menu, .workspace-popover, .workspace-content.is-resizing")]
        .some(node => !modal || !node.classList.contains("dialog-overlay") || node.getAttribute("data-stacked") === "true");
      const hidden = covered || !bounds.width || !bounds.height || (modal && !container);
      const input = {
        id, bounds: { x: bounds.x, y: bounds.y, width: hidden ? 0 : bounds.width, height: hidden ? 0 : bounds.height },
        focus: !hidden && !focused
      };
      const key = JSON.stringify(input.bounds);
      if (previous === key) return;
      previous = key;
      focused = !hidden;
      void plugins().pageLayout(input).catch(console.error);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(sync); };
    const observer = new ResizeObserver(schedule);
    const mutations = new MutationObserver(schedule);
    observer.observe(element);
    mutations.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style", "data-state"] });
    window.addEventListener("resize", schedule);
    sync();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      void plugins().pageLayout({ id, bounds: { x: 0, y: 0, width: 0, height: 0 } }).catch(console.error);
    };
  }, [id, modal]);
  return <div className={modal ? "plugin-dialog-surface" : "plugin-tab-surface"} ref={host} />;
}

export function PluginPage({ plugin, workspace, tab, modal, close, restoreFocus }: {
  plugin?: InstalledPlugin;
  workspace: Workspace;
  tab?: PluginTab;
  modal?: boolean;
  close?(): void;
  restoreFocus?(event: Event): void;
}) {
  const client = useQueryClient();
  const [page, setPage] = useState<string>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const closeRef = useRef(close);
  closeRef.current = close;
  const pluginId = plugin?.manifest.id;
  const revision = plugin?.enabled && plugin.manifest.apiVersion === 2 ? plugin.revision : undefined;
  useEffect(() => {
    setPage(undefined);
    if (!revision || !pluginId) return;
    let alive = true;
    let opened: string | undefined;
    setError("");
    const unsubscribe = plugins().onPageClosed(id => {
      if (id !== opened) return;
      if (modal) closeRef.current?.();
      else setAttempt(count => count + 1);
    });
    void plugins().openPage({ pluginId, revision, workspaceId: workspace.id, tabId: tab?.id }).then(result => {
      opened = result.pageId;
      if (alive) setPage(opened);
      else if (modal) void plugins().closePage(opened, false);
    }).catch(cause => {
      if (alive) setError(pluginError(cause));
    });
    return () => {
      alive = false;
      unsubscribe();
      if (opened && modal) void plugins().closePage(opened, false);
    };
  }, [workspace.id, tab?.id, pluginId, revision, modal, attempt]);
  useEffect(() => {
    if (modal) return;
    return plugins().onChanged(() => {
      if (!page && error) setAttempt(count => count + 1);
    });
  }, [modal, page, error]);
  useEffect(() => {
    if (!modal || !page) return;
    return plugins().onTerminalPasted((_workspaceId, _terminalId, pageId) => {
      if (page === pageId) closeRef.current?.();
    });
  }, [modal, page]);
  const content = page && revision
    ? <PluginSurface id={page} modal={!!modal} />
    : <div className="plugin-page-status" role={error || !revision ? "alert" : "status"}>
      {!revision ? "Plugin is unavailable." : error || "Loading plugin…"}
      {error && revision && <button type="button" className="button" onClick={() => {
        void client.invalidateQueries({ queryKey: ["plugins"] });
        setAttempt(count => count + 1);
      }}>Retry</button>}
    </div>;
  if (modal && close) return <Modal open title={plugin?.manifest.name ?? "Plugin"} onClose={close}
    onCloseAutoFocus={restoreFocus} footer={<button type="button" className="button" onClick={close}>Close</button>}>{content}</Modal>;
  return content;
}
