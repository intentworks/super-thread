import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { Duplex } from "node:stream";
import type { Socket } from "node:net";
import WebSocket from "ws";
import { codexSessionIdSchema } from "../shared/tasks";
import type { CommandResult } from "../shared/domain";

export type ObserveExecution = (sessionId: string, activity?: string) => void;

export class UnconfirmedTurnError extends Error {}

type TaskNotification = {
  threadId?: string;
  turnId?: string;
  turn?: { id: string; status: string; error?: { message?: string } };
  item?: { type: string; phase?: string; text?: string; exitCode?: number };
};

// The proxy carries WebSocket bytes over stdin/stdout. No port is opened and
// SSH and local executions use the same protocol on the workspace device.
export function taskSession(
  child: ChildProcessWithoutNullStreams,
  cwd: string,
  prompt: string,
  signal: AbortSignal,
  observe?: ObserveExecution,
  title?: string,
  mcp?: { port: number; token: string },
): Promise<CommandResult> {
  return new Promise((resolve, reject) => {
    const transport = Duplex.from({ readable: child.stdout, writable: child.stdin });
    const socket = new WebSocket("ws://localhost/", {
      createConnection: () => transport as Socket,
      perMessageDeflate: false,
      maxPayload: 32 * 1024 * 1024,
    });
    let threadId: string | undefined;
    let turnId: string | undefined;
    let sent = false;
    let interrupted = false;
    let settled = false;
    let answer = "";
    let diagnostic = "";
    let stopping: Error | undefined;
    let timer = setTimeout(() => stop(new Error("Timed out connecting to the Codex daemon.")), 60000);
    const sentRequests = new Set<string>();
    const early: Array<{ method: string; params: TaskNotification }> = [];

    function send(id: string, method: string, params: object) {
      sentRequests.add(id);
      socket.send(JSON.stringify({ id, method, params }));
    }
    function finish(error?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      socket.terminate();
      if (child.exitCode === null) child.kill("SIGTERM");
      const failure = error ?? stopping;
      if (failure && mcp) failure.message = failure.message.replaceAll(mcp.token, "[redacted]");
      if (failure) reject(failure);
      else resolve({ stdout: answer, stderr: "", exitCode: 0 });
    }
    function cancel() {
      stop(new Error("Cancelled"));
    }
    function stop(reason: Error) {
      if (settled) return;
      if (!stopping) {
        stopping = reason;
        clearTimeout(timer);
        timer = setTimeout(
          () =>
            finish(new UnconfirmedTurnError("Codex interruption unconfirmed. Check the task session before retrying.")),
          15000,
        );
      }
      if (!sent) return finish();
      // Closing a proxy does not stop a daemon-owned turn. Wait for its
      // acknowledgement, even if cancellation arrived during turn/start.
      if (turnId && !interrupted && socket.readyState === WebSocket.OPEN) {
        interrupted = true;
        send("interrupt", "turn/interrupt", { threadId, turnId });
      }
    }
    function activity(item: TaskNotification["item"], done: boolean) {
      if (!threadId || !item) return;
      let message: string | undefined;
      if (item.type === "agentMessage" && done && typeof item.text === "string") {
        if (!item.phase || item.phase === "final_answer") answer = item.text;
        message = item.text.slice(0, 400);
      } else if (item.type === "commandExecution") {
        message = done ? (item.exitCode === 0 ? "Command finished" : "Command failed") : "Running a command";
      } else if (item.type === "fileChange") message = done ? "File changes applied" : "Editing files";
      else if (item.type === "mcpToolCall") message = done ? "Tool call finished" : "Calling a tool";
      if (message) observe?.(threadId, message);
    }
    function notification(method: string, params: TaskNotification) {
      if (!threadId || params?.threadId !== threadId || !sent) return;
      if (!["turn/completed", "item/started", "item/completed"].includes(method)) return;
      if (!turnId) {
        if (early.length >= 64) return stop(new Error("Too many notifications before Codex acknowledged the turn."));
        early.push({ method, params });
        return;
      }
      if (method === "turn/completed") {
        if (params.turn?.id !== turnId) return;
        if (params.turn.status !== "completed")
          return finish(stopping ?? new Error(params.turn.error?.message || "Codex turn interrupted."));
        if (!answer) return finish(new Error("Codex returned no task result."));
        finish();
      } else if (params.turnId === turnId) activity(params.item, method === "item/completed");
    }

    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      diagnostic = (diagnostic + chunk).slice(-1500);
    });
    const disconnected = () =>
      finish(
        sent
          ? new UnconfirmedTurnError(
              "Lost connection to the shared Codex session. Check the workspace before retrying.",
            )
          : new Error(
              "Could not connect to the shared Codex daemon. Update Codex on the execution device. " +
                diagnostic.trim(),
            ),
      );
    child.once("error", disconnected);
    child.once("close", disconnected);
    transport.on("error", disconnected);
    socket.on("error", disconnected);
    socket.once("close", disconnected);
    socket.once(
      "open",
      () =>
        !settled &&
        send("init", "initialize", {
          clientInfo: { name: "superthread", title: "SuperThread", version: "1.0.0" },
          capabilities: { experimentalApi: true },
        }),
    );
    socket.on("message", (bytes) => {
      if (settled) return;
      try {
        const { id, method, params, error, result } = JSON.parse(bytes.toString());
        if (method && id != null) {
          // No approval or input request may be accepted by the scheduler.
          socket.send(JSON.stringify({ id, error: { code: -32601, message: "Task client cannot approve requests." } }));
          return;
        }
        if (method) return notification(method, params);
        if (!sentRequests.delete(id)) return;
        if (id === "name") return;
        if (id === "interrupt" && error)
          return finish(new UnconfirmedTurnError("Could not interrupt Codex. Check the session before retrying."));
        if (error) return finish(new Error(error.message || "Codex rejected the task request."));
        if (id === "init") {
          socket.send(JSON.stringify({ method: "initialized" }));
          send("thread", "thread/start", {
            cwd,
            ephemeral: false,
            sandbox: "workspace-write",
            approvalPolicy: "never",
            ...(mcp && { config: { mcp_servers: { superthread: {
              url: `http://127.0.0.1:${mcp.port}/mcp`,
              http_headers: { Authorization: "Bearer " + mcp.token },
              enabled: true,
              required: true,
            } } } }),
          });
        } else if (id === "thread") {
          threadId = codexSessionIdSchema.parse(result?.thread?.id);
          observe?.(threadId);
          if (settled || stopping) return;
          if (title) send("name", "thread/name/set", { threadId, name: title });
          sent = true;
          send("turn", "turn/start", { threadId, input: [{ type: "text", text: prompt, text_elements: [] }] });
        } else if (id === "turn") {
          turnId = codexSessionIdSchema.parse(result?.turn?.id);
          if (stopping) stop(stopping);
          else {
            clearTimeout(timer);
            timer = setTimeout(() => stop(new Error("Task timed out.")), 4 * 60 * 60 * 1000);
          }
          for (const event of early.splice(0)) if (!settled) notification(event.method, event.params);
        } else if (id === "interrupt") finish();
      } catch (e) {
        stop(e instanceof Error ? e : new Error("Invalid Codex response."));
      }
    });
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
  });
}
