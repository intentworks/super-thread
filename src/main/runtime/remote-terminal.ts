import { quoteShellArgument } from "./login-shell";
import { remoteTerminalScript } from "./remote-terminal-script";

export const REMOTE_HEARTBEAT_MS = 5_000;
export const REMOTE_LEASE_SECONDS = 30;

/** One transport, with control messages consumed before bytes reach the shell PTY. */
export function remoteTerminalCommand(command: string, token: string): string {
  const source = Buffer.from(remoteTerminalScript).toString("base64");
  const loader = `import base64; exec(compile(base64.b64decode('${source}'), '<superthread-terminal>', 'exec'))`;
  return `if command -v python3 >/dev/null 2>&1; then exec python3 -c ${quoteShellArgument(loader)} ${quoteShellArgument(`superthread-terminal;${token};`)} ${quoteShellArgument(command)} ${REMOTE_LEASE_SECONDS}; else echo '[SuperThread] Remote terminal cleanup requires Python 3. Install python3 on this device and reconnect.' >&2; exit 127; fi`;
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
