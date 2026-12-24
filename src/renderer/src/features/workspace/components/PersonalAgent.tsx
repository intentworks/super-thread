import { createPortal } from "react-dom";
import { AgentRelations } from "./AgentRelations";
import { AgentPreferences } from "./AgentPreferences";
import { ChatList } from "./AgentChatList";
import { createContext, lazy, Suspense, useEffect, useRef, useState } from "react";
import { Info, Link2, MessageCircle, Plus, SlidersHorizontal, Sparkles } from "lucide-react";
import type { AgentProgress, AgentState } from "@/shared/contract";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";
import "./personal-agent.css";

const AgentMessages = lazy(() => import("./AgentMessages").then(m => ({default:m.AgentMessages})));
const PlanMarkdown = lazy(() => import("./AgentMessages").then(m => ({default:m.PlanMarkdown})));

type Request = Parameters<typeof window.desktop.personalAgent>[0];

export function AgentButton() {
  const show = useWorkbenchStore(state => state.showPersonalAgent);
  const selected = useWorkbenchStore(state => state.scope.type === "personal-agent");
  return <div className="sidebar-agent no-drag">
    <button type="button" className={selected ? "scope-row selected" : "scope-row"}
      aria-label="Personal Agent" title="Personal Agent" aria-current={selected ? "page" : undefined} onClick={() => show()}>
      <span><Sparkles size={15}/><em>Personal Agent</em></span>
    </button>
    <button type="button" className="icon-button" title="New chat" aria-label="New Personal Agent chat"
      onClick={() => show(true)}><Plus size={15}/></button>
  </div>;
}

export interface AgentTarget { node: HTMLElement; actions: HTMLElement; threadId: string }
export const AgentSlot = createContext<(target?: AgentTarget) => void>(() => {});
const disclosure = "Codex saves this conversation and receives your preferences and current thread context. It can request work summaries, todos and saved document excerpts across projects.";

