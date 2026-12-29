import { FILE_PREVIEW_PLUGIN_ID, isFilePreviewTab } from "@/shared/plugins/file-preview";
import { PluginPage } from "../../plugins/PluginPage";
import { pluginPasteModes } from "../../plugins/PluginPrompts";
import { usePlugins } from "../../plugins/use-plugins";
import { BrowserPane } from "./BrowserPane";
import { FilePreviewPane } from "../../../../../../plugins/official/file-preview/renderer/FilePreviewPane";
import { FitAddon } from "@xterm/addon-fit";
import { useQueryClient } from "@tanstack/react-query";
import { Terminal } from "@xterm/xterm";
import { AlertTriangle, FileText, Globe, LoaderCircle, PanelRight, Plus, Puzzle, RotateCcw, TerminalSquare, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { AppSnapshot, ManagedSessionKind, Session, TerminalCloseInspection, TerminalOutput, Workspace } from "@/shared/domain";
import { useAgents } from "../../plugins/use-agents";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { CustomTerminalDialog } from "./CustomTerminalDialog";
import { installTerminalClipboard } from "../terminal-clipboard";
import { installTerminalInput } from "../terminal-input";
import { terminalAppearance } from "../terminal-appearance";
import { WorkspaceShortcutHints } from "../workspace-shortcut-hints";
import { MemoryDialog } from "./MemoryDialog";
import { ContextDialog } from "./ContextDialog";
import { Modal } from "./Modal";
import { ClipboardContextMenu, clipboardShortcuts, type ClipboardMenuPosition } from "./ClipboardContextMenu";
import { internalTerminalLink } from "../terminal-link";

interface PendingSession {
  id: string;
  workspaceId: string;
  kind: ManagedSessionKind;
  name: string;
  status: "creating" | "failed";
  error?: string;
  terminalPresetId?: string;
  agentId?: string;
}

const sessionIcon = (size = 13): React.ReactNode => (
  <TerminalSquare size={size} />
);

function TerminalView({ session, onContext, onRemember, onOpenLink, active, resuming, onResume, onCreate }: { session: Session; onContext(text: string): void; onRemember?(text: string): void; onOpenLink(url: string): void; active: boolean; resuming: boolean; onResume: () => void; onCreate: (kind: ManagedSessionKind) => void }): React.ReactNode {
  const container = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const replayComplete = useRef(false);
  const activeRef = useRef(active);
  const [menu, setMenu] = useState<ClipboardMenuPosition | null>(null);
  const [selection, setSelection] = useState("");
  activeRef.current = active;
  useEffect(() => {
    if (!container.current || session.status !== "running") return;
    const terminal = new Terminal({
      ...terminalAppearance(container.current),
      cursorBlink: true,
      macOptionClickForcesSelection: true,
      linkHandler: {
        activate: (event, uri) => {
          event.preventDefault();
          onOpenLink(uri);
        }
      },
      allowProposedApi: false, scrollback: 10_000
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit); terminal.open(container.current);
    terminalRef.current = terminal;
    fitRef.current = fit;
    const linkProvider = terminal.registerLinkProvider({
      provideLinks: (line, callback) => {
        const text = terminal.buffer.active.getLine(line)?.translateToString(true) ?? "";
        const links = [...text.matchAll(/https?:\/\/[^\s<>'"`]+/gi)].flatMap((match) => {
          const raw = match[0];
          const trimmed = raw.replace(/[),.;!?]+$/g, "");
          if (!trimmed || !internalTerminalLink(trimmed)) return [];
          const start = match.index ?? 0;
          return [{
            text: trimmed,
            range: { start: { x: start, y: line }, end: { x: start + trimmed.length, y: line } },
            activate: (event: MouseEvent, value: string) => {
              event.preventDefault();
              onOpenLink(value);
            }
          }];
        });
        callback(links.length ? links : undefined);
      }
    });
    let disposed = false;
    replayComplete.current = false;
    pluginPasteModes.set(session.id, () => replayComplete.current && !disposed ? terminal.modes.bracketedPasteMode : undefined);
    const keyboard = installTerminalInput(terminal, container.current, window.desktop.platform);
    const clipboard = installTerminalClipboard(terminal, container.current, {
      platform: window.desktop.platform,
      writeText: (text) => window.desktop.writeClipboard(text),
      readText: () => navigator.clipboard.readText(),
      isLive: () => replayComplete && !disposed,
      onError: (action) => toast.error(action === "copy" ? "Could not copy terminal text." : "Could not paste terminal text.")
    });
    let input: { dispose(): void } | undefined;
    let resizeFrame = 0;
    const pending: TerminalOutput[] = [];
    const syncSize = (): void => {
      try {
        fit.fit();
        terminal.refresh(0, terminal.rows - 1);
        window.desktop.resizeSession(session.id, terminal.cols, terminal.rows);
      } catch { /* hidden during resize */ }
    };
    const scheduleResize = (): void => {
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        resizeFrame = 0;
        if (!disposed) syncSize();
      });
    };
    syncSize();
    const unsubscribe = window.desktop.onTerminalOutput((event) => {
      if (event.sessionId !== session.id) return;
      if (!replayComplete.current) pending.push(event);
      else terminal.write(event.data);
    });
    const observer = new ResizeObserver(scheduleResize);
    observer.observe(container.current);
    void window.desktop.attachSession(session.id).then((replay) => {
      if (disposed) return;
      const finishReplay = (): void => {
        if (disposed) return;
        for (const event of pending) {
          if (event.sequence > replay.sequence) terminal.write(event.data);
        }
        pending.length = 0;
        replayComplete.current = true;
        input = terminal.onData((data) => window.desktop.writeSession(session.id, data));
      };
      if (replay.data) terminal.write(replay.data, finishReplay);
      else finishReplay();
    }).catch(() => {
      if (disposed) return;
      replayComplete.current = true;
      input = terminal.onData((data) => window.desktop.writeSession(session.id, data));
    });
    return () => {
      disposed = true;
      replayComplete.current = false;
      pluginPasteModes.delete(session.id);
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      observer.disconnect();
      clipboard.dispose();
      keyboard.dispose();
      unsubscribe();
      input?.dispose();
      terminalRef.current = null;
      fitRef.current = null;
      linkProvider.dispose();
      terminal.dispose();
    };
  }, [onOpenLink, session.id, session.status]);
  useEffect(() => {
    if (!active) { setMenu(null); setSelection(""); }
  }, [active]);
  useEffect(() => {
    if (!active || session.status !== "running") return;
    const frame = requestAnimationFrame(() => {
      const terminal = terminalRef.current;
      const fit = fitRef.current;
      if (!terminal || !fit) return;
      try {
        fit.fit();
        terminal.refresh(0, terminal.rows - 1);
        terminal.focus();
        void window.desktop.resizeSession(session.id, terminal.cols, terminal.rows);
      } catch { /* the workspace may be transitioning out */ }
    });
    return () => cancelAnimationFrame(frame);
  }, [active, session.id, session.status]);
  if (session.status === "exited" || session.status === "restore-failed") {
    const replacementKind: ManagedSessionKind = "shell";
    return <div className={`terminal-view terminal-exited ${active ? "active" : ""}`} aria-hidden={!active}>{sessionIcon(28)}<h3>{session.status === "restore-failed" ? "Restore failed" : "Session exited"}</h3><p>{session.restoreError || "The workspace is intact. Resume this session to continue."}</p><div className="terminal-empty-actions"><button className="button primary" disabled={resuming} onClick={onResume}><RotateCcw size={14} /> {resuming ? "Resuming…" : "Resume"}</button>{session.status === "restore-failed" && <button className="button" onClick={() => onCreate(replacementKind)}><Plus size={14} /> New Terminal</button>}</div></div>;
  }
  const copy = async (): Promise<void> => {
    const text = terminalRef.current?.getSelection();
    if (!text) return;
    try { await window.desktop.writeClipboard(text); }
    catch { toast.error("Could not copy terminal text."); }
  };
  const paste = async (): Promise<void> => {
    try {
      const text = await navigator.clipboard.readText();
      if (activeRef.current && replayComplete.current) terminalRef.current?.paste(text);
    } catch { toast.error("Could not paste terminal text."); }
  };
  return <>
    <div ref={container} className={`terminal-view terminal-host selectable ${active ? "active" : ""}`} aria-hidden={!active} onContextMenu={(event) => {
      if (!active || !terminalRef.current) return;
      event.preventDefault();
      setSelection(terminalRef.current.getSelection());
      setMenu({ x: event.clientX, y: event.clientY });
    }} />
    {menu && <ClipboardContextMenu position={menu} canCopy={!!selection} onRemember={selection.trim() && onRemember ? () => onRemember(selection) : undefined} onSendContext={selection.trim() ? () => onContext(selection) : undefined} canCut={false} shortcuts={clipboardShortcuts(window.desktop.platform, "terminal")}
      onCopy={() => { void copy(); }} onCut={() => undefined} onPaste={() => { void paste(); }} onClose={() => { setMenu(null); setSelection(""); }} />}
  </>;
}

