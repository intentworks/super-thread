import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, GripVertical, ListChecks, Plus, Settings2, Square } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { TaskCodexSession } from "./CodexSessionList";
import type { AppSnapshot, WorkThread } from "@/shared/domain";
import type { TaskCommand, TaskText, TaskView, WorkThreadTask } from "@/shared/tasks";
import { Field, Modal } from "./Modal";

export function threadTasksQuery(id: string, visible: boolean, watch?: (view?: TaskView) => boolean) {
  return queryOptions({
    queryKey: ["thread-tasks", id],
    enabled: query => !watch || watch(query.state.data),
    ...(watch && { staleTime: 0 }),
    queryFn: () => window.desktop.threadTasks({ action: "list", workThreadId: id }),
    refetchInterval: (query) => (visible && query.state.data?.server ? (query.state.data.board.runs[0]?.status === "running" ? 2000 : 5000) : false),
    refetchOnMount: "always",
  });
}

export function useThreadTasks(id: string, visible: boolean) {
  return useQuery(threadTasksQuery(id, visible));
}

const groups = [
  ["Running", ["running"]],
  ["Queued", ["queued"]],
  ["Drafts", ["draft"]],
  ["Needs attention", ["blocked", "failed"]],
  ["History", ["completed", "cancelled"]],
] as const;

type TaskProps = { snapshot: AppSnapshot; thread: WorkThread; view: TaskView } & (
  | { settings(): void; expandedTaskId?: never }
  | { expandedTaskId: string; settings?: never }
);

