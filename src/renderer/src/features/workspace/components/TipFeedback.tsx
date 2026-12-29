import { useEffect, useRef, useState, type ReactNode } from "react";
import type {
  AssistantInput,
  AssistantView,
  FeedbackCommand,
  TipFeedback,
  TipResponse,
} from "@/shared/assistant";
import type { WorkThread } from "@/shared/domain";
import { useWorkbenchStore } from "../../../state/workbench-store";

type Change = Extract<AssistantInput, { action: "feedback" }>;
type Card = Pick<TipFeedback, "tipId" | "revision">;
const messages: Record<TipResponse, string> = {
  accepted: "Worth trying · awaiting result",
  tomorrow: "Hidden until tomorrow",
  afterTodo: "Waiting for",
  done: "Already done · Todo unchanged",
  redundant: "Hidden until the evidence changes",
  incorrect: "Check the source · hidden until evidence changes",
  irrelevant: "Target hidden in this thread",
  progress: "Made progress",
  unhelpful: "Tried, no help",
  untried: "Didn’t try",
};
const reasons = {
  next: "Clarified the next step",
  ruledOut: "Ruled out an approach",
  unblocked: "Removed a blocker",
  completed: "Completed an action",
  failed: "Didn’t work",
  cost: "Too costly",
  unclear: "Still unclear",
};
const outcomes = ["progress", "unhelpful", "untried"] as const;
const eventName = "superthread-tip-feedback";

export function notifyFeedback(sender?: string) {
  const channel = new BroadcastChannel(eventName);
  channel.postMessage(sender ?? "sync");
  channel.close();
}

function Visible({
  id,
  tipId,
  kind,
  children,
}: {
  id: string;
  tipId: string;
  kind: "card" | "question";
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    let intersects = false;
    const observer = new IntersectionObserver(([entry]) => {
      intersects = !!entry?.isIntersecting;
      report();
    });
    function report() {
      if (!intersects || document.visibilityState !== "visible") return;
      observer.disconnect();
      document.removeEventListener("visibilitychange", report);
      void window.desktop
        .assistant({ action: "visible", id, tipId, kind })
        .catch(() => {});
    }
    observer.observe(ref.current!);
    document.addEventListener("visibilitychange", report);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", report);
    };
  }, [id, tipId, kind]);
  return <article ref={ref}>{children}</article>;
}

