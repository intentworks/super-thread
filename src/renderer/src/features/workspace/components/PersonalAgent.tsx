import { useCallback, useEffect, useRef, useState } from "react";
import { Sparkles, X } from "lucide-react";
import type { AssistantInput, AssistantView, GenerationDetails, Memory } from "@/shared/assistant";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { chatDateLabel } from "../agent-chat-dates";
import { Modal } from "./Modal";
import { TipPanel, notifyFeedback } from "./TipFeedback";
import "./personal-agent.css";
const request = (input: AssistantInput) => window.desktop.assistant(input);
type Props = { thread: WorkThread; snapshot: AppSnapshot };
export function useReminder(id: string) {
  const [data, set] = useState<AssistantView>();
  useEffect(() => {
    let active = true;
    request({ action: "thread", id, operation: "inspect" })
      .then((v) => {
        if (active) set(v);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [id]);
  return { data, set, id };
}
type Notice = ReturnType<typeof useReminder>;
export function Reminder({
  reminder: r,
  open,
}: {
  reminder: Notice;
  open: () => void;
}) {
  const { id, data } = r;
  useEffect(() => {
    if (data?.show)
      void request({ action: "thread", id, operation: "shown" }).catch(
        () => {},
      );
  }, [id, data?.show]);
  if (!data?.show) return null;
  return (
    <div className="brief-notice no-drag">
      <Sparkles size={14} />
      <button type="button" onClick={open}>
        Review {data.day} &amp; see next steps →
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() =>
          void request({ action: "thread", id, operation: "dismiss" }).then(
            () => r.set({ ...data, unread: false, show: false }),
          )
        }
      >
        <X size={14} />
      </button>
    </div>
  );
}
export function WorkspaceReminder(props: Props) {
  const settingsOpen = useWorkbenchStore((s) => s.settingsOpen);
  const r = useReminder(props.thread.id),
    [open, set] = useState(false);
  return (
    <>
      {!open && <Reminder reminder={r} open={() => set(true)} />}
      {open && !settingsOpen && (
        <Modal
          open
          title="Personal Agent"
          description={props.thread.name}
          onClose={() => set(false)}
          footer={false}
        >
          <Briefing key={props.thread.id} {...props} reminder={r} />
        </Modal>
      )}
    </>
  );
}
function Source({
  m,
  snapshot,
  open,
}: {
  m: Memory;
  snapshot: AppSnapshot;
  open?: () => void;
}) {
  const thread = snapshot.workThreads.find((t) => t.id === m.source);
  return (
    <small>
      {m.scope === "project"
        ? (snapshot.projects.find((p) => p.id === m.project)?.name ?? "Project")
        : m.scope === "thread"
          ? "Thread"
          : "Personal"}{" "}
      {m.goal &&
        (m.goal.kind === "question" ? "· Open question " : "· Intention ")}
      {!m.manual && m.evidence?.length
        ? "· " + [...new Set(m.evidence.map((e) => e.kind))].join(", ") + " "
        : ""}
      · {new Date(m.updated).toLocaleDateString()} ·{" "}
      <button
        type="button"
        disabled={!thread}
        onClick={
          open ??
          (() => useWorkbenchStore.getState().setWorkThreadFilter(m.source))
        }
      >
        {thread?.name ?? "Unavailable"}
      </button>
    </small>
  );
}
function GenerationDialog({ details, threadName }: { details?: GenerationDetails; threadName: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={trigger} type="button" className="button" onClick={() => setOpen(true)}>Generation details</button>
      {open && (
        <Modal open stacked title="Generation details" description={threadName} onClose={() => setOpen(false)}
          onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }} footer={false}>
          {details ? (
            <div className="generation-details selectable">
              <p>{new Date(details.startedAt).toLocaleString()}</p>
              <h3>Developer instructions</h3><pre>{details.instructions}</pre>
              <h3>Prompt</h3><pre>{details.prompt}</pre>
              <h3>Input records</h3><pre>{JSON.stringify(JSON.parse(details.records), null, 2)}</pre>
              <h3>Working preferences</h3><pre>{JSON.stringify(JSON.parse(details.preferences), null, 2)}</pre>
              {details.reply !== undefined && <><h3>Model response</h3><pre>{details.reply}</pre></>}
              <h3>Outcome</h3>
              {details.error ? <pre>{details.error}</pre> : <p>Suggestions published: {details.published}</p>}
            </div>
          ) : <p>This review was saved before generation details were recorded.</p>}
        </Modal>
      )}
    </>
  );
}
export function Briefing({
  thread,
  snapshot,
  reminder: r,
  onSource,
}: Props & { reminder: Notice; onSource?: (kind?: string) => void }) {
  const [view, set] = useState<AssistantView>(),
    [error, fail] = useState(""),
    [load, reload] = useState<"open" | "generate">("open"),
    [retry, again] = useState(0);
  function refresh(mode: typeof load) {
    reload(mode);
    again((n) => n + 1);
  }
  useEffect(() => {
    let active = true;
    fail("");
    set(undefined);
    request(load === "generate"
      ? { action: "thread", id: thread.id, operation: "view" }
      : { action: "thread", id: thread.id, operation: "sync", opening: true })
      .then((v) => {
        if (active) {
          set(v);
          r.set({ ...v, show: false, unread: false });
        }
      })
      .catch((e) => {
        if (!active) return;
        fail(String(e));
        // Feedback remains available even when the provider is offline.
        void request({ action: "thread", id: thread.id, operation: "sync" })
          .then((v) => {
            if (active) set(v);
          })
          .catch(() => {});
      });
    return () => {
      active = false;
    };
  }, [thread.id, retry, load]);
  // While disabled there is no TipPanel listening for preference changes.
  useEffect(() => {
    if (view?.enabled !== false) return;
    return useWorkbenchStore.subscribe((current, previous) => {
      if (previous.settingsOpen && !current.settingsOpen) refresh("open");
    });
  }, [view?.enabled]);
  const update = useCallback(
    (next: AssistantView) =>
      set((previous) => ({
        ...next,
        day: previous?.day,
        followUp:
          previous?.followUp &&
          next.feedback?.some(
            (f) => f.tipId === previous.followUp && f.response === "accepted",
          )
            ? previous.followUp
            : undefined,
      })),
    [],
  );
  const b = view?.brief;
  return (
    <section className="memory-scroll selectable no-drag">
      <div className="memory-body">
        {view?.enabled === false ? (
          <button
            type="button"
            className="button"
            onClick={() => useWorkbenchStore.getState().showPersonalAgent()}
          >
            Set up Personal Agent
          </button>
        ) : (
          <>
            <h2>Last progress{view?.day ? " · " + view.day : ""}</h2>
            {b ? (
              <p>{b.progress}</p>
            ) : (
              (r.data?.summary ?? []).map((s, i) => <p key={i}>{s}</p>)
            )}
            {error ? (
              <>
                <p role="alert">{error}</p>
                <button
                  type="button"
                  className="button"
                  onClick={() => refresh(load)}
                >
                  Retry
                </button>
              </>
            ) : null}
            {!view ? (
              !error && <p role="status">{load === "generate" ? "Generating suggestions…" : "Loading review…"}</p>
            ) : (
              <>
                {!b && !error && (
                  <>
                    <p>No saved review for the current context.</p>
                    <button type="button" className="button" onClick={() => refresh("generate")}>
                      Generate suggestions
                    </button>
                  </>
                )}
                {b && <p className="muted">Saved review · reused until the context changes</p>}
                {(b || view.generation) && <GenerationDialog details={view.generation} threadName={thread.name} />}
                <TipPanel
                  key={thread.id}
                  view={view}
                  update={update}
                  thread={thread}
                  onSource={onSource}
                  refresh={() => refresh("open")}
                />
                {!!b?.related.length && <h2>Related memories</h2>}
                {b?.related.map((m) => (
                  <article key={m.id}>
                    <p>{m.text}</p>
                    <Source
                      m={m}
                      snapshot={snapshot}
                      open={
                        onSource && m.source === thread.id
                          ? () =>
                              onSource(
                                m.manual ? undefined : m.evidence?.[0]?.kind,
                              )
                          : undefined
                      }
                    />
                  </article>
                ))}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
export function PersonalAgentSettings({ snapshot, selectedMemory }: { snapshot: AppSnapshot; selectedMemory?: string }) {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [clearing, confirmClear] = useState(false);
  const [v, set] = useState<AssistantView>(),
    [error, fail] = useState(""),
    [query, search] = useState(""),
    [scope, filter] = useState("all"),
    [edit, select] = useState<Memory>(),
    [text, type] = useState("");
  const run = async (input: AssistantInput) => {
    try {
      fail("");
      set(await request(input));
      if (input.action === "change") select(undefined);
      if (input.action === "clearFeedback") confirmClear(false);
      if (["change", "settings", "clearFeedback"].includes(input.action))
        notifyFeedback();
    } catch (e) {
      fail(String(e));
    }
  };
  useEffect(() => {
    void run({ action: "status" });
  }, []);
  useEffect(() => {
    if (v?.busy && !v.history) {
      const timer = setTimeout(() => void run({ action: "status" }), 2000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [v]);
  const [opened, markOpened] = useState<string>();
  useEffect(() => {
    if (!selectedMemory || opened === selectedMemory || !v?.items) return;
    const entry = v.items.find((m) => m.id === selectedMemory);
    markOpened(selectedMemory);
    if (entry) {
      setLibraryOpen(true);
      filter(entry.inactive ? "inactive" : "all");
      search(entry.text);
      select(entry);
      type(entry.text);
    } else fail("This memory is no longer available.");
  }, [selectedMemory, opened, v?.items]);
  const items = (v?.items ?? [])
    .filter(
      (m) =>
        (scope === "inactive"
          ? m.inactive
          : !m.inactive && (scope === "all" || scope === m.scope)) &&
        m.text.toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) => b.updated.localeCompare(a.updated));
  return (
    <section className="agent-settings selectable">
      <header>
        <h3>{v?.history ? "Chat history · Read only" : "Memory"}</h3>
        <button className="button" onClick={() => void run({ action: v?.history ? "status" : "history" })}>
          {v?.history ? "Memory" : "Chat history"}
        </button>
      </header>
      <div className="memory-body">
        {!v && !error ? <p role="status">Loading…</p> : <>
          {error && <p role="alert">{error}</p>}
          {v?.history ? (
            <>
              {!v.history.length && <p>No saved chats.</p>}
              {v.history.map((c, i) => (
                <details key={i}>
                  <summary>
                    {c.title} ·{" "}
                    {v.language === "zh"
                      ? chatDateLabel(c.updated, new Date())
                      : new Date(c.updated).toLocaleDateString()}
                  </summary>
                  {c.turns.map((t, j) => (
                    <article key={j}>
                      <strong>{t.question}</strong>
                      <p>{t.answer}</p>
                      {t.plan?.threads.map((p) => (
                        <p key={p.key}>
                          {p.name}
                          {"\n"}
                          {p.content}
                        </p>
                      ))}
                      {t.threadChange && (
                        <p>{JSON.stringify(t.threadChange, null, 2)}</p>
                      )}
                    </article>
                  ))}
                </details>
              ))}
            </>
          ) : (
            v && (
              <>
                <small>
                  {v.busy
                    ? "Updating memory…"
                    : v.enabled
                      ? "Last update · " + (v.last ?? "Pending")
                      : "Background analysis is off"}
                </small>
                {v.error && <p role="alert">{v.error}</p>}
                <details key={String(v.enabled)} open={!v.enabled}>
                  <summary>Working preferences</summary>
                  <p>
                    At midnight in the configured time zone or on restart, Codex processes changes to
                    saved thread documents, todos, commit summaries, archives,
                    outcomes and session metadata. Initial setup includes past
                    threads. This uses your Codex allowance. Linked local and
                    SSH Codex sessions can retrieve relevant memories.
                  </p>
                  <form
                    className="memory-body"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const f = new FormData(e.currentTarget);
                      void run({
                        action: "settings",
                        enabled: f.has("enabled"),
                        text: String(f.get("text")),
                        language: f.get("language") === "zh" ? "zh" : "en",
                      });
                    }}
                  >
                    <label>
                      <input
                        name="enabled"
                        type="checkbox"
                        defaultChecked={v.enabled}
                      />{" "}
                      Enable Personal Agent
                    </label>
                    <label>
                      Response language{" "}
                      <select name="language" defaultValue={v.language}>
                        <option value="en">English</option>
                        <option value="zh">中文</option>
                      </select>
                    </label>
                    <textarea
                      name="text"
                      aria-label="Working preferences"
                      defaultValue={v.text}
                      maxLength={8000}
                      placeholder="Working preferences"
                    />
                    <div>
                      <button className="button primary">
                        Save preferences
                      </button>
                    </div>
                  </form>
                  {clearing ? (
                    <div>
                      <p>
                        Clear all suggestion feedback, including hidden targets
                        and reminders? Your Todos and memories will stay
                        unchanged.
                      </p>
                      <div className="tip-actions">
                        <button
                          type="button"
                          onClick={() => confirmClear(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => void run({ action: "clearFeedback" })}
                        >
                          Clear feedback
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      className="button"
                      type="button"
                      onClick={() => confirmClear(true)}
                    >
                      Clear suggestion feedback…
                    </button>
                  )}
                </details>
                {v.enabled && (
                  <div>
                    <button
                      className="button"
                      disabled={v.busy}
                      onClick={() => void run({ action: "retry" })}
                    >
                      Update memory
                    </button>
                  </div>
                )}
                <section className="memory-library">
                  <button
                    type="button"
                    className="memory-library-toggle"
                    aria-expanded={libraryOpen}
                    aria-controls="saved-memory-list"
                    onClick={() => setLibraryOpen(!libraryOpen)}
                  >
                    <span aria-hidden="true">{libraryOpen ? "▾" : "▸"}</span>
                    Saved memories
                    <small>{(v.items ?? []).filter((m) => !m.inactive).length} active</small>
                  </button>
                  <div id="saved-memory-list" hidden={!libraryOpen}>
                    <div className="memory-search">
                      <input
                        type="search"
                        placeholder="Search memories"
                        aria-label="Search memories"
                        value={query}
                        onChange={(e) => search(e.target.value)}
                      />
                      <select
                        aria-label="Scope"
                        value={scope}
                        onChange={(e) => filter(e.target.value)}
                      >
                        {["all", "personal", "project", "thread", "inactive"].map(
                          (s) => (
                            <option key={s}>{s}</option>
                          ),
                        )}
                      </select>
                    </div>
                    {!items.length && <p>{query || scope !== "all" ? "No memories match these filters." : "No active memories yet."}</p>}
                    {items.map((m) => (
                      <article key={m.id}>
                        <Source m={m} snapshot={snapshot} open={() => {
                          const store = useWorkbenchStore.getState();
                          store.setWorkThreadFilter(m.source);
                          store.closeSettings();
                        }} />
                        {edit?.id === m.id ? (
                          <>
                            <textarea
                              autoFocus
                              aria-label="Memory"
                              maxLength={1500}
                              value={text}
                              onChange={(e) => type(e.target.value)}
                            />
                            <button
                              className="button"
                              disabled={!text.trim()}
                              onClick={() =>
                                void run({
                                  action: "change",
                                  operation: "edit",
                                  id: m.id,
                                  text,
                                })
                              }
                            >
                              Save
                            </button>{" "}
                            <button
                              className="button"
                              onClick={() => select(undefined)}
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <>
                            <p>{m.text}</p>
                            <button
                              className="button"
                              onClick={() =>
                                m.inactive
                                  ? void run({
                                      action: "change",
                                      operation: "restore",
                                      id: m.id,
                                    })
                                  : (select(m), type(m.text))
                              }
                            >
                              {m.inactive ? "Restore" : "Edit"}
                            </button>{" "}
                            <button
                              className="button"
                              onClick={() =>
                                void run({
                                  action: "change",
                                  operation: "forget",
                                  id: m.id,
                                })
                              }
                            >
                              Forget
                            </button>
                          </>
                        )}
                      </article>
                    ))}
                  </div>
                </section>
              </>
            )
          )}
        </>}
      </div>
    </section>
  );
}
