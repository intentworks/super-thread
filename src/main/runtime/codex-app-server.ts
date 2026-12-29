import { agentTools, toolError } from "../application/work-tools";
import type { AgentPhase } from "../../shared/contract";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { interactiveLoginShellCommand, quoteShellArgument } from "./login-shell";

const failure = "Codex App Server failed. Check your CLI version, login and connection.";
function describe(value: unknown) {
  return /unauthorized|401|login required|not logged in|sign in/i.test(JSON.stringify(value) ?? "")
    ? "Sign in with codex login in a local terminal and retry." : failure;
}

export interface AgentSession {
  persistent?: boolean;
  selectionOnly?: boolean;
  analysisOnly?: boolean;
  threadId?: string;
  effort: "low" | "medium";
  context: Record<string, { kind: "application" | "untrusted"; value: string; name?: string }>;
  recoveryHistory: () => string | undefined;
  call: (tool: string, args: unknown) => unknown;
  started: number;
  submitted?: boolean;
}

export class CodexTurn {
  thread?: string;
  private base = 0;
  private resume?: string;
  private calls = 0;
  private proposed = false;
  private completed = false;
  private queries = 0;
  private submittedAt?: number;
  private firstText?: number;
  private acceptedAt?: number;
  private firstItemAt?: number;
  private reasoningAt?: number;
  private usage?: { inputTokens: number; cachedInputTokens: number; reasoningOutputTokens: number };
  private retries = 0;
  private lastRetryAt?: number;
  private firstRetryAt?: number;
  private retryStatus?: number;
  private mode: "new" | "resume" | "warm" = "new";
  private inputChars = 0;
  private contextChars = 0;
  private syncedContext?: string;
  private lookupChars = 0;
  private turn?: string;
  private messages = new Map<string, string>();

  constructor(private home: string, private role: string, private prompt: string,
    private send: (request: object) => void, private progress: (text: string) => void, private phase: (phase: AgentPhase) => void = () => {},
    private session?: AgentSession, private disabledServers: string[] = []) {}

  start(base = 0, loaded?: string, syncedContext?: string) {
    this.base = base;
    this.resume = this.session?.threadId;
    if (base === 0) {
      this.phase("starting");
      this.send({ id: 1, method: "initialize", params: {
        clientInfo: { name: "superthread", title: "SuperThread", version: "1.0.0" },
        capabilities: { experimentalApi: true }
      } });
    } else if (loaded && loaded === this.resume) {
      this.mode = "warm";
      this.syncedContext = syncedContext;
      this.submit(loaded);
    } else {
      if (loaded) this.send({id: "unsubscribe-" + base, method:"thread/unsubscribe", params:{threadId:loaded}});
      this.connect();
    }
  }

  private connect() {
    this.mode = this.resume ? "resume" : "new";
    this.phase("connecting");
    const servers = Object.fromEntries(this.disabledServers.map(name => [name, { enabled: false }]));
    this.send({ id: this.base + 2, method: this.resume ? "thread/resume" : "thread/start", params: {
      cwd: this.home, sandbox: "read-only", approvalPolicy: "never",
      developerInstructions: this.role, config: { mcp_servers: servers, web_search: "disabled" },
      ...(this.resume ? {threadId:this.resume, excludeTurns:true} : {
        ephemeral: this.session?.persistent !== true, dynamicTools: this.session?.selectionOnly ? [] : agentTools
      })
    } });
  }

  private submit(thread: string) {
    if (typeof thread !== "string" || !thread || (this.resume && this.resume !== thread)) throw new Error(failure);
    this.thread = thread;
    const text = this.prompt;
    // Omitting additionalContext retains the current set. A supplied map replaces it.
    // Recovery excerpts belong only to a fresh thread and never to user input.
    let additionalContext: AgentSession["context"] | undefined;
    if (this.session && JSON.stringify(this.session.context) !== this.syncedContext) {
      additionalContext = { ...this.session.context };
      const history = !this.resume && this.session.recoveryHistory();
      if (history) additionalContext.history = { kind: "untrusted", name: "restored_history", value: history };
      this.contextChars = JSON.stringify(additionalContext).length;
    }
    this.inputChars = text.length;
    this.submittedAt = performance.now();
    if (this.session) this.session.submitted = true;
    this.send({ id: this.base + 3, method: "turn/start", params: {
      ...(additionalContext && { additionalContext }),
      threadId: thread, effort: this.session?.effort ?? "low", input: [{ type: "text", text, text_elements: [] }]
    } });
  }

