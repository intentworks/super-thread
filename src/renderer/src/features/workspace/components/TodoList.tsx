import { desktopError } from "../desktop-error";
import { ArrowLeft, CalendarPlus, History, Pencil, Plus, Trash2, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { isTodoSaving, todoCompletionOptions, useTodoCompletionView } from "../todo-completion";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AppSnapshot, Todo, WorkThread } from "@/shared/domain";
import { completedTodoGroups, incompleteTodoGroups, localTodoDate, todoEntries, todoThreadOptions, type TodoEntry } from "@/shared/todos";
import { TodoThreadSelect } from "./TodoThreadSelect";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";

const attentionSections = [
  { id: "overdue", title: "Overdue" },
  { id: "today", title: "Due today" },
  { id: "upcoming", title: "Upcoming" },
  { id: "unscheduled", title: "No planned date" }
] as const;

export function AllTodos({ snapshot }: { snapshot: AppSnapshot }): React.ReactNode {
  const [showHistory, setShowHistory] = useState(false);
  return <main className="work-thread-page">
    <header className="work-thread-page-header todo-page-header drag">
      <SidebarReopenButton />
      <h1>{showHistory ? "Completed todos" : "All todos"}</h1>
      <TodoHistoryButton showHistory={showHistory} onClick={() => setShowHistory((visible) => !visible)} />
    </header>
    <TodoList snapshot={snapshot} showHistory={showHistory} />
  </main>;
}

export function TodoHistoryButton({ showHistory, onClick }: {
  showHistory: boolean; onClick(): void;
}): React.ReactNode {
  const label = showHistory ? "Back to todos" : "Completed history";
  const Icon = showHistory ? ArrowLeft : History;
  return <button type="button" className="button no-drag" onClick={onClick}>
    <Icon size={14} aria-hidden="true" />{label}
  </button>;
}

type TodoListProps = ({ snapshot: AppSnapshot; thread?: never } | { thread: WorkThread; snapshot?: never }) & { showHistory: boolean };

