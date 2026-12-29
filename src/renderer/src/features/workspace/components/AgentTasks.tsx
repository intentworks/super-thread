import { useQueries, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { AppSnapshot } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";
import { SidebarReopenButton } from "../../../workbench/WorkbenchFrame";
import { hasActiveTasks, taskColumns, taskSources } from "../agent-tasks";
import { ThreadTasks, threadTasksQuery } from "./ThreadTasks";
import { Modal } from "./Modal";
import "./agent-tasks.css";

export function AgentTasks({ snapshot }: { snapshot: AppSnapshot }) {
  const client = useQueryClient();
  const hidden = useWorkbenchStore(state => state.settingsOpen);
  const [filter, setFilter] = useState("");
  const [selected, select] = useState<{ threadId: string; taskId: string }>();
  const sources = taskSources(snapshot);
  const threadId = sources.some(source => source.thread.id === filter) ? filter : "";
  const track = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  // Thread edits update their own query. Refresh the local index to include newly created boards.
  useEffect(() => {
    if (!hidden) void client.invalidateQueries({ queryKey: ["snapshot"] });
  }, [client, hidden]);

  // Reads on the Server are serialized. Only watch queues that can progress and the opened card.
  const queries = useQueries({
    queries: sources.map(({ thread, board }) => threadTasksQuery(thread.id, true, view => {
      if (hidden || (threadId && thread.id !== threadId)) return false;
      const latest = view && view.board.revision >= board.revision ? view.board : board;
      return selected?.threadId === thread.id || (thread.status !== "finished" && hasActiveTasks(latest));
    })),
  });
  const columns = taskColumns(sources, queries.map(query => query.data), threadId);
  const count = columns.reduce((sum, column) => sum + column.cards.length, 0);
  const card = selected && columns.flatMap(column => column.cards).find(({ thread, task }) =>
    thread.id === selected.threadId && task.id === selected.taskId);
  const selectionError = queries[sources.findIndex(({ thread }) => thread.id === selected?.threadId)]?.isError;
  const failed = queries.some(query => query.isEnabled && (query.isError || query.data?.offline));
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["snapshot"] });
    void client.invalidateQueries({ queryKey: ["thread-tasks"] });
  };

  useEffect(() => {
    const node = track.current;
    if (!node) return;
    const measure = () => setEdges({ left: node.scrollLeft > 1, right: node.scrollLeft + node.clientWidth < node.scrollWidth - 1 });
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    node.addEventListener("scroll", measure);
    return () => {
      observer.disconnect();
      node.removeEventListener("scroll", measure);
    };
  }, []);

  const scroll = (direction: number) => {
    const node = track.current;
    if (!node) return;
    const first = node.firstElementChild;
    const step = first?.nextElementSibling
      ? first.nextElementSibling.getBoundingClientRect().left - first.getBoundingClientRect().left
      : node.clientWidth;
    node.scrollBy({ left: direction * step });
  };
  return (
    <main className="work-thread-page agent-tasks">
      <header className="work-thread-page-header drag">
        <SidebarReopenButton />
        <h1>Agent Tasks <span>{count}</span></h1>
        <nav className="no-drag" aria-label="Task board">
          <select aria-label="Filter by work thread" value={threadId} onChange={event => {
            setFilter(event.target.value);
            select(undefined);
            track.current?.scrollTo(0, 0);
          }}>
            <option value="">All threads</option>
            {sources.map(({ thread }) => <option key={thread.id} value={thread.id}>{thread.name}</option>)}
          </select>
          <button className="icon-button" aria-label="Refresh tasks" title="Refresh tasks" onClick={refresh}><RefreshCw size={15} /></button>
          {(edges.left || edges.right) && <>
            <button className="icon-button" aria-label="Previous column" disabled={!edges.left} onClick={() => scroll(-1)}><ChevronLeft size={16} /></button>
            <button className="icon-button" aria-label="Next column" disabled={!edges.right} onClick={() => scroll(1)}><ChevronRight size={16} /></button>
          </>}
        </nav>
      </header>
      {failed && <p role="status">Some tasks could not refresh. Showing saved data for those threads.</p>}
      {!count && <p className="agent-task-hint">Open a work thread and choose Tasks → New task to add a draft.</p>}
      <div className="agent-task-board no-drag" ref={track}>
        {columns.map(({ status, label, cards }) => (
          <section key={status} data-status={status} aria-label={label}>
            <h2>{label} <span>{cards.length}</span></h2>
            <div className="agent-task-list">
              {!cards.length && <p className="agent-task-hint">No tasks</p>}
              {cards.map(({ thread, task }) => (
                <button key={JSON.stringify([thread.id, task.id])} className="agent-task-toggle" aria-haspopup="dialog"
                  ref={node => { if (node && card?.thread === thread && card.task === task) opener.current = node; }}
                  onClick={() => select({ threadId: thread.id, taskId: task.id })}>
                  <span title={thread.name}>{thread.name}</span>
                  <ChevronRight size={14} aria-hidden="true" />
                  <strong>{task.title}</strong>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      {card && !hidden && <Modal open title="Task details" description={card.thread.name}
        onClose={() => select(undefined)}
        onCloseAutoFocus={event => {
          event.preventDefault();
          opener.current?.focus();
        }}
        onSubmit={event => event.preventDefault()}
        footer={<button type="button" className="button" onClick={() => useWorkbenchStore.getState().setWorkThreadFilter(card.thread.id)}>
          Open thread
        </button>}>
        <div className="agent-task-detail selectable">
          <h3>{card.task.title}</h3>
          <p role="status">{card.task.status}{card.thread.status === "finished" ? " · Finished thread · Read only"
            : card.view?.offline ? " · Offline · Read only" : ""}</p>
          {selectionError && <button type="button" className="button" onClick={refresh}>Retry loading</button>}
          {card.view ? <ThreadTasks snapshot={snapshot} thread={card.thread} expandedTaskId={card.task.id}
            view={selectionError ? { ...card.view, offline: true } : card.view} />
            : !selectionError && <p role="status">Loading details…</p>}
        </div>
      </Modal>}
    </main>
  );
}