export function PersonalAgentPage({ snapshot, global, target }: {
  snapshot: AppSnapshot; global: boolean; target?: AgentTarget;
}) {
  const focus = global ? undefined : target?.threadId;
  const active = global || !!target;
  const newChat = useWorkbenchStore(s => s.newAgentChatRequested);
  const collapsed = useWorkbenchStore(s => s.chatListCollapsed);
  const toggle = useWorkbenchStore(s => s.toggleChatList);
  const [state,setState] = useState<AgentState>();
  const [loaded,setLoaded] = useState<string>();
  const scope = focus ?? "";
  const drafts = useRef(new Map<string, string>());
  const composer = useRef<HTMLTextAreaElement>(null);
  const [info,setInfo] = useState(false);
  const [draft,setDraft] = useState("");
  const [relations,setRelations] = useState(false);
  const relationsButton = useRef<HTMLButtonElement>(null);
  const [preferences,setPreferences] = useState(false);
  const preferencesButton = useRef<HTMLButtonElement>(null);
  const [error,setError] = useState("");
  const [pending,setPending] = useState<Request["action"]>();
  const [includeTodos, setIncludeTodos] = useState(false);
  const [keys,setKeys] = useState<string[]>([]);
  const [partial, setPartial] = useState<AgentProgress>({answer:"", phase:"preparing"});
  const latest = state?.turns.at(-1);

  async function run(request: Request) {
    setError("");
    setPending(request.action);
    if (request.action === "send") setPartial({answer:"", phase:"preparing"});
    try {
      const scoped = request.action === "open" || request.action === "apply" || request.action === "applyThreadChange" || request.action === "send";
      const result = await window.desktop.personalAgent(scoped ? {...request, threadId:focus} : request,
        request.action === "send" ? setPartial : undefined);
      if (result.chatId !== state?.chatId) {
        const oldKey = state?.chatId;
        if (oldKey) drafts.current.set(oldKey, draft);
        setDraft(result.chatId ? drafts.current.get(result.chatId) ?? "" : "");
        setInfo(false);
        setRelations(false);
      }
      if (request.action === "delete") drafts.current.delete(request.id);
      setLoaded(scope);
      setState(result);
      if (request.action === "send") setDraft("");
      if (request.action === "send" || result.chatId !== state?.chatId) {
        setIncludeTodos(false);
        setKeys(result.turns.at(-1)?.plan?.threads.map(t => t.key) ?? []);
      }
      return true;
    } catch (e) {
      const message = String(e).split("Error: ").pop()!;
      setError(message);
      if (request.action === "open" || loaded !== scope || /CLI not found|Unrecognized Codex/.test(message)) {
        setLoaded(scope);
        setState(undefined);
      }
      return false;
    } finally { setPending(undefined); }
  }
  useEffect(() => {
    if (!active || pending) return;
    if (global && newChat) {
      useWorkbenchStore.setState({newAgentChatRequested: false});
      void run({action:"reset"});
    } else if (loaded !== scope) void run({action:"open"});
  }, [active, global, newChat, pending, loaded, scope]);
  useEffect(() => {
    if (!active || !state || loaded !== scope) return;
    if (!pending && !preferences && !relations) composer.current?.focus({preventScroll:true});
  }, [active, state, pending, loaded, scope]);

  if (!active) return null;
  const draftTitle = (text?: string) => text?.trim() ? "Draft · " + text.trim().slice(0,60) : "Untitled";
  const names = new Map(snapshot.workThreads.map(thread => [thread.id, thread.name]));
  const chats = (state?.chats ?? []).map(({ id, title, threadId, updated }) => ({
    threadName: threadId ? names.get(threadId) ?? "Deleted thread" : undefined,
    id, updated, title: title || draftTitle(id === state?.chatId ? draft : drafts.current.get(id))
  }));
  const currentThread = chats.find(chat => chat.id === state?.chatId)?.threadName;
  const relatedButton = <button ref={relationsButton} type="button" className="icon-button no-drag"
    aria-label="Related items" title="Related items" aria-haspopup="dialog"
    disabled={!state || loaded !== scope || !!pending} onClick={() => setRelations(true)}>
    <Link2 size={16} aria-hidden="true"/>
  </button>;
  const conversation = loaded !== scope ? <div className="creation-note" role="status">
    {pending === "send" ? <>Waiting for the current reply… <button type="button" className="button"
      onClick={() => void window.desktop.personalAgent({action:"cancel"})}>Stop</button></> : "Opening conversation…"}
  </div> : (
      <div className="agent-conversation">
        {relations && state && <AgentRelations key={state.chatId} references={state.references ?? []} snapshot={snapshot}
          onClose={() => setRelations(false)} onCloseAutoFocus={event => {
            event.preventDefault();
            relationsButton.current?.focus();
          }}/>}
        {!state && <div className="agent-scroll"><div className="agent-chat">
          {pending ? <p role="status">Checking Codex…</p> : <>
            <p role="alert">{error}</p>
            <div className="agent-actions">
              <button type="button" className="button" onClick={() => void window.desktop.personalAgent({action:"installHelp"})}>Installation guide</button>
              <button type="button" className="button primary" onClick={() => void run({action:"open"})}>Check again</button>
            </div>
          </>}
        </div></div>}
        {state && <Suspense fallback={<small role="status">Loading conversation…</small>}><AgentMessages key={state.chatId} turns={state.turns}
          streaming={pending === "send" ? {question:draft.trim(), ...partial} : undefined}
          onSend={async text => { if (!pending && text.trim()) await run({action:"send",text}); }}
          before={<>
            {!latest && !pending && focus && <p className="creation-note">Discuss this thread’s goal, progress or next steps.</p>}
            {!latest && !pending && !focus && <div className="agent-welcome">
              <Sparkles size={24} aria-hidden="true"/><h2>What would you like to work through?</h2>
              {["Help me choose my next step", "Find blockers and open questions", "Break down a goal into threads"].map(label =>
                <button className="button" key={label} type="button" disabled={!!pending} onClick={() => { setDraft(label); composer.current?.focus(); }}>{label}</button>)}
            </div>}
          </>}
          plan={turn => <>
              {turn.threadChange && <section className="agent-plan no-drag" aria-label="Work thread change">
                <h3>{turn.threadChange.kind === "delete" ? "Delete" : "Update"} {turn.threadChange.threadName}</h3>
                {turn.threadChange.kind === "delete" ? <>
                  <p>Deletes this thread, its document, and its todos permanently.</p>
                  {turn.threadChange.successors.length > 0 && <p>Can start independently after deletion: {turn.threadChange.successors.map(next => next.name).join(", ")}.</p>}
                </> : <>
                  {turn.threadChange.name && <p>New name: {turn.threadChange.name}</p>}
                  {turn.threadChange.edit && <article>
                    {turn.threadChange.edit.kind === "replace" && <>
                      <h4>Replace</h4><PlanMarkdown text={turn.threadChange.edit.original} />
                    </>}
                    <h4>{turn.threadChange.edit.kind === "replace" ? "With" : "Append to Doc"}</h4>
                    <PlanMarkdown text={turn.threadChange.edit.markdown} />
                  </article>}
                </>}
                {turn.threadChangeApplied ? <small>{turn.threadChange.kind === "delete" ? "Deleted" : "Updated"}</small>
                  : turn.id === latest?.id && <footer className="agent-plan-actions">
                    <button type="button" className={turn.threadChange.kind === "delete" ? "button danger-button" : "button primary"}
                      disabled={!!pending} onClick={() => void run({ action: "applyThreadChange", id: turn.id })}>
                      {turn.threadChange.kind === "delete" ? "Delete work thread" : "Apply update"}
                    </button>
                  </footer>}
              </section>}
              {turn.created ? <small>Created · {turn.created.join(", ")}</small> : turn.plan && <section className="agent-plan no-drag" aria-label="Planned Work Threads">
                <h3>Planned Work Threads</h3>
                {turn.plan.threads.map(t =>
                <article key={t.key}>
                  <label>{turn.id === latest?.id && <input type="checkbox" checked={keys.includes(t.key)} disabled={!!pending}
                    onChange={e => setKeys(e.target.checked ? [...keys,t.key] : keys.filter(k => k !== t.key))}/>} <strong>{t.name}</strong></label>
                  {t.predecessor && <small>After {turn.plan?.threads.find(p => p.key === t.predecessor)?.name} · Manual start</small>}
                  <PlanMarkdown text={t.content}/>
                  {t.todos.map((todo,i) => <div key={i}>□ {todo.title} {todo.date}</div>)}
                </article>)}
                {turn.id === latest?.id && <footer className="agent-plan-actions">
                  {turn.plan.threads.some(thread => keys.includes(thread.key) && thread.todos.length > 0) &&
                    <label><input type="checkbox" checked={includeTodos} onChange={event => setIncludeTodos(event.target.checked)} disabled={!!pending} /> Include the proposed todos</label>}
                  {turn.plan.threads.some(t => keys.includes(t.key) && t.predecessor && !keys.includes(t.predecessor)) &&
                    <small role="status">Select the preceding threads as well.</small>}
                  <button type="button" className="button primary"
                    disabled={!keys.length || !!pending || turn.plan.threads.some(t => keys.includes(t.key) && t.predecessor && !keys.includes(t.predecessor))}
                    onClick={() => void run({action:"apply", id:turn.id, keys, includeTodos})}>
                    {pending === "apply" ? "Creating planned threads…" : `Create ${keys.length} planned ${keys.length === 1 ? "thread" : "threads"}`}
                  </button>
                </footer>}
              </section>}
          </>}
          after={<>
            {latest && focus && !pending && <Capture key={latest.id + focus} answer={latest.answer}
              target={snapshot.workThreads.find(t => t.id === focus)}
              onTodo={async title => { if (!await run({action:"captureTodo", chatId:state.chatId!, threadId:focus, title})) throw new Error("Could not save Todo. Try again."); }}/>}
          </>}
        /></Suspense>}
        {state && <form className="agent-compose no-drag"
        onSubmit={e => {
          e.preventDefault();
          if (state && !pending && draft.trim()) void run({action:"send", text:draft});
        }}
        >
          {error && <div role="alert">{error}</div>}
          <textarea ref={composer} aria-label="Message" placeholder="What are you thinking about?" rows={2} maxLength={16000}
            value={pending === "send" ? "" : draft} disabled={!!pending} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.metaKey && e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.form?.requestSubmit(); }}/>
          <div className="agent-actions">
            <button type="button" className="agent-info" aria-expanded={info} title={disclosure}
              onClick={() => setInfo(value => !value)}><Info size={13}/>Context</button>
            {pending === "send" ? <button type="button" className="button" onClick={() => void window.desktop.personalAgent({action:"cancel"})}>Stop</button>
              : <button className="button primary" disabled={!!pending || !draft.trim()}>Send ⌘↵</button>}
          </div>
          {info && <small>{disclosure}</small>}
        </form>}
      </div>
  );
  if (!global && target) return <>{createPortal(relatedButton, target.actions)}{createPortal(conversation, target.node)}</>;
  const label = collapsed ? "Show chats" : "Hide chats";
  return <main className="work-thread-page agent-page">
    <header className="work-thread-page-header agent-header drag">
      <SidebarReopenButton />
      <h1>Personal Agent</h1>
      {currentThread && loaded === scope && <span className="agent-binding" title={currentThread}>Work Thread · {currentThread}</span>}
      <div className="agent-header-actions no-drag">
        {relatedButton}
        <button ref={preferencesButton} type="button" className="icon-button agent-preferences-button no-drag"
          aria-label="Working preferences" title="Working preferences" aria-haspopup="dialog"
          disabled={!state || loaded !== scope || !!pending} onClick={() => setPreferences(true)}>
          <SlidersHorizontal size={16} aria-hidden="true"/>
        </button>
        <button type="button" className="icon-button no-drag" aria-expanded={!collapsed} aria-label={label} title={label} onClick={toggle}>
          <MessageCircle size={16} aria-hidden="true"/>
        </button>
      </div>
    </header>
    {preferences && state && <AgentPreferences instructions={state.instructions} language={state.language} version={state.version}
      onClose={() => setPreferences(false)} onCloseAutoFocus={event => {
        event.preventDefault();
        preferencesButton.current?.focus();
      }} onSave={async (text, language) => {
        setPending("preferences");
        try {
          const result = await window.desktop.personalAgent({action:"preferences", text, language});
          setState(current => current && {...current, instructions:result.instructions, language:result.language});
        } finally { setPending(undefined); }
      }}/>}
    <div className="agent-layout">
      {conversation}
      {state && loaded === scope && <ChatList collapsed={collapsed} chats={chats} current={state.chatId} busy={!!pending} run={run}/>}
    </div>
  </main>;
}

