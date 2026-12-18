import { spawn } from "node:child_process";

export interface BinaryCommandOptions {
  env?: NodeJS.ProcessEnv;
  input?: string;
  maxBytes: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}
export interface BinaryCommandRunner {
  run(program: string, args: string[], options: BinaryCommandOptions): Promise<Buffer>;
  stream(program: string, args: string[], options: BinaryStreamOptions, consume: (chunk: Buffer) => Promise<void>): Promise<void>;
}

type BinaryStreamOptions = Pick<BinaryCommandOptions, "env" | "input" | "signal">;

function commandError(program: string, code: number | null, stderr: string): Error {
  return new Error(code === 127 && stderr.includes("python3")
    ? "Python 3 is required on this device to access workspace files. Install python3 and retry."
    : stderr.trim() || `${program} exited with ${code}`);
}

/** A bounded byte channel; terminal/text command output must never carry file bytes. */
export class BinaryProcessRunner implements BinaryCommandRunner {
  run(program: string, args: string[], options: BinaryCommandOptions): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) { reject(new Error("File request cancelled")); return; }
      const child = spawn(program, args, { env: { ...process.env, ...options.env }, stdio: ["pipe", "pipe", "pipe"] });
      const chunks: Buffer[] = [];
      let size = 0, stderr = "", done = false;
      const finish = (error?: Error): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        if (error) {
          child.kill("SIGKILL");
          reject(error);
        } else resolve(Buffer.concat(chunks, size));
      };
      const abort = (): void => finish(new Error("File request cancelled"));
      const timer = setTimeout(() => finish(new Error("File request timed out. Check the SSH connection and retry.")), options.timeoutMs ?? 30_000);
      options.signal?.addEventListener("abort", abort, { once: true });
      child.stdout.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > options.maxBytes) finish(new Error(`File exceeds the ${Math.floor(options.maxBytes / 1024 / 1024)} MiB limit`));
        else if (!done) chunks.push(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8192); });
      child.stdin.on("error", () => { /* A failed SSH connection may close stdin first. */ });
      child.once("error", finish);
      child.once("close", (code) => finish(code === 0 ? undefined : commandError(program, code, stderr)));
      child.stdin.end(options.input);
    });
  }

  async stream(program: string, args: string[], options: BinaryStreamOptions, consume: (chunk: Buffer) => Promise<void>): Promise<void> {
    options.signal?.throwIfAborted();
    const child = spawn(program, args, { env: { ...process.env, ...options.env }, stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "", spawnError: Error | undefined;
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-8192); });
    child.stdin.on("error", () => { /* SSH may close stdin before reporting its error. */ });
    child.on("error", error => { spawnError = error; });
    const closed = new Promise<number | null>(resolve => child.once("close", resolve));
    const abort = (): void => { child.kill("SIGKILL"); };
    options.signal?.addEventListener("abort", abort, { once: true });
    child.stdin.end(options.input);
    try {
      for await (const chunk of child.stdout) {
        options.signal?.throwIfAborted();
        await consume(chunk);
      }
      const code = await closed;
      options.signal?.throwIfAborted();
      if (spawnError) throw spawnError;
      if (code !== 0) throw commandError(program, code, stderr);
    } catch (error) {
      abort();
      await closed;
      throw error;
    } finally {
      options.signal?.removeEventListener("abort", abort);
    }
  }
}
