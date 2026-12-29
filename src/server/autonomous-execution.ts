import { taskSession, type ObserveExecution } from "./codex-task-session";
import { SuperThreadMcp } from "../main/runtime/superthread-mcp";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import type { TaskResult, TaskText } from "../shared/tasks";
import type { AutonomousRun } from "../shared/server-mode";
import type { BusinessData } from "../main/application/server-data";
import type { CommandResult, WorkThread } from "../shared/domain";
import { interactiveLoginShellCommand, quoteShellArgument } from "../main/runtime/login-shell";

type Route = BusinessData["links"][number];
type Execute = (route: Route, prompt: string, signal: AbortSignal) => Promise<CommandResult>;

// Start the target account's shared daemon idempotently. Keep the proxy's
// binary protocol separate from startup output and never retry a submitted turn.
const proxy = interactiveLoginShellCommand(
  "codex app-server daemon start </dev/null 3>&- && exec codex app-server proxy >&3 3>&-",
) + " 3>&1 >&2";

function connect(route: Route, local: boolean, forward?: string) {
  if (local) return spawn("/bin/sh", ["-c", proxy], {cwd:route.path,stdio:"pipe"});
  if (!route.host || route.host.startsWith("-") || route.user?.startsWith("-"))
    throw new Error("The target Device has no usable SSH address.");
  const target = route.user ? `${route.user}@${route.host}` : route.host;
  const args = ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8"];
  // Keep the reverse listener tied to this proxy, even if the user enables SSH multiplexing.
  if (forward) args.push("-S", "none", "-o", "ExitOnForwardFailure=yes", "-R", forward);
  if (route.port) args.push("-p", String(route.port));
  args.push("--",target,`cd ${quoteShellArgument(route.path!)} && ${proxy}`);
  return spawn("ssh",args,{stdio:"pipe"});
}

export function routeExecution(
  serverDeviceId: string | undefined,
  route: Route,
  prompt: string,
  signal: AbortSignal,
  execute?: Execute,
  observe?: ObserveExecution,
  title?: string,
  currentThread?: () => WorkThread | undefined,
) {
  if (!serverDeviceId) throw new Error("Server Device identity is unavailable. Select a Server Device in Settings.");
  if (!route.deviceId || !route.path) throw new Error("The selected Workspace has no execution route.");
  const local = route.deviceId === serverDeviceId;
  if (!local && (route.transport !== "ssh" || !route.host))
    throw new Error("This Workspace is on another Device, but its Server-side SSH route is unavailable.");
  signal.throwIfAborted();
  if (execute) return execute(route, prompt, signal);
  const cwd = route.path;
  return runWithContext();

  async function runWithContext() {
    const token = randomBytes(32).toString("hex");
    const mcp = new SuperThreadMcp({ taskToken: token, currentThread: () => {
      if (signal.aborted) return;
      const thread = currentThread?.();
      return thread?.id === route.workThreadId ? thread : undefined;
    } });
    await mcp.start();
    try {
      signal.throwIfAborted();
      const port = local ? mcp.port! : randomInt(49152, 65536);
      const forward = local ? undefined : `127.0.0.1:${port}:127.0.0.1:${mcp.port}`;
      return await taskSession(connect(route, local, forward), cwd, prompt, signal, observe, title, { port, token });
    } finally {
      mcp.stop();
    }
  }
}

function localClock(now: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { day: `${values.year}-${values.month}-${values.day}`, time: `${values.hour}:${values.minute}` };
}

export function dueToday(now: Date, dailyTime: string, timeZone: string, lastScheduledDay?: string) {
  const current = localClock(now, timeZone);
  return current.time >= dailyTime && lastScheduledDay !== current.day ? current.day : undefined;
}

export function executionPrompt({ title, description }: Pick<TaskText, "title" | "description">) {
  return description ? `# ${title}\n\n${description}` : `# ${title}`;
}

// A successful turn can end with a question. Only clear completion signals
// may advance the batch. Keep the original answer for manual review.
export function taskOutcome(answer: string): TaskResult {
  const text = answer.trim();
  if (!text) throw Error("Codex returned no task result.");
  const summary = text.slice(0, 12000);
  const prose = text.replace(/```[\s\S]*?```/g, "").replace(/[*_#`]/g, "").trim();
  const blocked = /\b(blocked|cannot|can't|could not|couldn't|unable|incomplete|pending|partially|waiting for|need(?:s)? (?:your|approval|permission|more)|please (?:confirm|provide|approve))\b/i;
  const unfinished = /\b(?:not (?:yet )?(?:done|finished|complete[ds]?|implemented)|still (?:need|requires?)|approval required|more work remains)\b|[?？]\s*$/i;
  const needsInput = /阻塞|受阻|卡住|无法|不能|未完成|尚未|还没|待确认|部分完成|只完成|已完成部分|请(?:你|您)?(?:确认|提供|授权)|需要(?:你|您|授权|确认)/;
  const failed = /\b(?:failed|failure|unsuccessful)\b|失败/i;
  const completed = /^(?:(?:i|we)(?:'ve| have)?\s+)?(?:done|completed|finished|implemented|fixed|resolved|updated|added|created|removed|(?:the )?task (?:is )?completed?)\b/i;
  const done = /^(?:任务)?已(?:经)?(?:完成|实现|修复|更新|添加|创建|提交|解决|处理|部署)|^任务完成/;
  if (blocked.test(prose) || unfinished.test(prose) || needsInput.test(prose)) return { status: "blocked", summary, checks: [], reason: "Codex needs input or reported a blocker." };
  if (failed.test(prose)) return { status: "failed", summary, checks: [], reason: "Codex reported a failure." };
  if (completed.test(prose) || done.test(prose)) return { status: "completed", summary, checks: [], reason: null };
  return { status: "blocked", summary, checks: [], reason: "Completion unclear. Review the final answer before continuing." };
}

export function newRun(workThreadId: string, trigger: AutonomousRun["trigger"], now: Date): AutonomousRun {
  return { id: randomUUID(), workThreadId, trigger, status: "running", startedAt: now.toISOString() };
}