function Capture({answer, target, onTodo}: {answer:string; target?:WorkThread; onTodo(title:string):Promise<void>}) {
  const [original] = useState(target);
  const [text,setText] = useState(answer);
  const [saving,setSaving] = useState(false);
  const [message,setMessage] = useState("");
  if (!target || !original || target.status === "finished") return null;
  const thread = original;
  async function save(todo:boolean) {
    setSaving(true);
    try {
      if (todo) await onTodo(text.trim());
      else {
        const result = await window.desktop.saveWorkThreadDocument({id:thread.id, baseRevision:thread.documentRevision ?? 0,
          content:[thread.document, text.trim()].filter(Boolean).join("\n\n")});
        if (result.status === "conflict") throw new Error("Document changed. Reopen Personal Agent to review the latest version.");
      }
      setMessage(todo ? "Todo added" : "Document updated");
      setText("");
    } catch (error) { setMessage(String(error)); }
    finally { setSaving(false); }
  }
  return <details>
    <summary>Save to {target.name}…</summary>
    <textarea rows={4} aria-label="Text to save" value={text} onChange={e=>setText(e.target.value)} disabled={saving}/>
    <div className="agent-actions">
      <button className="button" disabled={saving || !text.trim()} type="button" onClick={()=>void save(false)}>Append to Doc</button>
      <button className="button" disabled={saving || !text.trim() || text.trim().length>500} type="button" onClick={()=>void save(true)}>Add Todo · 500 max</button>
    </div>
    <small role="status">{message}</small>
  </details>;
}