function PendingTerminalView({ pending, active, onRetry, onClose }: { pending: PendingSession; active: boolean; onRetry: () => void; onClose: () => void }): React.ReactNode {
  const creating = pending.status === "creating";
  return (
    <div className={`terminal-view terminal-exited terminal-pending ${active ? "active" : ""}`} aria-hidden={!active}>
      {creating ? <LoaderCircle className="spinning" size={28} /> : <AlertTriangle size={28} />}
      <h3>{creating ? `Starting ${pending.name}…` : `${pending.name} failed to start`}</h3>
      <p>{creating ? "Preparing the terminal session." : pending.error}</p>
      {!creating && <div className="terminal-empty-actions"><button className="button primary" onClick={onRetry}><RotateCcw size={14} /> Retry</button><button className="button" onClick={onClose}><X size={14} /> Close</button></div>}
    </div>
  );
}

export function TerminalPane({ snapshot, workspace, visible }: { snapshot: AppSnapshot; workspace: Workspace; visible: boolean }): React.ReactNode {
  const client = useQueryClient();
  const plugins = usePlugins();
  const previewEnabled = plugins.data?.some(item => item.manifest.id === FILE_PREVIEW_PLUGIN_ID && item.enabled);
  const activeSessionId = useWorkbenchStore(state => state.activeSessionIds[workspace.id]);
  const setActiveSession = useWorkbenchStore(state => state.setActiveSession);
  const [shortcutHintsVisible, setShortcutHintsVisible] = useState(false);
  const dialog = useWorkbenchStore((state) => state.dialog);
  const documentCollapsed = useWorkbenchStore((state) => state.workspaceDocumentCollapsed);
  const workThread = snapshot.workThreads.find((thread) => thread.id === workspace.workThreadId);
  const canStart = !workspace.workThreadId || workThread?.status === "active";
  const hasDocument = snapshot.workThreads.some((thread) => thread.id === workspace.workThreadId && thread.status !== "finished");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState("");
  const [resumingId, setResumingId] = useState<string | null>(null);
  const resumingRef = useRef(false);
  const wasVisible = useRef(false);
  const [createMenu, setCreateMenu] = useState(false);
  const { rows: agentRows } = useAgents(workspace.deviceId, visible && createMenu);
  const verifiedAgents = agentRows.filter(row => row.status === "Ready").map(row => row.agent);
  const [customDialog, setCustomDialog] = useState(false);
  const [creating, setCreating] = useState(false);
  const [terminalCloseRequest, setTerminalCloseRequest] = useState<{ session: Session; inspection: TerminalCloseInspection } | null>(null);
  const [closingTerminal, setClosingTerminal] = useState(false);
  const [pendingSessions, setPendingSessions] = useState<PendingSession[]>([]);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const createMenuAnchor = useRef<HTMLDivElement>(null);
  const creatingRef = useRef(false);
  const device = snapshot.devices.find((item) => item.id === workspace.deviceId);
  const terminalPresets = device?.terminalPresets ?? [];
  const sessions = useMemo(() => snapshot.sessions.filter((item) => item.workspaceId === workspace.id).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)), [snapshot.sessions, workspace.id]);
  const browsers = useMemo(() => (snapshot.browserTabs ?? []).filter((tab) => tab.workspaceId === workspace.id), [snapshot.browserTabs, workspace.id]);
  const pluginTabs = useMemo(() => (snapshot.pluginTabs ?? []).filter(tab => tab.workspaceId === workspace.id), [snapshot.pluginTabs, workspace.id]);
  const tabs = useMemo(() => [...sessions, ...browsers, ...pluginTabs].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)), [sessions, browsers, pluginTabs]);
  const pendingForWorkspace = useMemo(() => pendingSessions.filter((item) => item.workspaceId === workspace.id), [pendingSessions, workspace.id]);
  const shortcutTabs = [...tabs, ...pendingForWorkspace];
  // Runtime snapshot updates must not restart the Command hold timer.
  const shortcutTabsRef = useRef(shortcutTabs);
  shortcutTabsRef.current = shortcutTabs;
  const [context, setContext] = useState<{ source: Session; text: string }>();
  const [memory, setMemory] = useState<{ threadId: string; text: string }>();
  useEffect(() => {
    if (memory && workThread?.id !== memory.threadId) setMemory(undefined);
  }, [memory, workThread?.id]);
  const shortcutsEnabled = visible && !memory && !context && !dialog && !customDialog && !terminalCloseRequest;
  useEffect(() => {
    if (!visible) return;
    window.desktop.setWorkspaceShortcutCount(shortcutsEnabled ? Math.min(shortcutTabs.length, 9) : 0);
    return () => window.desktop.setWorkspaceShortcutCount(0);
  }, [visible, shortcutsEnabled, shortcutTabs.length]);
  useEffect(() => {
    if (!shortcutsEnabled) { setShortcutHintsVisible(false); return; }
    const hints = new WorkspaceShortcutHints(setShortcutHintsVisible);
    const unsubscribe = window.desktop.onWorkspaceShortcut((shortcut) => {
      if (document.querySelector(".dialog-overlay")) { hints.clear(); return; }
      hints.update(shortcut);
      const target = shortcut.tabIndex === undefined ? undefined : shortcutTabsRef.current[shortcut.tabIndex];
      if (target) setActiveSession(workspace.id, target.id);
    });
    window.addEventListener("blur", hints.clear);
    return () => { unsubscribe(); window.removeEventListener("blur", hints.clear); hints.clear(); };
  }, [shortcutsEnabled, workspace.id, setActiveSession]);
  const shortcutHint = (index: number): React.ReactNode => shortcutHintsVisible && index < 9
    ? <kbd className="workspace-shortcut-hint" aria-label={`Command ${index + 1}`}>⌘{index + 1}</kbd> : null;
  const activeStoredSession = sessions.find((item) => item.id === activeSessionId);
  const active = tabs.find((item) => item.id === activeSessionId) ?? pendingForWorkspace.find((item) => item.id === activeSessionId) ?? sessions.find((item) => item.status === "running") ?? pendingForWorkspace[0] ?? tabs[0];
  useEffect(() => {
    if (!visible || !activeStoredSession) return;
    void window.desktop.plugins.noteTerminal(workspace.id, activeStoredSession.id);
  }, [visible, workspace.id, activeStoredSession?.id]);
  useEffect(() => {
    const next = active?.id ?? null;
    if (next === (activeSessionId ?? null)) return;
    // A new tab can be selected after the query refreshes but before React renders its snapshot.
    // Never persist a fallback computed from the previous tab list.
    if (client.getQueryData(["snapshot"]) !== snapshot) return;
    if (useWorkbenchStore.getState().activeSessionIds[workspace.id] === activeSessionId) setActiveSession(workspace.id, next);
  }, [active?.id, activeSessionId, client, snapshot, setActiveSession, workspace.id]);
  useEffect(() => {
    if (!visible || !activeStoredSession?.resultUnread) return;
    const markIfViewed = (): void => {
      if (document.visibilityState === "visible" && document.hasFocus()) void window.desktop.markSessionViewed(activeStoredSession.id);
    };
    markIfViewed();
    window.addEventListener("focus", markIfViewed);
    document.addEventListener("visibilitychange", markIfViewed);
    return () => {
      window.removeEventListener("focus", markIfViewed);
      document.removeEventListener("visibilitychange", markIfViewed);
    };
  }, [activeStoredSession?.id, activeStoredSession?.resultUnread, visible]);
  useEffect(() => {
    if (!visible) { setCreateMenu(false); setCustomDialog(false); }
  }, [visible]);
  useEffect(() => {
    if (!createMenu) return;
    const closeCreateMenu = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && !createMenuAnchor.current?.contains(target)) setCreateMenu(false);
    };
    window.addEventListener("pointerdown", closeCreateMenu);
    return () => window.removeEventListener("pointerdown", closeCreateMenu);
  }, [createMenu]);
  const closePending = useCallback((pendingId: string): void => {
    setPendingSessions((items) => items.filter((item) => item.id !== pendingId));
    if (activeSessionId === pendingId) setActiveSession(workspace.id, null);
  }, [activeSessionId, setActiveSession, workspace.id]);
  const create = useCallback(async (kind: ManagedSessionKind, pendingId = `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`, terminalPresetId?: string, agentId?: string): Promise<void> => {
    if (!canStart) { toast.error("Continue or reopen this work thread before starting a terminal."); return; }
    if (creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreateMenu(false);
    const name = terminalPresets.find((preset) => preset.id === terminalPresetId)?.name ?? verifiedAgents.find(agent => agent.id === agentId)?.name ?? "Terminal";
    setPendingSessions((items) => items.some((item) => item.id === pendingId)
      ? items.map((item) => item.id === pendingId ? { ...item, status: "creating", error: undefined } : item)
      : [...items, { id: pendingId, workspaceId: workspace.id, kind, name, terminalPresetId, agentId, status: "creating" }]);
    setActiveSession(workspace.id, pendingId);
    try {
      const result = await window.desktop.createSession({ workspaceId: workspace.id, kind, terminalPresetId, agentId });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      setPendingSessions((items) => items.filter((item) => item.id !== pendingId));
      setActiveSession(workspace.id, result.session.id);
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setPendingSessions((items) => items.map((item) => item.id === pendingId ? { ...item, status: "failed", error: message } : item));
      setActiveSession(workspace.id, pendingId);
      toast.error(message);
    }
    finally { creatingRef.current = false; setCreating(false); }
  }, [verifiedAgents, client, setActiveSession, workspace.id, device?.terminalPresets, canStart]);
  const close = useCallback(async (tabId: string, confirmed = false): Promise<void> => {
    const tab = tabs.find((item) => item.id === tabId);
    if (!tab) { closePending(tabId); return; }
    try {
      if ("url" in tab) await window.desktop.closeBrowser(tab.id);
      else if ("pluginId" in tab) await window.desktop.plugins.closePage(tab.id, true);
      else {
        const inspection = await window.desktop.killSession(tab.id, confirmed);
        if (inspection) setTerminalCloseRequest({ session: tab, inspection });
      }
    }
    catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      toast.error(message);
    }
  }, [tabs, closePending]);
  useEffect(() => {
    if (!shortcutsEnabled) return;
    return window.desktop.onMenuAction(action => {
      if (document.querySelector(".dialog-overlay")) return;
      if (action === "new-terminal") void create("shell");
      if (action === "close-tab" && active) void close(active.id);
    });
  }, [shortcutsEnabled, active?.id, create, close]);
  const resume = useCallback(async (sessionId: string): Promise<void> => {
    if (!canStart) { toast.error("Continue or reopen this work thread before resuming a terminal."); return; }
    if (resumingRef.current) return;
    resumingRef.current = true;
    setResumingId(sessionId);
    try { await window.desktop.resumeSession(sessionId); }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
    finally { resumingRef.current = false; setResumingId(null); }
  }, [canStart]);
  useEffect(() => {
    const entering = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (!entering || !canStart) return;
    const session = sessions.find((item) => item.id === active?.id);
    // Retry once per workspace visit, never in a loop after an exit or restore failure.
    if (session?.status === "exited" || session?.status === "restore-failed") void resume(session.id);
  }, [visible, active?.id, sessions, resume, canStart]);
  const beginRename = (session: Session): void => {
    setEditingId(session.id);
    setDraftName(session.name);
  };
  const saveRename = async (): Promise<void> => {
    if (!editingId) return;
    const name = draftName.trim();
    setEditingId(null);
    try { await window.desktop.renameSession({ id: editingId, name }); }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  };
  const reorder = async (targetId: string): Promise<void> => {
    if (!draggingId || draggingId === targetId) return;
    const ids = tabs.map((session) => session.id);
    const from = ids.indexOf(draggingId);
    const to = ids.indexOf(targetId);
    if (from < 0 || to < 0) return;
    const [moved] = ids.splice(from, 1);
    if (!moved) return;
    ids.splice(to, 0, moved);
    try { await window.desktop.reorderWorkspaceTabs({ workspaceId: workspace.id, tabIds: ids }); }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  };
  const openPlugin = async (pluginId: string) => {
    setCreateMenu(false);
    const existing = pluginTabs.find(tab => tab.pluginId === pluginId);
    if (existing) { setActiveSession(workspace.id, existing.id); return; }
    const plugin = plugins.data?.find(item => item.manifest.id === pluginId);
    if (!plugin) return;
    try {
      const result = await window.desktop.plugins.openPage({ pluginId, revision: plugin.revision, workspaceId: workspace.id });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      if (result.tab) setActiveSession(workspace.id, result.tab.id);
    } catch (cause) { toast.error(cause instanceof Error ? cause.message : String(cause)); }
  };
  const createBrowser = async (): Promise<void> => {
    setCreateMenu(false);
    try {
      const tab = await window.desktop.createBrowser({ workspaceId: workspace.id });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      setActiveSession(workspace.id, tab.id);
    } catch (error) { toast.error(String(error)); }
  };
  const openTerminalLink = useCallback(async (rawUrl: string): Promise<void> => {
    const url = internalTerminalLink(rawUrl);
    if (!url) {
      toast.error("Only HTTP and HTTPS links open in the internal Browser.");
      return;
    }
    try {
      const tab = await window.desktop.createBrowser({ workspaceId: workspace.id, url });
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      setActiveSession(workspace.id, tab.id);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }, [client, setActiveSession, workspace.id]);
  return (
    <section className="terminal-pane">
      <div className="terminal-tabs no-drag">
        <div className="terminal-tab-scroll">{tabs.map((session, index) => "pluginId" in session ?
          <div key={session.id} role="button" tabIndex={0} draggable className={`terminal-tab ${active?.id === session.id ? "active" : ""}`}
            title={isFilePreviewTab(session) ? session.path : undefined}
            onClick={() => setActiveSession(workspace.id, session.id)}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") setActiveSession(workspace.id, session.id); }}
            onDragStart={() => setDraggingId(session.id)} onDragEnd={() => setDraggingId(null)}
            onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void reorder(session.id); }}>
            {isFilePreviewTab(session)
              ? <><FileText size={13} /><span>{session.path.split("/").at(-1)}</span></>
              : <><Puzzle size={13} /><span>{plugins.data?.find(item => item.manifest.id === session.pluginId)?.manifest.name ?? session.pluginId}</span></>}
            {shortcutHint(index)}
            {active?.id === session.id && <button type="button" className="tab-close" aria-label={isFilePreviewTab(session) ? "Close file preview" : "Close plugin tab"} onClick={event => { event.stopPropagation(); void close(session.id); }}><X size={12} /></button>}
          </div> : "url" in session ? <div key={session.id} role="button" tabIndex={0} draggable className={`terminal-tab ${active?.id === session.id ? "active" : ""}`} onDragStart={(event) => { setDraggingId(session.id); event.dataTransfer.effectAllowed = "move"; }} onDragOver={(event) => { if (draggingId) event.preventDefault(); }} onDrop={() => void reorder(session.id)} onDragEnd={() => setDraggingId(null)} onClick={() => setActiveSession(workspace.id, session.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setActiveSession(workspace.id, session.id); }} title={session.url || "Browser"}><Globe size={13} /><span>{session.title}</span>{shortcutHint(index)}{active?.id === session.id && <button type="button" className="tab-close" title="Close browser" onClick={(event) => { event.stopPropagation(); void close(session.id); }}><X size={12} /></button>}</div> : <div key={session.id} role="button" tabIndex={0} draggable className={`terminal-tab ${active?.id === session.id ? "active" : ""} ${session.resultUnread ? "unread" : ""}`} onDragStart={(event) => { setDraggingId(session.id); event.dataTransfer.effectAllowed = "move"; }} onDragOver={(event) => { if (draggingId) event.preventDefault(); }} onDrop={() => void reorder(session.id)} onDragEnd={() => setDraggingId(null)} onClick={() => setActiveSession(workspace.id, session.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setActiveSession(workspace.id, session.id); }}>{sessionIcon()}{editingId === session.id ? <input className="terminal-tab-name-input" value={draftName} onChange={(event) => setDraftName(event.target.value)} onClick={(event) => event.stopPropagation()} onBlur={() => void saveRename()} onKeyDown={(event) => { if (event.key === "Enter") void saveRename(); if (event.key === "Escape") { setEditingId(null); setDraftName(""); } }} autoFocus maxLength={80} required /> : <span onDoubleClick={(event) => { event.stopPropagation(); beginRename(session); }}>{session.name}</span>}{shortcutHint(index)}<i title={session.activityStatus === "unknown" ? "Connected · activity unavailable" : undefined} className={session.status === "running" ? session.activityStatus ?? "running" : session.status} />{active?.id === session.id && <button type="button" className="tab-close" title="Close terminal" onClick={(event) => { event.stopPropagation(); void close(session.id); }}><X size={12} /></button>}</div>)}{pendingForWorkspace.map((pending, index) => <div key={pending.id} role="button" tabIndex={0} className={`terminal-tab pending ${active?.id === pending.id ? "active" : ""}`} onClick={() => setActiveSession(workspace.id, pending.id)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") setActiveSession(workspace.id, pending.id); }}>{sessionIcon()}<span>{pending.name}</span>{shortcutHint(tabs.length + index)}<i className={pending.status} />{active?.id === pending.id && <button type="button" className="tab-close" title="Close terminal" onClick={(event) => { event.stopPropagation(); closePending(pending.id); }}><X size={12} /></button>}</div>)}</div>
        <div ref={createMenuAnchor} className="terminal-add-menu">
          <button className="icon-button terminal-add" disabled={creating || !canStart} onClick={() => setCreateMenu(!createMenu)} title={canStart ? "New tab" : "Continue this work thread before opening new tabs"} aria-label="New tab"><Plus size={15} /></button>
          {createMenu && <div className="terminal-kind-menu">{agentRows.some(row => row.status === "Checking…") && <button disabled>Checking agents…</button>}{verifiedAgents.map(agent => <button key={agent.id} disabled={creating} onClick={() => void create("shell", undefined, undefined, agent.id)}><TerminalSquare size={14} /><span>{agent.name}</span></button>)}{plugins.data?.filter(item => item.enabled && item.manifest.apiVersion === 2 && item.manifest.display === "tab")
            .map(({ manifest }) => <button key={manifest.id} onClick={() => void openPlugin(manifest.id)}><Puzzle size={14} /><span>{manifest.name}</span></button>)}<button onClick={() => void createBrowser()}><Globe size={14} /> Browser</button><button disabled={creating} onClick={() => void create("shell")}><TerminalSquare size={14} /> Terminal</button><div className="context-menu-separator" />{terminalPresets.map((preset) => <button key={preset.id} disabled={creating} title={preset.path} onClick={() => void create("shell", undefined, preset.id)}><TerminalSquare size={14} /><span>{preset.name}</span></button>)}<button disabled={creating || !device} onClick={() => { setCreateMenu(false); setCustomDialog(true); }}><Plus size={14} /> Custom…</button></div>}
        </div>
        {hasDocument && <button className={`icon-button workspace-document-toggle ${documentCollapsed ? "" : "active"}`} title={documentCollapsed ? "Show Doc" : "Hide Doc"} aria-label={documentCollapsed ? "Show Doc" : "Hide Doc"} aria-expanded={!documentCollapsed} aria-controls="workspace-document-drawer" onClick={() => useWorkbenchStore.getState().setWorkspaceDocumentCollapsed(!documentCollapsed)}><PanelRight size={15} /></button>}
      </div>
      <div className="terminal-stage">
        {visible && active && "pluginId" in active && (
          isFilePreviewTab(active) && previewEnabled
            ? <FilePreviewPane key={active.id} tab={active} workspace={workspace} shortcutsEnabled={shortcutsEnabled} />
            : <PluginPage key={active.id} tab={active} workspace={workspace}
                plugin={plugins.data?.find(item => item.manifest.id === active.pluginId)} />
        )}
        {visible && active && "url" in active && <BrowserPane key={active.id} tab={active} shortcutsEnabled={shortcutsEnabled} />}
        {tabs.length + pendingForWorkspace.length > 0 ? <>{sessions.map((session) => <TerminalView key={session.id} session={session} onContext={text => setContext({ source: session, text })} onRemember={workThread && workThread.status !== "finished" ? text => setMemory({threadId:workThread.id,text}) : undefined} onOpenLink={openTerminalLink} active={visible && active?.id === session.id} resuming={resumingId === session.id} onResume={() => void resume(session.id)} onCreate={(kind) => void create(kind)} />)}{pendingForWorkspace.map((pending) => <PendingTerminalView key={pending.id} pending={pending} active={visible && active?.id === pending.id} onRetry={() => void create(pending.kind, pending.id, pending.terminalPresetId, pending.agentId)} onClose={() => closePending(pending.id)} />)}</> : <div className="terminal-empty"><TerminalSquare size={30} /><h3>No terminal sessions</h3><div className="terminal-empty-actions"><button className="button primary" disabled={creating} onClick={() => void create("shell")}><Plus size={14} /> {creating ? "Creating…" : "Terminal"}</button></div></div>}</div>
      {memory && workThread?.id === memory.threadId && <MemoryDialog thread={workThread} workspace={workspace} text={memory.text} onClose={() => setMemory(undefined)} />}
      {context && <ContextDialog snapshot={snapshot} workspace={workspace} {...context} onClose={() => setContext(undefined)} />}
      {customDialog && device && <CustomTerminalDialog device={device} onClose={() => setCustomDialog(false)} />}
      {terminalCloseRequest && <Modal open title={terminalCloseRequest.inspection.running.length ? "Stop and close terminal?" : "Close unchecked terminal?"} busy={closingTerminal} onClose={() => setTerminalCloseRequest(null)} onSubmit={event => {
        event.preventDefault();
        if (closingTerminal) return;
        setClosingTerminal(true);
        void close(terminalCloseRequest.session.id, true).finally(() => {
          setTerminalCloseRequest(null);
          setClosingTerminal(false);
        });
      }} submitLabel="Close Terminal">
        {terminalCloseRequest.inspection.running.map(item => <strong className="terminal-warning" key={item} title={item}>{item}</strong>)}
        {terminalCloseRequest.inspection.unchecked.map(item => <div className="terminal-warning" key={item} title={item}>Could not check activity · {item}</div>)}
      </Modal>}
    </section>
  );
}
