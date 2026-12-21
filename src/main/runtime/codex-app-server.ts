import type { AgentPhase } from "../../shared/contract";
import { spawn } from "node:child_process";
import { interactiveLoginShellCommand, quoteShellArgument } from "./login-shell";

const failure = "Codex App Server failed. Check your CLI version, login and connection.";
function describe(value: unknown) {
  return /unauthorized|401|login required|not logged in|sign in/i.test(JSON.stringify(value) ?? "")
    ? "Sign in with codex login in a local terminal and retry." : failure;
}

// One private stdio transport per reply. SuperThread owns history and supplies
// context on each turn, so Codex never needs to resume or persist this thread.
export class CodexTurn {
  private thread?: string;
  private turn?: string;
  private messages = new Map<string, string>();

  constructor(private home: string, private role: string, private prompt: string,
    private send: (request: object) => void, private progress: (text: string) => void, private phase: (phase: AgentPhase) => void = () => {}) {}

  start() {
    this.send({ id: 1, method: "initialize", params: { clientInfo: { name: "superthread", title: "SuperThread", version: "1.0.0" } } });
  }

  receive(line: string): string | undefined {
    if (!line.startsWith("{")) return;
    const { id, method, params, result, error } = JSON.parse(line);
    if (id != null && method) {
      // Never grant server requests for tools, commands, credentials or approvals.
      this.send({ id, error: { code: -32601, message: "Unsupported request" } });
      return;
    }
    if (error) throw new Error(describe(error));
    if (id === 1) {
      this.phase("connecting");
      this.send({ method: "initialized" });
      this.send({ id: 2, method: "thread/start", params: {
        cwd: this.home, ephemeral: true, sandbox: "read-only", approvalPolicy: "never",
        developerInstructions: this.role, config: { mcp_servers: {}, web_search: "disabled" }
      } });
    } else if (id === 2) {
      this.thread = result?.thread?.id;
      if (!this.thread) throw new Error(failure);
      this.send({ id: 3, method: "turn/start", params: {
        threadId: this.thread, input: [{ type: "text", text: this.prompt, text_elements: [] }]
      } });
    } else if (id === 3) {
      this.turn = result?.turn?.id;
      if (!this.turn) throw new Error(failure);
      if (!this.messages.size) this.phase("thinking");
    } else if (this.thread && params?.threadId === this.thread) {
      const turnId = params.turnId ?? params.turn?.id;
      if (!turnId || (this.turn && turnId !== this.turn)) return;
      if (method === "item/agentMessage/delta" && typeof params.delta === "string") {
        const key = params.itemId;
        this.messages.set(key, (this.messages.get(key) ?? "") + params.delta);
      } else if (method === "item/completed" && params.item?.type === "agentMessage" && typeof params.item.text === "string") {
        this.messages.set(params.item.id, params.item.text);
      } else if (method === "turn/completed") {
        if (params.turn.status !== "completed") throw new Error(describe(params.turn.error));
        const answer = this.text();
        if (!answer.trim()) throw new Error("No response from Codex. Check your CLI version and login.");
        return answer;
      } else return;
      this.progress(this.text());
    }
    return undefined;
  }

  private text() { return Array.from(this.messages.values()).join("\n\n"); }
}

export function streamCodex(home: string, role: string, prompt: string, signal: AbortSignal, progress: (text:string) => void, phase: (phase: AgentPhase) => void = () => {}) {
  signal.throwIfAborted();
  phase("starting");
  return new Promise<string>((resolve, reject) => {
    const command = "cd " + quoteShellArgument(home) + " && exec codex app-server --listen stdio:// " +
      "--disable shell_tool --disable apps --disable hooks --disable plugins --disable multi_agent " +
      "-c 'mcp_servers={}' -c 'web_search=\"disabled\"'";
    const child = spawn("/bin/sh", ["-c", interactiveLoginShellCommand(command)], { cwd: home, detached: true, stdio: "pipe" });
    let buffer = "", errors = "", closed = false, preview = "";
    let refresh: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => finish(new Error("Codex timed out. Try again.")), 240000);
    const cancel = () => finish(new Error("Cancelled"));
    function finish(error?: Error, value?: string) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      clearTimeout(refresh);
      signal.removeEventListener("abort", cancel);
      child.stdin.end();
      if (child.pid && child.exitCode === null) {
        try { process.kill(-child.pid, "SIGKILL"); } catch { /* Already exited. */ }
      }
      if (error) reject(error);
      else resolve(value!);
    }
    signal.addEventListener("abort", cancel, { once: true });
    const turn = new CodexTurn(home, role, prompt,
      request => child.stdin.write(JSON.stringify(request) + "\n"),
      text => {
        if (text.length > 2_000_000) throw new Error("Codex response too large. Narrow your question.");
        preview = text;
        if (!refresh) refresh = setTimeout(() => {
          refresh = undefined;
          if (!closed) progress(preview);
        }, 40);
      }, phase);
    child.on("error", e => finish(e));
    child.stdin.on("error", () => finish(new Error(failure)));
    child.stderr.setEncoding("utf8").on("data", data => { errors = (errors + data).slice(-4000); });
    child.on("close", code => finish(new Error(code === 127 ? "Codex CLI not found on this Mac." : describe(errors))));
    child.stdout.setEncoding("utf8").on("data", data => {
      buffer += data;
      if (buffer.length > 8_000_000) return finish(new Error("Codex event too large."));
      let end: number;
      while (!closed && (end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        try {
          const answer = turn.receive(line);
          if (answer !== undefined) finish(undefined, answer);
        } catch (error) { finish(error instanceof SyntaxError ? new Error(failure) : error as Error); }
      }
    });
    turn.start();
  });
}
