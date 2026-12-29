import { PersonalAgentSettings } from "./PersonalAgent";
import { ExtractionHistory } from "./ExtractionHistory";
import { ServerSettings } from "./ServerSettings";
import { PluginSettings } from "../../plugins/PluginSettings";
import { AgentSettings } from "../../plugins/AgentSettings";
import { useOnboardingStore } from "../../../state/onboarding-store";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, Sparkles, History, Server, Bot, Bell, Check, CircleHelp, GitFork, Puzzle, SlidersHorizontal } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AppSnapshot } from "@/shared/domain";
import { defaultAppSettings, MAX_WORK_THREAD_DOCUMENT_LENGTH } from "@/shared/app-settings";
import { appSettingsSchema } from "@/shared/contract";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { Field } from "./Modal";
import { GitHostingSettings } from "./GitHostingConnections";

const sections = [
  { id: "work-threads", title: "Work threads", description: "Define new work threads and choose when to revisit longer-running work.", icon: SlidersHorizontal },
  { id: "server", title: "Data & Server", description: "Choose where to store work and run Personal Agent.", icon: Server },
  { id: "personal-agent", title: "Personal Agent", description: "Manage working preferences, saved memories and chat history.", icon: Sparkles },
  { id: "memory-history", title: "Memory extraction", description: "Inspect the latest 30 extraction runs, their model inputs and saved memories.", icon: History },
  { id: "code-hosting", title: "Code hosting", description: "Manage connections to GitHub and GitLab on this Mac.", icon: GitFork },
  { id: "plugins", title: "Plugins", description: "Add local tools to the Workspace actions menu on this Mac.", icon: Puzzle },
  { id: "agents", title: "Agents", description: "Install and configure Agent terminals for your Workspaces.", icon: Bot },
  { id: "getting-started", title: "Getting started", description: "Connect a device, add a project, and create your first workspace.", icon: CircleHelp }
] as const;
type SettingsSection = typeof sections[number]["id"];