export function TodoList({ snapshot, thread, showHistory }: TodoListProps): React.ReactNode {
  const client = useQueryClient();
  const [clock, setClock] = useState(Date.now());
  const [title, setTitle] = useState("");
  const [date, setDate] = useState("");
  const [threadId, setThreadId] = useState("");
  const [busy, setBusy] = useState(false);
  const mutationBusy = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const refresh = (): void => setClock(Date.now());
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", refresh); };
  }, []);
  const activeThreads = snapshot ? todoThreadOptions(snapshot.workThreads) : [];
  const selectedThread = thread?.id ?? (threadId || undefined);
  const canCreate = thread ? thread.status !== "finished" : !selectedThread || activeThreads.some((target) => target.id === selectedThread);
  const view = useTodoCompletionView();
  const completion = useMutation(todoCompletionOptions(client, input => window.desktop.updateTodo(input)));
  const entries = (snapshot ? todoEntries(snapshot.workThreads, snapshot.standaloneTodos) : todoEntries([thread]))
    .map(({ todo, thread }) => ({ todo: view.display(todo, thread?.id), thread }));
  const today = localTodoDate(new Date(clock));
  const mutate = async (action: () => Promise<void>): Promise<boolean> => {
    try {
      await action();
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      setClock(Date.now());
      return true;
    } catch (error) {
      await client.invalidateQueries({ queryKey: ["snapshot"] });
      toast.error(desktopError(error));
      return false;
    }
  };
  const run = async (action: () => Promise<void>): Promise<boolean> => {
    if (mutationBusy.current) return false;
    mutationBusy.current = true;
    setBusy(true);
    try {
      return await mutate(action);
    } finally {
      mutationBusy.current = false;
      setBusy(false);
    }
  };
  const renderRow = ({ thread: owner, todo }: TodoEntry, urgency?: "overdue" | "today"): React.ReactNode =>
    <TodoRow key={todo.id} todo={todo} thread={owner} showThread={Boolean(snapshot)} urgency={urgency}
      busy={busy || view.isPending(todo, owner?.id)} run={run} saveEdit={mutate}
      onComplete={completed => {
        const input = { workThreadId: owner?.id, id: todo.id, completed };
        if (!isTodoSaving(client, input)) completion.mutate(input);
      }} />;

  if (showHistory) {
    const completed = completedTodoGroups(entries);
    const DateHeading = thread ? "h3" : "h2";
    return <section key="history" className="todo-pane no-drag" aria-label="Completed todos">
      {thread && <h2 className="todo-history-title">Completed todos</h2>}
      {completed.size ? Array.from(completed, ([day, group]) => <div className="todo-date-group" key={day ?? "undated"}>
        <DateHeading>{day ? <><time dateTime={day}>{day}</time>{day === today && " · Today"}</> : "Unknown completion date"}</DateHeading>
        {group.map((entry) => renderRow(entry))}
      </div>) : <p className="todo-hint">No completed TODOs yet.</p>}
    </section>;
  }

  const groups = incompleteTodoGroups(entries, today);
  return <section key="open" className="todo-pane no-drag" aria-label="Todos">
    <form className="todo-create" onSubmit={(event) => {
      event.preventDefault();
      if (!canCreate) return;
      void run(() => window.desktop.createTodo({ workThreadId: selectedThread, title, date: date || undefined })).then((saved) => {
        if (saved) {
          setTitle("");
          setDate("");
          window.requestAnimationFrame(() => input.current?.focus());
        }
      });
    }}>
      {snapshot && <TodoThreadSelect threads={activeThreads} value={threadId} disabled={busy} onChange={setThreadId} />}
      <input ref={input} aria-label="New TODO" placeholder="Add a TODO…" maxLength={500} required value={title} disabled={busy} onChange={(event) => setTitle(event.target.value)} />
      <TodoDateField value={date} disabled={busy} onChange={setDate} />
      <button className="button primary" disabled={busy || !canCreate || !title.trim()}><Plus size={14} /> Add</button>
    </form>
    {!canCreate && <p className="todo-hint">{thread ? "Reopen this finished work thread to add a TODO." : "This work thread is finished or unavailable. Choose an Active, Planned or Pending thread, or No work thread."}</p>}
    {entries.every(({ todo }) => todo.completedAt) && <p className="todo-empty todo-hint">No open TODOs.</p>}
    {attentionSections.map(({ id, title: heading }) => {
      const group = groups[id];
      if (!group.length) return null;
      const urgency = id === "overdue" || id === "today" ? id : undefined;
      return <section className="todo-status-group" key={id} aria-label={heading}>
        <h2 className="todo-attention" data-urgency={urgency}>{heading}<span>{group.length}</span></h2>
        {group.map((entry) => renderRow(entry, urgency))}
      </section>;
    })}
  </section>;
}

function TodoDateField({ value, disabled, onChange }: { value: string; disabled: boolean; onChange(date: string): void }): React.ReactNode {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  return <div className="todo-date-field">
    <label htmlFor={id} title="Planned completion date (optional)">Due<span className="sr-only"> date (optional)</span></label>
    <input ref={input} id={id} type="date" max="9999-12-31" value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)} />
    {value && <button type="button" className="icon-button" title="Clear planned date" aria-label="Clear planned date" disabled={disabled} onClick={() => {
      onChange("");
      input.current?.focus();
    }}><X size={14} /></button>}
  </div>;
}

