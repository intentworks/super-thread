import type { DeviceConnection } from "../../shared/domain";
import { ProcessCommandRunner, type CommandRunner } from "../runtime/command-runner";
import { powerShellArgs, windowsPowerShell } from "../runtime/windows-powershell";

export class WindowsTerminalService {
  private startup?: Promise<void>;

  constructor(private readonly runner: CommandRunner = new ProcessCommandRunner()) {}

  usesPowerShell = (connection: DeviceConnection): boolean => connection.transport === "local";

  start(initialize: () => Promise<void>): Promise<void> {
    if (this.startup) return this.startup;
    this.startup = Promise.resolve().then(initialize).catch(error => {
      this.startup = undefined;
      throw error;
    });
    return this.startup;
  }

  async prepare(): Promise<void> {
    await this.runner.run(windowsPowerShell, powerShellArgs("$PSVersionTable.PSVersion.ToString()", false, false), { timeoutMs: 15_000 });
  }
}