export function TipPanel({
  view,
  thread,
  update,
  onSource,
  refresh,
}: {
  view: AssistantView;
  thread: WorkThread;
  update: (next: AssistantView) => void;
  onSource?: (kind?: string) => void;
  refresh: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<{ message: string; input: Change }>();
  const [latest, setLatest] = useState<string>();
  const [skip, setSkip] = useState<string>();
  const status = useRef<HTMLDivElement>(null);
  const [sender] = useState(() => crypto.randomUUID());
  const id = thread.id;
  const entries = view.feedback ?? [];
  const follow = entries.find(
    (e) => e.tipId === view.followUp && e.tipId !== skip,
  );
  const cards = view.brief?.suggestions ?? [];
  useEffect(() => {
    const channel = new BroadcastChannel(eventName);
    let active = true;
    channel.onmessage = (event) => {
      if (event.data === sender) return;
      void window.desktop
        .assistant({ action: "thread", operation: "sync", id })
        .then((next) => {
          if (active) {
            update(next);
            setLatest(undefined);
          }
        })
        .catch(() => {});
    };
    return () => {
      active = false;
      channel.close();
    };
  }, [id, update, sender]);
  async function send(input: Change) {
    if (saving) return;
    setSaving(true);
    setFailure(undefined);
    try {
      const next = await window.desktop.assistant(input);
      update(next);
      setLatest(input.tipId);
      notifyFeedback(sender);
      requestAnimationFrame(() => status.current?.focus());
    } catch (e) {
      setFailure({ message: String(e), input });
    } finally {
      setSaving(false);
    }
  }
  function change(card: Card, command: FeedbackCommand) {
    void send({
      action: "feedback",
      id,
      tipId: card.tipId,
      revision: card.revision,
      command,
      requestId: crypto.randomUUID(),
    });
  }
  function choose(card: Card, response: TipResponse, todoId?: string) {
    change(card, { type: "choose", response, todoId });
  }
  function resultButtons(card: Card) {
    return outcomes.map((value) => (
      <button key={value} type="button" onClick={() => choose(card, value)}>
        {messages[value]}
      </button>
    ));
  }
  function edit(entry: TipFeedback) {
    const { response, tipId } = entry;
    const choices: (keyof typeof reasons)[] =
      response === "progress"
        ? ["next", "ruledOut", "unblocked", "completed"]
        : response === "unhelpful"
          ? ["failed", "cost", "unclear"]
          : [];
    return (
      <div key={tipId} className="tip-entry">
        <strong>{entry.label}</strong>
        <div role="status">
          {messages[response]} {entry.waitFor}
        </div>
        <div className="tip-actions">
          {response === "accepted" && resultButtons(entry)}
          {outcomes.some((v) => v === response) && (
            <select
              aria-label="Change result"
              value={response}
              onChange={(e) => choose(entry, e.target.value as TipResponse)}
            >
              {outcomes.map((value) => (
                <option key={value} value={value}>
                  {messages[value]}
                </option>
              ))}
            </select>
          )}
          {!!choices.length && (
            <select
              aria-label="Optional reason"
              value={entry.reason ?? ""}
              onChange={(e) =>
                change(entry, {
                  type: "reason",
                  reason: e.target.value as keyof typeof reasons,
                })
              }
            >
              <option value="" disabled>
                Optional reason
              </option>
              {choices.map((value) => (
                <option key={value} value={value}>
                  {reasons[value]}
                </option>
              ))}
            </select>
          )}
          {response === "incorrect" && entry.memoryId && (
            <button
              type="button"
              onClick={() =>
                useWorkbenchStore.getState().showPersonalAgent(entry.memoryId)
              }
            >
              Review memory
            </button>
          )}
          {entry.todoId && (
            <button
              type="button"
              onClick={() =>
                onSource
                  ? onSource("todo")
                  : useWorkbenchStore.getState().setWorkThreadFilter(id)
              }
            >
              {onSource ? "View Todos" : "Open thread"}
            </button>
          )}
          {response === "incorrect" && onSource && !entry.todoId && (
            <button type="button" onClick={() => onSource("document")}>
              Review document
            </button>
          )}
          <button type="button" onClick={() => change(entry, { type: "undo" })}>
            Undo
          </button>
          {entry.canUndo && (
            <button
              type="button"
              onClick={() => change(entry, { type: "restore" })}
            >
              Clear feedback
            </button>
          )}
        </div>
      </div>
    );
  }
  const recent = entries.find((e) => e.tipId === latest && e !== follow);
  const rest = entries.filter((e) => e !== recent && e !== follow);
  return (
    <fieldset
      disabled={saving}
      className="tip-panel no-drag"
      aria-label="Suggestion feedback"
    >
      {failure && (
        <div role="alert">
          {failure.message}
          <div className="tip-actions">
            <button type="button" onClick={() => void send(failure.input)}>
              Retry save
            </button>
            <button
              type="button"
              onClick={() => {
                setFailure(undefined);
                refresh();
              }}
            >
              Refresh review
            </button>
          </div>
        </div>
      )}
      {follow && (
        <Visible id={id} kind="question" tipId={follow.tipId}>
          <strong>{follow.label}</strong>
          <p>
            {follow.completed ? "Todo checked off. " : ""}Did this suggestion
            help?
          </p>
          <div className="tip-actions">
            {resultButtons(follow)}
            <button type="button" onClick={() => setSkip(follow.tipId)}>
              Skip
            </button>
          </div>
        </Visible>
      )}
      {cards.length > 0 && <h2>Next steps</h2>}
      {cards.map((card, i) => (
        <Visible key={card.tipId} id={id} tipId={card.tipId} kind="card">
          <strong>{i === 0 ? "Start here" : "Alternative"}</strong>
          <p>{card.action}</p>
          <p>{card.why}</p>
          <small>Based on · {card.source}</small>
          <div className="tip-actions">
            <button type="button" onClick={() => choose(card, "accepted")}>
              Worth trying
            </button>
            <select
              aria-label="Not a fit"
              value=""
              onChange={(e) => {
                const value = e.target.value;
                if (value.startsWith("wait:"))
                  choose(card, "afterTodo", value.slice(5));
                else choose(card, value as TipResponse);
              }}
            >
              <option value="" disabled>
                Not a fit
              </option>
              <option value="tomorrow">Too early · revisit tomorrow</option>
              <option value="done">Already done</option>
              <option value="redundant">Nothing new</option>
              <option value="incorrect">Incorrect evidence</option>
              <option value="irrelevant">
                Hide this target in this thread
              </option>
              <optgroup label="Wait until Todo completed">
                {thread.todos
                  ?.filter((t) => !t.completedAt && t.id !== card.todoId)
                  .map((t) => (
                    <option key={t.id} value={"wait:" + t.id}>
                      {t.title}
                    </option>
                  ))}
              </optgroup>
            </select>
            <select
              aria-label="Report result"
              value=""
              onChange={(e) => choose(card, e.target.value as TipResponse)}
            >
              <option value="" disabled>
                Result
              </option>
              {outcomes.map((value) => (
                <option key={value} value={value}>
                  {messages[value]}
                </option>
              ))}
            </select>
          </div>
        </Visible>
      ))}
      {latest && (
        <div className="tip-confirmation" ref={status} tabIndex={-1}>
          {recent ? edit(recent) : <span role="status">Feedback cleared.</span>}
        </div>
      )}
      {rest.length > 0 && (
        <details>
          <summary>Feedback in this thread ({rest.length})</summary>
          {rest.map(edit)}
        </details>
      )}
    </fieldset>
  );
}
