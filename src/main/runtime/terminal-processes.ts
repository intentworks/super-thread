import { basename } from "node:path";

export const terminalProcessArgs = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "stat=", "-o", "comm="];
export const terminalForegroundProcessArgs = ["-A", "-o", "pid=", "-o", "ppid=", "-o", "pgid=", "-o", "tpgid=", "-o", "stat=", "-o", "comm="];
const shells = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "csh", "nu", "powershell.exe"]);

/** The root is the login shell; descendants include foreground, background and stopped jobs. */
export function terminalPrograms(output: string, rootPid: number): string[] {
  const processes = output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    // macOS falls back to a parenthesized short name when the executable path is unavailable.
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), state: match[3]!, name: basename(match[4]!).replace(/^\((.*)\)$/, "$1").replace(/^-/, "") }] : [];
  });
  const root = processes.find((item) => item.pid === rootPid);
  if (!root) throw new Error("Terminal shell was not found in the process snapshot");
  const descendants = new Set([rootPid]);
  let size: number;
  do {
    size = descendants.size;
    for (const item of processes) if (descendants.has(item.parent)) descendants.add(item.pid);
  } while (descendants.size !== size);
  return [...new Set(processes.filter((item) => descendants.has(item.pid)
    && !/^[ZX]/.test(item.state)
    && (item.pid !== rootPid || !shells.has(item.name.toLowerCase()))).map((item) => item.name))];
}

/** Only jobs owning the terminal's foreground group block the original shell prompt. */
export function terminalForegroundPrograms(output: string, rootPid: number): string[] {
  const processes = output.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    return match ? [{ pid: Number(match[1]), parent: Number(match[2]), group: Number(match[3]), foreground: Number(match[4]), state: match[5]!,
      name: basename(match[6]!).replace(/^\((.*)\)$/, "$1").replace(/^-/, "") }] : [];
  });
  const root = processes.find((item) => item.pid === rootPid);
  if (!root) throw new Error("Terminal shell was not found in the foreground process snapshot");
  if (root.foreground <= 0) throw new Error("Terminal foreground process group is unavailable");
  if (root.foreground === root.group) return [];
  const descendants = new Set([rootPid]);
  let size: number;
  do {
    size = descendants.size;
    for (const item of processes) if (descendants.has(item.parent)) descendants.add(item.pid);
  } while (descendants.size !== size);
  return [...new Set(processes.filter((item) => item.pid !== rootPid && descendants.has(item.pid)
    && item.group === root.foreground && !/^[TtZX]/.test(item.state)).map((item) => item.name))];
}

/** Startup and PID announcements on the existing SSH PTY. */
export class TerminalPidDecoder {
  private pending = "";
  readonly prefix: string;
  constructor(token: string, private readonly receive: (pid: number) => void, private readonly ready?: () => void) {
    this.prefix = `\x1b]777;superthread-terminal;${token};`;
  }
  feed(chunk: string): string {
    this.pending += chunk;
    let output = "";
    for (;;) {
      const start = this.pending.indexOf(this.prefix);
      if (start < 0) {
        let keep = Math.min(this.pending.length, this.prefix.length - 1);
        while (keep > 0 && !this.prefix.startsWith(this.pending.slice(-keep))) keep--;
        output += this.pending.slice(0, this.pending.length - keep);
        this.pending = this.pending.slice(this.pending.length - keep);
        return output;
      }
      output += this.pending.slice(0, start);
      this.pending = this.pending.slice(start);
      const end = this.pending.indexOf("\x07", this.prefix.length);
      if (end < 0) {
        if (this.pending.length > 256) this.pending = "";
        return output;
      }
      const value = this.pending.slice(this.prefix.length, end);
      this.pending = this.pending.slice(end + 1);
      if (value === "ready") this.ready?.();
      else if (/^[1-9]\d{0,9}$/.test(value)) this.receive(Number(value));
    }
  }
}
