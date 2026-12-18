import { ArrowLeft, ArrowRight, Globe, LoaderCircle, RotateCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { BrowserDownloads } from "./BrowserDownloads";
import { useNativePaneLayout } from "../use-native-pane-layout";
import type { BrowserState, BrowserTab } from "@/shared/domain";

const browserSurface = {
  layout: (input: Parameters<typeof window.desktop.browserLayout>[0]) => window.desktop.browserLayout(input),
  capture: (id: string) => window.desktop.browserSnapshot(id)
};

export function BrowserPane({ tab, shortcutsEnabled }: { tab: BrowserTab; shortcutsEnabled: boolean }): React.ReactNode {
  const [address, setAddress] = useState(tab.url);
  const [state, setState] = useState<BrowserState>({ id: tab.id, loading: false, canGoBack: false, canGoForward: false });
  const [error, setError] = useState("");
  const host = useNativePaneLayout(tab.id, !!tab.url && !state.error && !error, browserSurface, setError);
  useEffect(() => { setAddress(tab.url); }, [tab.id, tab.url]);
  useEffect(() => {
    let disposed = false;
    const unsubscribe = window.desktop.onBrowserStateChanged((next) => { if (next.id === tab.id) setState(next); });
    void window.desktop.browserStates().then((states) => {
      if (!disposed) setState(states.find((item) => item.id === tab.id) ?? { id: tab.id, loading: false, canGoBack: false, canGoForward: false });
    });
    return () => { disposed = true; unsubscribe(); };
  }, [tab.id]);
  const command = useCallback(async (command: "back" | "forward" | "reload"): Promise<void> => {
    setError("");
    try { await window.desktop.browserCommand({ id: tab.id, command }); }
    catch (cause) { setError(String(cause)); }
  }, [tab.id]);
  useEffect(() => {
    if (!shortcutsEnabled || !tab.url) return;
    return window.desktop.onMenuAction((action) => { if (action === "reload-tab" && !document.querySelector(".dialog-overlay")) void command("reload"); });
  }, [shortcutsEnabled, tab.url, command]);
  return <div className="browser-pane no-drag">
    <form className="browser-toolbar no-drag" onSubmit={async (event) => {
      event.preventDefault(); setError("");
      try { await window.desktop.navigateBrowser({ id: tab.id, url: address }); }
      catch (cause) { setError(String(cause)); }
    }}>
      <button type="button" className="icon-button" aria-label="Back" disabled={!state.canGoBack} onClick={() => void command("back")}><ArrowLeft size={15} /></button>
      <button type="button" className="icon-button" aria-label="Forward" disabled={!state.canGoForward} onClick={() => void command("forward")}><ArrowRight size={15} /></button>
      <button type="button" className="icon-button" aria-label="Reload" disabled={!tab.url} onClick={() => void command("reload")}>{state.loading ? <LoaderCircle size={15} className="spinning" /> : <RotateCw size={15} />}</button>
      <input aria-label="Browser address" placeholder="Enter a URL or localhost:3000" value={address} onChange={(event) => setAddress(event.target.value)} onFocus={(event) => event.target.select()} spellCheck={false} />
      <button className="button" type="submit">Go</button>
    </form>
    <BrowserDownloads />
    <div className="browser-content" ref={host}>
      {(state.error || error) ? <div className="browser-message" role="alert"><Globe size={28} /><h3>Page unavailable</h3><p className="selectable">{error || state.error}</p><button className="button" onClick={() => void command("reload")}>Retry</button></div> : !tab.url && <div className="browser-message"><Globe size={28} /><h3>Browse in this workspace</h3><p>Enter an address above. Localhost refers to this Mac, including in remote workspaces.</p></div>}
    </div>
  </div>;
}
