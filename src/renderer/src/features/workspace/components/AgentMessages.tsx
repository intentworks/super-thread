import {
  AssistantRuntimeProvider, MessagePrimitive, ThreadPrimitive, useAuiState,
  useExternalStoreRuntime, type ThreadMessageLike
} from "@assistant-ui/react";
import { StreamdownTextPrimitive } from "@assistant-ui/react-streamdown";
import { cjk } from "@streamdown/cjk";
import { Streamdown } from "streamdown";
import "streamdown/styles.css";
import { ArrowDown, Check, Copy } from "lucide-react";
import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { AgentPhase, AgentProgress, AgentTurn } from "@/shared/contract";

type Props = {
  turns: AgentTurn[];
  streaming?: AgentProgress & { question: string };
  onSend(text: string): Promise<void>;
  plan: (turn: AgentTurn) => ReactNode;
  before: ReactNode;
  after: ReactNode;
};
const Plans = createContext<(turn: AgentTurn) => ReactNode>(() => null);

// Model content cannot navigate the Electron window or fetch remote resources.
const markdown = {
  plugins: { cjk }, controls: false, skipHtml: true,
  allowedElements: ["p","em","strong","del","code","pre","blockquote","ul","li","ol","a","br","hr",
    "h1","h2","h3","h4","h5","h6","table","thead","tbody","tr","td","th","input"],
  components: {
    strong: ({children}: {children?: ReactNode}) => <strong>{children}</strong>,
    a: ({children, href}: {children?: ReactNode; href?: string}) =>
      <span className="agent-link">{children}{href && /^https?:\/\//i.test(href) && href !== children && <> ({href})</>}</span>,
    input: ({checked}: {checked?: boolean}) => <input type="checkbox" disabled checked={!!checked}/>,
  }
};

export function PlanMarkdown({text}: {text:string}) {
  return <div className="agent-markdown"><Streamdown {...markdown} mode="static">{text}</Streamdown></div>;
}

function MarkdownText() {
  return <StreamdownTextPrimitive {...markdown} defer className="agent-markdown"/>;
}

function UserMessage() {
  const turn = useAuiState(s => s.message.metadata.custom.turn as AgentTurn);
  return <MessagePrimitive.Root className="agent-question">
    {turn.focus && <small>{turn.focus}</small>}<p>{turn.question}</p>
  </MessagePrimitive.Root>;
}

function AssistantMessage() {
  const turn = useAuiState(s => s.message.metadata.custom.turn as AgentTurn);
  const running = useAuiState(s => s.message.status?.type === "running");
  const phase = useAuiState(s => s.message.metadata.custom.phase as AgentPhase | undefined);
  const plan = useContext(Plans);
  const [copied, setCopied] = useState(false);
  return <MessagePrimitive.Root className="agent-reply">
    {turn.answer && <MessagePrimitive.Parts components={{Text: MarkdownText}}/>}
    {!running && plan(turn)}
    {running && <small role="status">{phaseLabels[phase ?? "preparing"]}</small>}
    {!running && turn.answer && <button type="button" className="agent-copy" title="Copy Markdown"
      onMouseLeave={() => setCopied(false)} onBlur={() => setCopied(false)}
      onClick={async () => { await navigator.clipboard.writeText(turn.answer); setCopied(true); }}>
      {copied ? <Check size={12}/> : <Copy size={12}/>}{copied ? "Copied" : "Copy"}
    </button>}
  </MessagePrimitive.Root>;
}

const phaseLabels: Record<AgentPhase, string> = {
  preparing: "Preparing context…",
  starting: "Starting Codex…",
  connecting: "Connecting to Codex…",
  thinking: "Waiting for Codex’s response…",
  writing: "Writing…",
  "generating-plan": "Generating Work Threads…"
};

const convertMessage = (message: ThreadMessageLike) => message;
const components = { UserMessage, AssistantMessage };
function messagesFor(turn: AgentTurn, running = false, phase?: AgentPhase): ThreadMessageLike[] {
  const metadata = {custom: {turn, phase}};
  return [
    {id: turn.id + "-q", role: "user", content: turn.question, metadata},
    {id: turn.id, role: "assistant", content: turn.answer, metadata,
      status: running ? {type:"running"} : {type:"complete",reason:"stop"}}
  ];
}

export function AgentMessages({turns, streaming, before, after, plan, onSend}: Props) {
  const history = useMemo(() => turns.flatMap(t => messagesFor(t)), [turns]);
  const messages = useMemo(() => streaming
    ? [...history, ...messagesFor({...streaming, id:"pending"}, true, streaming.phase)] : history,
    [history, streaming?.question, streaming?.answer, streaming?.phase]);
  const runtime = useExternalStoreRuntime({
    messages, convertMessage, isRunning: !!streaming,
    onNew: message => onSend(message.content.map(part => part.type === "text" ? part.text : "").join(""))
  });
  return <AssistantRuntimeProvider runtime={runtime}>
    <ThreadPrimitive.Root className="agent-feed">
      <ThreadPrimitive.Viewport className="agent-scroll" aria-label="Conversation">
        <div className="agent-chat">
          {before}
          <Plans.Provider value={plan}><ThreadPrimitive.Messages components={components}/></Plans.Provider>
          {after}
        </div>
        <ThreadPrimitive.ScrollToBottom className="agent-jump icon-button" aria-label="Scroll to latest" title="Scroll to latest">
          <ArrowDown size={15}/>
        </ThreadPrimitive.ScrollToBottom>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  </AssistantRuntimeProvider>;
}