export function ThreadTasks({ snapshot, thread, view, settings, expandedTaskId }: TaskProps) {
  const client = useQueryClient();
  const { board, server, offline } = view;
  const { workThreadId, revision, tasks, runs } = board;
  const [editor, setEditor] = useState<{ id?: string; version?: number; text: TaskText }>();
  const [deleting, setDeleting] = useState<WorkThreadTask>();
  const [drag, setDrag] = useState<string>();
  const [busy, setBusy] = useState(false);
  const single = expandedTaskId !== undefined;
  const locked = thread.status === "finished" || offline;
  const queued = tasks.filter((t) => t.status === "queued");
  const running = tasks.some((t) => t.status === "running");
  const key = ["thread-tasks", workThreadId];

  async function apply(command: TaskCommand | "cancel-thread" | "run-thread") {
    if (busy || locked) return;
    setBusy(true);
    try {
      if (typeof command === "string") {
        await window.desktop.serverMode({ action: command, workThreadId });
        await client.invalidateQueries({ queryKey: ["server-mode"] });
      } else {
        const next = await window.desktop.threadTasks(command);
        client.setQueryData(key, next);
        setEditor(undefined);
        setDeleting(undefined);
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update tasks.");
    } finally {
      await client.invalidateQueries({ queryKey: key });
      setBusy(false);
    }
  }

  function row(task: WorkThreadTask) {
    const { id, title, status, description, acceptance } = task;
    const target = { workThreadId, revision, id };
    const history = runs.filter((r) => r.taskId === id);
    const index = queued.indexOf(task);
    const movable = !single && index >= 0 && !locked && !busy;
    const action = (label: string, name: "enqueue" | "retry" | "reopen" | "withdraw") => (
      <button type="button" className="button" disabled={busy} onClick={() => void apply({ ...target, action: name })}>
        {label}
      </button>
    );
    const move = (offset: number) => {
      const to = queued[index + offset];
      if (to) void apply({ ...target, action: "move", to: to.id });
    };
    return (
      <article
        key={id}
        className="task-card"
        data-status={status}
        onDragOver={(e) => {
          if (drag && movable) e.preventDefault();
        }}
        onDrop={(e) => {
          if (drag && movable && drag !== id) {
            e.preventDefault();
            void apply({ ...target, action: "move", id: drag, to: id });
          }
          setDrag(undefined);
        }}
      >
        {single ? (
          <small>Updated {new Date(task.updatedAt).toLocaleString()}</small>
        ) : <div className="task-line">
          {movable && (
            <span
              className="task-grip"
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("text/plain", id);
                setDrag(id);
              }}
              onDragEnd={() => setDrag(undefined)}
            >
              <GripVertical size={14} />
            </span>
          )}
          <strong>{title}</strong>
          {movable && (
            <>
              <button className="icon-button" aria-label="Move task up" disabled={!index} onClick={() => move(-1)}>
                <ArrowUp size={14} />
              </button>
              <button
                className="icon-button"
                aria-label="Move task down"
                disabled={index === queued.length - 1}
                onClick={() => move(1)}
              >
                <ArrowDown size={14} />
              </button>
            </>
          )}
        </div>}
        {history.length > 0 && (
          <p aria-live="polite">
            <b>{status}</b> ·{" "}
            {task.resolvedByUserAt ? `Marked by you · ${new Date(task.resolvedByUserAt).toLocaleString()}`
              : history[0]?.error || history[0]?.summary || new Date(history[0]!.startedAt).toLocaleString()}
          </p>
        )}
        {history[0] && <TaskCodexSession snapshot={snapshot} run={history[0]}/>}
        {status === "running" && view.activity && view.activity.runId === history[0]?.id && view.activity.messages.length > 0 &&
          <ol className="task-activity selectable" aria-label="Recent Codex activity" aria-live="polite">
            {view.activity.messages.map((message, i) => <li key={i}>{message}</li>)}
          </ol>}
        {(description || acceptance || history.length > 0) && (
          <details open={single || undefined}>
            <summary>Details{history.length > 0 && ` · Attempts (${history.length})`}</summary>
            {description && <p>{description}</p>}
            {acceptance && (
              <p>
                Acceptance criteria{"\n"}
                {acceptance}
              </p>
            )}
            {history.map((run) => (
              <section key={run.id}>
                <strong>
                  {run.status} · {new Date(run.startedAt).toLocaleString()}
                </strong>
                <p>
                  {run.task?.title} · {run.trigger}
                </p>
                {run !== history[0] && <TaskCodexSession snapshot={snapshot} run={run}/>}
                {run.task?.description && <p>{run.task.description}</p>}
                {run.task?.acceptance && <p>{run.task.acceptance}</p>}
                {run.summary && <p>{run.summary}</p>}
                {run.result?.checks.map((check, i) => (
                  <p key={i}>• {check}</p>
                ))}
                {run.error && <p>{run.error}</p>}
              </section>
            ))}
          </details>
        )}
        {!locked && (
          <div className="task-line">
            {status === "draft" && action("Enqueue", "enqueue")}
            {status === "draft" && !single && (
              <>
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => setEditor({ id, version: task.version, text: { title, description, acceptance } })}
                >
                  Edit
                </button>
                <button type="button" className="button" disabled={busy} onClick={() => setDeleting(task)}>
                  Delete
                </button>
              </>
            )}
            {status === "queued" && action("Withdraw", "withdraw")}
            {status === "running" && (
              <button type="button" className="button" disabled={busy} onClick={() => void apply("cancel-thread")}>
                <Square size={12} /> Cancel run
              </button>
            )}
            {(status === "blocked" || status === "failed") && <>
              <button type="button" className="button" disabled={busy} onClick={() => void apply({...target, action:"resolve", outcome:"completed"})}>
                Mark completed
              </button>
              <button type="button" className="button" disabled={busy} onClick={() => void apply({...target, action:"resolve", outcome:"cancelled"})}>
                Mark cancelled
              </button>
            </>}
            {["blocked", "failed", "cancelled"].includes(status) && action("Retry in queue", "retry")}
            {["blocked", "failed", "cancelled", "completed"].includes(status) && action("Reopen", "reopen")}
          </div>
        )}
      </article>
    );
  }

  if (single) {
    const task = tasks.find((t) => t.id === expandedTaskId);
    return task && row(task);
  }

  return (
    <div
      className="thread-tasks no-drag"
      role="tabpanel"
      id={`tasks-panel-${workThreadId}`}
      aria-labelledby={`tasks-tab-${workThreadId}`}
    >
      {!locked && (
        <div className="task-line">
          <button
            className="button primary"
            disabled={busy}
            onClick={() => setEditor({ text: { title: "", description: "", acceptance: "" } })}
          >
            <Plus size={14} /> New task
          </button>
          {server && thread.autonomousExecution?.enabled && (
            <button
              className="button"
              disabled={busy || running || !queued.length}
              onClick={() => void apply("run-thread")}
            >
              Run now
            </button>
          )}
          <button
            className="icon-button"
            aria-label="Task execution settings"
            title="Execution settings"
            onClick={settings}
          >
            <Settings2 size={16} />
          </button>
        </div>
      )}
      {offline ? (
        <p role="status">Server unavailable. Showing last saved tasks.</p>
      ) : (
        !locked && (
          <p>
            {!server
              ? "Switch to Server mode to run queued tasks."
              : !thread.autonomousExecution?.enabled
                ? "Enable autonomous execution to run queued tasks."
                : "Runs stop at the first blocked or failed task."}
          </p>
        )
      )}
      {!tasks.length && (
        <div className="tasks-empty">
          <ListChecks size={26} />
          <strong>No tasks yet</strong>
          {!locked && (
            <p>Save a draft, then enqueue it for execution. Codex receives the title and description.</p>
          )}
        </div>
      )}
      {groups.map(([label, states]) => {
        const items = tasks.filter((t) => states.some((s) => t.status === s));
        if (!items.length) return null;
        if (label === "History")
          return (
            <details key={label}>
              <summary>History · {items.length}</summary>
              {items.reverse().map(row)}
            </details>
          );
        return (
          <section key={label}>
            <h3>
              {label} · {items.length}
            </h3>
            {items.map(row)}
          </section>
        );
      })}
      {editor && (
        <Modal
          open
          title={editor.id ? "Edit task" : "New task"}
          description="Save as a draft. Only queued tasks can run."
          submitLabel="Save draft"
          submitDisabled={!editor.text.title.trim() || locked}
          busy={busy}
          onClose={() => setEditor(undefined)}
          onSubmit={(event) => {
            event.preventDefault();
            if (editor.id && !tasks.some((t) => t.id === editor.id && t.version === editor.version)) {
              toast.error("This task changed. Reopen the latest version.");
              return;
            }
            const base = { workThreadId, revision, text: editor.text };
            void apply(editor.id ? { ...base, action: "edit", id: editor.id } : { ...base, action: "create" });
          }}
        >
          <Field label="Title">
            <input
              autoFocus
              required
              maxLength={300}
              value={editor.text.title}
              onChange={(e) => setEditor({ ...editor, text: { ...editor.text, title: e.target.value } })}
            />
          </Field>
          <Field label="Description" hint="Markdown supported">
            <textarea
              className="pending-note"
              maxLength={50000}
              value={editor.text.description}
              onChange={(e) => setEditor({ ...editor, text: { ...editor.text, description: e.target.value } })}
            />
          </Field>
          <Field label="Acceptance criteria (optional)" hint="For your review only. Include requirements for Codex in the description.">
            <textarea
              className="pending-note"
              maxLength={10000}
              value={editor.text.acceptance}
              onChange={(e) => setEditor({ ...editor, text: { ...editor.text, acceptance: e.target.value } })}
            />
          </Field>
        </Modal>
      )}
      {deleting && (
        <Modal
          open
          title="Delete draft?"
          description="This also removes its previous attempts."
          submitLabel="Delete"
          busy={busy}
          onClose={() => setDeleting(undefined)}
          onSubmit={(e) => {
            e.preventDefault();
            void apply({ action: "delete", workThreadId, revision, id: deleting.id });
          }}
        >
          {deleting.title}
        </Modal>
      )}
    </div>
  );
}