function TodoRow({ todo, thread, showThread, urgency, busy, run, saveEdit, onComplete }: {
  todo: Todo; thread?: WorkThread; showThread: boolean; urgency?: "overdue" | "today"; busy: boolean;
  run(action: () => Promise<void>): Promise<boolean>;
  saveEdit(action: () => Promise<void>): Promise<boolean>;
  onComplete(completed: boolean): void;
}): React.ReactNode {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(todo.title);
  const [date, setDate] = useState(todo.date ?? "");
  const [saving, setSaving] = useState(false);
  const savePending = useRef(false);
  const editor = useRef<HTMLFormElement>(null);
  const target = { workThreadId: thread?.id, id: todo.id };
  useEffect(() => {
    if (!editing) return;
    const saveOnOutsideClick = (event: MouseEvent): void => {
      const form = editor.current;
      if (form && event.target instanceof Node && !form.contains(event.target)) form.requestSubmit();
    };
    document.addEventListener("click", saveOnOutsideClick, true);
    return () => document.removeEventListener("click", saveOnOutsideClick, true);
  }, [editing]);
  if (editing) return <form ref={editor} className="todo-row todo-edit" onSubmit={async (event) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (busy || savePending.current || !trimmedTitle) return;
    const titleChange = trimmedTitle === todo.title ? undefined : trimmedTitle;
    const dateChange = date === (todo.date ?? "") ? undefined : date || null;
    if (titleChange === undefined && dateChange === undefined) {
      setEditing(false);
      return;
    }
    // An outside click can save this edit and act on a different TODO.
    savePending.current = true;
    setSaving(true);
    const saved = await saveEdit(() => window.desktop.updateTodo({ ...target, title: titleChange, date: dateChange }));
    savePending.current = false;
    setSaving(false);
    if (saved) setEditing(false);
  }} onKeyDown={(event) => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.stopPropagation();
      if (!busy && !saving) setEditing(false);
    }
  }}>
    <input aria-label="Edit TODO title" autoFocus required maxLength={500} value={title} disabled={busy || saving} onChange={(event) => {
      event.target.setCustomValidity(event.target.value.trim() ? "" : "Enter a TODO title.");
      setTitle(event.target.value);
    }} />
    <TodoDateField value={date} disabled={busy || saving} onChange={setDate} />
    <div className="todo-edit-actions">
      <button className="button" disabled={busy || saving || !title.trim()}>Save</button>
      <button type="button" className="icon-button" title="Cancel edit" aria-label="Cancel TODO edit" disabled={busy || saving} onClick={() => setEditing(false)}><X size={14} /></button>
    </div>
  </form>;
  const createdAt = new Date(todo.createdAt);
  const completedAt = todo.completedAt ? new Date(todo.completedAt) : undefined;
  return <div className={`todo-row todo-item ${todo.completedAt ? "completed" : ""}`}>
    <input type="checkbox" aria-label={`${todo.completedAt ? "Reopen" : "Complete"} ${todo.title}`} checked={Boolean(todo.completedAt)} disabled={busy} onChange={event => onComplete(event.target.checked)} />
    <span className="todo-title selectable">{todo.title}</span>
    <small className="todo-meta">
      {showThread && <span>{thread?.name ?? "No work thread"}{thread?.status === "planned" ? " · Planned" : thread?.status === "pending" ? " · Pending" : thread?.status === "finished" ? " · Finished" : ""}</span>}
      <span className="todo-created-at" title={`Created ${createdAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}>
        <CalendarPlus size={12} aria-hidden="true" />
        <span className="sr-only">Created </span>
        <time dateTime={todo.createdAt}>{createdAt.toLocaleString(undefined, { year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>
      </span>
      {todo.date ? <span className="todo-attention" data-urgency={urgency}>Due <time dateTime={todo.date}>{todo.date}</time></span> : <span>No due date</span>}
      {completedAt && Number.isFinite(completedAt.getTime()) && <span>Completed <time dateTime={todo.completedAt}>{completedAt.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</time></span>}
    </small>
    <div className="todo-item-actions">
      <button type="button" className="icon-button" title="Edit TODO" disabled={busy} aria-label={`Edit ${todo.title}`} onClick={() => { setTitle(todo.title); setDate(todo.date ?? ""); setEditing(true); }}><Pencil size={14} /></button>
      <button type="button" className="icon-button danger-button" title="Delete TODO" disabled={busy} aria-label={`Delete ${todo.title}`} onClick={() => {
        if (confirm(`Delete TODO “${todo.title}”?`)) void run(() => window.desktop.deleteTodo(target));
      }}><Trash2 size={14} /></button>
    </div>
  </div>;
}
