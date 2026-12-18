import { spawn } from "node:child_process";
import { sshAuthenticationArgs, sshEnvironment } from "./ssh-auth";
import type { CommandResult, DeviceConnection } from "../../shared/domain";

interface CommandOptions { cwd?: string; timeoutMs?: number; preserveOutput?: boolean; env?: NodeJS.ProcessEnv; input?: string }

export interface CommandRunner {
  run(program: string, args: string[], options?: CommandOptions): Promise<CommandResult>;
}

export class ProcessCommandRunner implements CommandRunner {
  run(program: string, args: string[], options: CommandOptions = {}): Promise<CommandResult> {
    return new Promise((resolve, reject) => {
      const child = spawn(program, args, {
        cwd: options.cwd, env: { ...process.env, ...options.env },
        stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"]
      });
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => child.kill("SIGTERM"), options.timeoutMs ?? 120_000);
      child.stdout!.on("data", (chunk) => { stdout += chunk.toString(); });
      child.stderr!.on("data", (chunk) => { stderr += chunk.toString(); });
      child.once("error", (error) => { clearTimeout(timer); reject(error); });
      child.once("close", (code) => {
        clearTimeout(timer);
        const result = { stdout: options.preserveOutput ? stdout : stdout.trim(), stderr: stderr.trim(), exitCode: code ?? 1 };
        if (result.exitCode === 0) resolve(result);
        else reject(new Error(result.stderr || `${program} exited with ${result.exitCode}`));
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
    return this.processRunner.run("ssh", sshArgs, { timeoutMs: options.timeoutMs, preserveOutput: options.preserveOutput, env: sshEnvironment(this.connection), input: options.input });
  }
}
