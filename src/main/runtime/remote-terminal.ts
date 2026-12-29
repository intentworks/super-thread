import type { GitTrackingEnvironment } from "./git-commit-tracking";
import { quoteShellArgument } from "./login-shell";
import type { SuperThreadMcpTerminal } from "./superthread-mcp";

export const REMOTE_HEARTBEAT_MS = 5_000;
export const REMOTE_LEASE_SECONDS = 30;

/** One transport, with control messages consumed before bytes reach the shell PTY. */
export function remoteTerminalCommand(directory: string, nonce: string): string {
  return `if command -v python3 >/dev/null 2>&1; then exec python3 -I "$HOME/${directory}/supervisor.py" ${quoteShellArgument(`superthread-terminal;${nonce};`)} ${REMOTE_LEASE_SECONDS}; else echo '[SuperThread] Remote terminal cleanup requires Python 3. Install python3 on this device and reconnect.' >&2; exit 127; fi`;
}

interface RemoteTerminalStart {
  cols: number;
  rows: number;
  record: boolean;
  token?: string;
  document?: SuperThreadMcpTerminal;
  resumeId?: string;
  command?: string;
  gitEnvironment?: GitTrackingEnvironment;
}

export function remoteTerminalStart(nonce: string, config: RemoteTerminalStart): string {
  return `\x1esuperthread-terminal;${nonce};init;${JSON.stringify(config)}\n`;
}

export function remoteTerminalInput(data: string): string {
  const bytes = Buffer.from(data);
  let frames = "";
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    frames += JSON.stringify(["input", bytes.subarray(offset, offset + 4096).toString("base64")]) + "\n";
  }
  return frames;
}

export function remoteTerminalControl(type: "ping" | "close" | "resize", ...values: number[]): string {
  return JSON.stringify([type, ...values]) + "\n";
}