  timings() {
    const elapsed = (time?: number) => time == null || !this.session ? undefined : Math.round(time - this.session.started);
    return { mode: this.mode, effort: this.session?.effort, setupMs: elapsed(this.submittedAt),
      acceptedMs: elapsed(this.acceptedAt), firstItemMs: elapsed(this.firstItemAt), firstReasoningMs: elapsed(this.reasoningAt),
      ...this.usage,
      retries: this.retries, firstRetryMs: elapsed(this.firstRetryAt), lastRetryMs: elapsed(this.lastRetryAt),
      retryHttpStatus: this.retryStatus, firstTextMs: elapsed(this.firstText), totalMs: elapsed(performance.now()),
      inputChars: this.inputChars, contextChars: this.contextChars, lookupChars: this.lookupChars, queries: this.queries };
  }

  receive(line: string): string | undefined {
    if (!line.startsWith("{")) return;
    const { id, method, params, result, error } = JSON.parse(line);
    if (id != null && method) {
      if (method === "item/tool/call" && this.session && !this.session.selectionOnly && this.turn && !this.completed &&
          params?.turnId === this.turn && params.threadId === this.thread && !params.namespace &&
          agentTools.some(t => t.name === params.tool) && this.calls < 8) {
        this.calls++;
        const proposal = params.tool === "propose_work_threads" || params.tool === "propose_work_thread_change";
        const lookup = !proposal && params.tool !== "request_preview_confirmation";
        if (lookup) this.queries++;
        let text: string;
        let success = false;
        try {
          const data = this.session.call(params.tool, params.arguments);
          text = JSON.stringify(data);
          success = !(data && typeof data === "object" && "status" in data && data.status === "conflict");
          if (proposal && success) this.proposed = true;
        } catch (error) {
          text = JSON.stringify({ error: toolError(error) });
        }
        if (lookup) this.lookupChars += text.length;
        this.send({id, result:{success, contentItems:[{type:"inputText", text}]}});
        return;
      }
      // No other server requests (including approvals) are allowed.
      this.send({ id, error: { code: -32601, message: "Unsupported request" } });
      return;
    }
    if (id === "config" && this.base === 0 && !this.thread) {
      if (error || !result?.config) throw new Error("Could not read Codex configuration.");
      // Codex merges nested tables. An empty mcp_servers leaves inherited entries enabled.
      this.disabledServers.length = 0;
      this.disabledServers.push(...Object.keys(result.config.mcp_servers ?? {}));
      this.connect();
      return;
    }
    if (id != null && (typeof id !== "number" || id <= this.base || id > this.base + 3)) return;
    if (error) {
      // Only recover a missing history before submission. Never replay a submitted turn.
      if (id === this.base + 2 && this.resume && /no rollout found|thread (?:not found|does not exist)|unknown thread/i.test(error.message)) {
        this.resume = undefined;
        this.connect();
        return;
      }
      throw new Error(describe(error));
    }
    if (id === this.base + 1) {
      this.send({ method: "initialized" });
      this.send({id:"config", method:"config/read", params:{cwd:this.home, includeLayers:false}});
    } else if (id === this.base + 2) {
      this.submit(result?.thread?.id);
    } else if (id === this.base + 3) {
      this.acceptedAt = performance.now();
      this.turn = result?.turn?.id;
      if (!this.turn) throw new Error(failure);
      if (!this.messages.size) this.phase("thinking");
    } else if (this.thread && params?.threadId === this.thread) {
      const turnId = params.turnId ?? params.turn?.id;
      if (!turnId || (this.turn && turnId !== this.turn)) return;
      if (method === "thread/tokenUsage/updated") {
        const {inputTokens, cachedInputTokens, reasoningOutputTokens} = params.tokenUsage?.last ?? {};
        if ([inputTokens, cachedInputTokens, reasoningOutputTokens].every(Number.isSafeInteger)) {
          this.usage = {inputTokens, cachedInputTokens, reasoningOutputTokens};
        }
        return;
      }
      if (method === "error" && params.willRetry) {
        this.retries++;
        this.lastRetryAt = performance.now();
        this.firstRetryAt ??= this.lastRetryAt;
        const info = params.error?.codexErrorInfo;
        const status = info?.httpConnectionFailed?.httpStatusCode ?? info?.responseStreamConnectionFailed?.httpStatusCode;
        if (Number.isInteger(status)) this.retryStatus = status;
        return;
      }
      if (method === "item/started" && params.item?.type !== "userMessage") {
        this.firstItemAt ??= performance.now();
        if (params.item?.type === "reasoning") this.reasoningAt ??= performance.now();
        return;
      }
      if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
        const key = params.itemId;
        this.messages.set(key, (this.messages.get(key) ?? "") + params.delta);
      } else if (method === "item/completed" && params.item?.type === "agentMessage" && typeof params.item.text === "string") {
        this.messages.set(params.item.id, params.item.text);
      } else if (method === "turn/completed") {
        this.completed = true;
        if (params.turn.status !== "completed") throw new Error(describe(params.turn.error));
        const answer = this.text();
        if (!answer.trim() && !this.proposed) throw new Error("No response from Codex. Check your CLI version and login.");
        return answer;
      } else return;
      this.firstText ??= performance.now();
      this.progress(this.text());
    }
    return undefined;
  }

  private text() { return Array.from(this.messages.values()).join("\n\n"); }
}

