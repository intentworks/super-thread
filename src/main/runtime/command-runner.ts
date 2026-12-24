import { spawn } from "node:child_process";
import { sshAuthenticationArgs, sshEnvironment } from "./ssh-auth";
import type { CommandResult, DeviceConnection } from "../../shared/domain";

export interface CommandProgress {
  signal?: AbortSignal;
  onOutput?: (chunk: string) => void;
}

interface CommandOptions extends CommandProgress { outputEncoding?: "auto"; cwd?: string; timeoutMs?: number; preserveOutput?: boolean; env?: NodeJS.ProcessEnv; input?: string }

export interface CommandRunner {
  run(program: string, args: string[], options?: CommandOptions): Promise<CommandResult>;
}

/** Windows system commands can return UTF-16LE even when redirected to a pipe. */
export function decodeCommandOutput(buffer: Buffer): string {
  const utf16 = buffer[0] === 0xff && buffer[1] === 0xfe ||
    buffer.subarray(0, 256).some((byte, index) => index % 2 === 1 && byte === 0);
  return buffer.toString(utf16 ? "utf16le" : "utf8").replace(/^\uFEFF/, "");
}

export class ProcessCommandRunner implements CommandRunner {
  run(program: string, args: string[], options: CommandOptions = {}): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const { signal, onOutput } = options;
      signal?.throwIfAborted();
      const grouped = !!signal && process.platform !== "win32";
      const child = spawn(program, args, {
        detached: grouped, windowsHide: true,
        cwd: options.cwd, env: { ...process.env, ...options.env },
        stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      const timeout = options.timeoutMs ?? 120_000;
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      };
      const stop = (reason: Error) => {
        cleanup();
        // An installer may leave descendants holding the output pipes open.
        if (grouped && child.pid) {
          try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
        } else child.kill("SIGKILL");
        child.stdout!.destroy();
        child.stderr!.destroy();
        reject(reason);
      };
      const cancel = () => stop(new Error("Installation cancelled"));
      const timer = setTimeout(() => {
        if (signal) stop(new Error(`Command timed out after ${timeout / 1000} seconds`));
        else child.kill("SIGTERM");
      }, timeout);
      signal?.addEventListener("abort", cancel, { once: true });
      if (options.outputEncoding === "auto") {
        child.stdout!.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
        child.stderr!.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
      } else {
        child.stdout!.setEncoding("utf8").on("data", (chunk: string) => {
          stdout = onOutput ? (stdout + chunk).slice(-8192) : stdout + chunk;
          onOutput?.(chunk);
        });
        child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
          stderr = onOutput ? (stderr + chunk).slice(-8192) : stderr + chunk;
          onOutput?.(chunk);
        });
      }
      child.once("error", (error) => { cleanup(); reject(error); });
      child.once("close", (code) => {
        cleanup();
        if (options.outputEncoding === "auto") {
          stdout = decodeCommandOutput(Buffer.concat(stdoutChunks));
          stderr = decodeCommandOutput(Buffer.concat(stderrChunks));
        }
        const result = { stdout: options.preserveOutput ? stdout : stdout.trim(), stderr: stderr.trim(), exitCode: code ?? 1 };
        if (result.exitCode === 0) resolve(result);
        else reject(new Error(`${program} exited with ${result.exitCode}${result.stderr || result.stdout ? `\n${result.stderr || result.stdout}` : ""}`));
      });
      // SSH can exit before consuming stdin. Its exit status and stderr carry the cause.
      child.stdin?.on("error", () => {});
      child.stdin?.end(options.input);
    });
  }
}

const quote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

export class DeviceCommandRunner implements CommandRunner {
  constructor(
    private readonly connection: DeviceConnection,
    private readonly processRunner: CommandRunner = new ProcessCommandRunner()
  ) {}

  run(program: string, args: string[], options: Omit<CommandOptions, "env"> = {}): Promise<CommandResult> {
    if (this.connection.transport === "local") return this.processRunner.run(program, args, options);
    const config = this.connection.config;
    const target = config.user ? `${config.user}@${config.host}` : String(config.host);
    const remote = `${options.cwd ? `cd ${quote(options.cwd)} && ` : ""}${[program, ...args].map(quote).join(" ")}`;
    const sshArgs = [...sshAuthenticationArgs(this.connection), "-o", "ConnectTimeout=5"];
    if (options.input !== undefined) sshArgs.push("-T");
    if (config.port) sshArgs.push("-p", String(config.port));
    sshArgs.push(target, remote);
    return this.processRunner.run("ssh", sshArgs, {
      ...(options.signal && { signal: options.signal }), ...(options.onOutput && { onOutput: options.onOutput }),
      timeoutMs: options.timeoutMs, preserveOutput: options.preserveOutput,
      env: sshEnvironment(this.connection), input: options.input
    });
  }
}