export function SettingsPage({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const { settings, devices } = snapshot;
  const agent = useWorkbenchStore((state) => state.personalAgentSettings);
  const closeSettings = useWorkbenchStore((state) => state.closeSettings);
  const [section, setSection] = useState<SettingsSection>(agent ? "personal-agent" : "work-threads");
  const current = sections.find((item) => item.id === section)!;
  const heading = useRef<HTMLHeadingElement>(null);
  const scrollArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      scrollArea.current?.scrollTo(0, 0);
      heading.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [section]);
  const client = useQueryClient();
  const [template, setTemplate] = useState(settings.workThreadTemplate);
  const [reminder, setReminder] = useState(String(settings.workThreadReminderDays));
  const [strongReminder, setStrongReminder] = useState(String(settings.workThreadStrongReminderDays));
  const [confirmPlanPrevious, setConfirmPlanPrevious] = useState(() => useWorkbenchStore.getState().confirmPauseOnPlanPrevious);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const parsed = appSettingsSchema.safeParse({ workThreadTemplate: template, workThreadReminderDays: Number(reminder), workThreadStrongReminderDays: Number(strongReminder) });
  const reminderValid = Number.isInteger(Number(reminder)) && Number(reminder) >= 1;
  const strongReminderValid = Number.isInteger(Number(strongReminder)) && Number(strongReminder) > Number(reminder);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!parsed.success || busy) return;
    setBusy(true); setError("");
    try {
      await window.desktop.saveSettings(parsed.data);
      useWorkbenchStore.getState().setConfirmPauseOnPlanPrevious(confirmPlanPrevious);
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.success("Settings saved");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': /, "") : String(cause));
    } finally { setBusy(false); }
  };
  return <div className="settings-page">
    <aside className="settings-sidebar">
      <div className="settings-window-titlebar drag" aria-hidden="true" />
      <div className="settings-back no-drag"><button type="button" className="button" disabled={busy} onClick={closeSettings}><ArrowLeft size={15} aria-hidden="true" /> Back</button></div>
      <h1>Settings</h1>
      <nav className="settings-navigation no-drag" aria-label="Settings">
        {sections.map(({ id, title, icon: Icon }) => <button key={id} type="button" aria-current={section === id ? "page" : undefined} disabled={busy} onClick={() => setSection(id)}><Icon size={16} aria-hidden="true" /><span>{title}</span>{section === id && <Check size={14} aria-hidden="true" />}</button>)}
      </nav>
    </aside>
    <main className="settings-main">
      <div className="settings-titlebar drag" aria-hidden="true" />
      <div className="settings-scroll no-drag" ref={scrollArea}>
        <div className="settings-content">
          <header className="settings-section-heading"><h2 ref={heading} tabIndex={-1}>{current.title}</h2><p>{current.description}</p></header>
          {section === "work-threads" && <form id="work-thread-settings" className="settings-form" onSubmit={(event) => void submit(event)}>
            <section className="settings-group" aria-labelledby="settings-template-title">
              <h3 id="settings-template-title">Definition template</h3>
              <Field label="Work thread template" hint="Markdown prefilled for new work threads. Existing documents keep their content.">
                <textarea className="markdown-input" value={template} disabled={busy} maxLength={MAX_WORK_THREAD_DOCUMENT_LENGTH} rows={10} onChange={(event) => setTemplate(event.target.value)} />
              </Field>
            </section>
            <section className="settings-group" aria-labelledby="settings-reminders-title">
              <h3 id="settings-reminders-title"><Bell size={16} aria-hidden="true" /> Reminders</h3>
              <div className="form-grid two">
                <Field label="First reminder (days)"><input type="number" aria-invalid={!reminderValid} min={1} step={1} value={reminder} disabled={busy} onChange={(event) => setReminder(event.target.value)} /></Field>
                <Field label="Stronger reminder (days)"><input type="number" aria-invalid={!strongReminderValid} min={Number(reminder) + 1 || 2} step={1} value={strongReminder} disabled={busy} onChange={(event) => setStrongReminder(event.target.value)} /></Field>
              </div>
              {!parsed.success && <p className="field-error" role="alert">Use positive whole days, with the stronger reminder after the first.</p>}
              <p className="settings-hint">Time accumulates while Active, including when the app is closed. Pending and Finished freeze the clock. Only Active threads show reminders.</p>
            </section>
            <section className="settings-group" aria-labelledby="settings-confirmations-title">
              <h3 id="settings-confirmations-title">Confirmations</h3>
              <label className="settings-checkbox">
                <input type="checkbox" checked={confirmPlanPrevious} disabled={busy} onChange={(event) => setConfirmPlanPrevious(event.target.checked)} />
                Confirm before Plan Previous moves an active thread to Pending
              </label>
            </section>
            {error && <p className="field-error selectable" role="alert">Could not save settings: {error}. Your changes are kept here; try saving again.</p>}
          </form>}
          {section === "personal-agent" && <PersonalAgentSettings snapshot={snapshot} selectedMemory={agent?.memoryId} />}
          {section === "memory-history" && <ExtractionHistory />}
          {section === "server" && <ServerSettings devices={devices} />}
          {section === "code-hosting" && <GitHostingSettings />}
          {section === "plugins" && <PluginSettings />}
          {section === "agents" && <AgentSettings />}
          {section === "getting-started" && <section className="settings-group"><h3>Getting Started Guide</h3><p className="settings-hint">Connect a device, add a project, and create a work thread and workspace.</p><button type="button" className="button" onClick={() => {
            const onboarding = useOnboardingStore.getState();
            if (onboarding.progress?.status !== "completed") onboarding.update({ status: "active" });
            useWorkbenchStore.getState().showOnboarding();
          }}>Open Getting Started Guide</button></section>}
        </div>
      </div>
      {section === "work-threads" && <footer className="settings-footer no-drag">
        <button type="button" className="button" disabled={busy} onClick={() => {
          const defaults = defaultAppSettings();
          setTemplate(defaults.workThreadTemplate);
          setReminder(String(defaults.workThreadReminderDays));
          setStrongReminder(String(defaults.workThreadStrongReminderDays));
          setConfirmPlanPrevious(true);
        }}>Restore Defaults</button>
        <div className="settings-save-actions"><button type="button" className="button" disabled={busy} onClick={closeSettings}>Cancel</button><button type="submit" form="work-thread-settings" className="button primary" disabled={busy || !parsed.success}>{busy ? "Saving…" : "Save Settings"}</button></div>
      </footer>}
    </main>
  </div>;
}
