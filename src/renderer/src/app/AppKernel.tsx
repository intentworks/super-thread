import { WindowsStartup } from "../features/workspace/components/DeviceInitializationDialog";
import { QueryClient, QueryClientProvider, useQueryClient } from "@tanstack/react-query";
import type { QuitPrompt } from "@/shared/contract";
import { Modal } from "../features/workspace/components/Modal";
import { Component, useState, type ErrorInfo, type ReactNode, useEffect } from "react";
import { Toaster, toast } from "sonner";
import { WorkspaceApp } from "../features/workspace/WorkspaceApp";

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: 1 } } });

class EmergencyErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error): { error: Error } { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo): void { console.error(error, info); }
  render(): ReactNode {
    if (!this.state.error) return this.props.children;
    return (
      <main className="error-screen">
        <div className="drag error-drag" />
        <section>
          <h1>Could not open SuperThread</h1>
          <p className="selectable">{this.state.error.message}</p>
          <button className="button primary no-drag" onClick={() => location.reload()}>Reload</button>
        </section>
      </main>
    );
  }
}

function QuitDialog(): ReactNode {
  const [prompt, setPrompt] = useState<QuitPrompt>();
  useEffect(() => window.desktop.onQuitPrompt(setPrompt), []);
  if (!prompt) return null;
  const answer = (confirmed: boolean) => {
    setPrompt(undefined);
    void window.desktop.decideQuit(prompt.id, confirmed);
  };
  const rows = (items: string[]) => items.map((item, index) =>
    <div key={index} className="terminal-warning" title={item}>{item}</div>);
  return <Modal open stacked title="Quit Super Thread?" description="Quitting stops all terminal sessions."
    onClose={() => answer(false)} onSubmit={event => { event.preventDefault(); answer(true); }} submitLabel="Quit Super Thread">
    {prompt.running.length > 0 && <section className="quit-list"><strong>Running terminals ({prompt.running.length})</strong>{rows(prompt.running)}</section>}
    {prompt.unchecked.length > 0 && <section className="quit-list"><strong>Could not check ({prompt.unchecked.length})</strong>{rows(prompt.unchecked)}</section>}
  </Modal>;
}

function BridgeEvents(): null {
  const client = useQueryClient();
  useEffect(() => window.desktop.plugins.onChanged(() => { void client.invalidateQueries({ queryKey: ["agents"] }); void client.invalidateQueries({ queryKey: ["plugins"] }); }), [client]);
  useEffect(() => window.desktop.onDataChanged(() => { void client.invalidateQueries({ queryKey: ["snapshot"] }); }), [client]);
  useEffect(() => window.desktop.onTunnelsChanged(() => { void client.invalidateQueries({ queryKey: ["tunnel-statuses"] }); }), [client]);
  useEffect(() => {
    const handle = (event: PromiseRejectionEvent): void => { toast.error(event.reason?.message || "Unexpected error"); };
    window.addEventListener("unhandledrejection", handle);
    return () => window.removeEventListener("unhandledrejection", handle);
  }, []);
  return null;
}

export function AppKernel(): ReactNode {
  return (
    <EmergencyErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <BridgeEvents />
        <QuitDialog />
        {window.desktop.platform === "win32" ? <WindowsStartup><WorkspaceApp /></WindowsStartup> : <WorkspaceApp />}
        <Toaster theme="dark" position="top-right" richColors closeButton />
      </QueryClientProvider>
    </EmergencyErrorBoundary>
  );
}