// PersonalAgent serializes sends. Only the last active thread skips resume.
export class CodexServer {
  private child?: ChildProcessWithoutNullStreams;
  private disabledServers: string[] = [];
  private loaded?: string;
  private loadedContext?: string;
  private base = 0;
  private active?: { turn: CodexTurn; finish: (error?: Error, answer?: string) => void };

  close(error = new Error("Cancelled")) {
    const child = this.child;
    this.child = undefined;
    this.loaded = undefined;
    this.loadedContext = undefined;
    this.base = 0;
    if (child?.pid && child.exitCode === null) {
      try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ }
    }
    this.active?.finish(error);
  }

  private launch(home: string) {
    const command = "cd " + quoteShellArgument(home) + " && exec codex app-server --listen stdio:// " +
      "--disable shell_tool --disable apps --disable hooks --disable plugins --disable multi_agent " +
      "-c 'mcp_servers={}' -c 'web_search=\"disabled\"'";
    const child = spawn("/bin/sh", ["-c", interactiveLoginShellCommand(command)], { cwd: home, detached: true, stdio: "pipe" });
    this.child = child;
    let buffer = "", errors = "";
    const fail = (error: Error) => { if (this.child === child) this.close(error); };
    child.on("error", fail);
    child.stdin.on("error", () => fail(new Error(failure)));
    child.stderr.setEncoding("utf8").on("data", data => { errors = (errors + data).slice(-4000); });
    child.on("exit", code => fail(new Error(code === 127 ? "Codex CLI not found on this Mac." : describe(errors))));
    child.stdout.setEncoding("utf8").on("data", data => {
      buffer += data;
      if (buffer.length > 32_000_000) return fail(new Error("Codex event too large."));
      let end: number;
      while (this.child === child && (end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const answer = this.active?.turn.receive(line);
          if (answer !== undefined) this.active?.finish(undefined, answer);
        } catch (error) { fail(error instanceof SyntaxError ? new Error(failure) : error as Error); }
      }
    });
    return child;
  }

  reply(home: string, role: string, prompt: string, signal: AbortSignal, progress: (text:string) => void,
    phase: (phase: AgentPhase) => void, session: AgentSession) {
    signal.throwIfAborted();
    if (this.active) throw new Error("Personal Agent is busy.");
    const child = this.child ?? this.launch(home);
    return new Promise<string>((resolve, reject) => {
      let refresh: ReturnType<typeof setTimeout> | undefined;
      let preview = "";
      const timer = setTimeout(() => this.close(new Error("Codex timed out. Try again.")), 240000);
      const cancel = () => this.close();
      signal.addEventListener("abort", cancel, { once: true });
      const turn = new CodexTurn(home, role, prompt,
        request => child.stdin.write(JSON.stringify(request) + "\n"),
        text => {
          if (text.length > 2_000_000) throw new Error("Codex response too large. Narrow your question.");
          const first = !preview;
          preview = text;
          if (first) progress(text);
          else if (!refresh) refresh = setTimeout(() => {
            refresh = undefined;
            progress(preview);
          }, 40);
        }, phase, session, this.disabledServers);
      const slow = setTimeout(() => {
        if (!preview) console.info("Personal Agent waiting for first text", turn.timings());
      }, 15000);
      this.active = {turn, finish: (error, answer) => {
        this.active = undefined;
        clearTimeout(timer);
        clearTimeout(slow);
        clearTimeout(refresh);
        signal.removeEventListener("abort", cancel);
        console.info("Personal Agent timing", { ...turn.timings(), success: !error });
        if (error) return reject(error);
        this.loaded = session.threadId = turn.thread;
        this.loadedContext = JSON.stringify(session.context);
        this.base += 3;
        resolve(answer!);
      }};
      try { turn.start(this.base, this.loaded, this.loadedContext); }
      catch (error) { this.close(error as Error); }
    });
  }
}
