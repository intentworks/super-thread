import { createHash } from "node:crypto";
import type { DeviceConnection } from "../../shared/domain";
import { codexRecordingSource } from "./codex-recording-script";
import { DeviceCommandRunner } from "./command-runner";
import { remoteTerminalScript } from "./remote-terminal-script";

const pythonMissing = "[SuperThread] Terminal integration requires Python 3.";
const installed = "[SuperThread] Terminal scripts ready.";
const installCommand = `if command -v python3 >/dev/null 2>&1; then exec python3 -I -; fi; printf '%s\\n' '${pythonMissing}'`;

export type DeployTerminalScripts = (connection: DeviceConnection, source: string) => Promise<string>;
const deploy: DeployTerminalScripts = async (connection, source) => {
  const device = new DeviceCommandRunner(connection);
  return (await device.run("sh", ["-c", installCommand], { input: source, timeoutMs: 12_000 })).stdout;
};

export class TerminalScripts {
  readonly directory: string;
  private readonly source: string;
  private readonly deployments = new Map<string, Promise<boolean>>();

  constructor(planningSkill?: string, private readonly deployScripts = deploy) {
    const files = JSON.stringify({ "supervisor.py": remoteTerminalScript, "collector.py": codexRecordingSource(planningSkill) });
    const version = createHash("sha256").update(files).digest("hex").slice(0, 24);
    this.directory = `.superthread/integrations/terminal/${version}`;
    // The installer and both sources travel over stdin. Each completed file
    // becomes visible atomically, including when two app instances deploy it.
    this.source = `
import json, os, tempfile
from pathlib import Path

os.umask(0o077)
root = Path.home() / "${this.directory}"
root.mkdir(parents=True, exist_ok=True)
for name, source in json.loads(${JSON.stringify(files)}).items():
    path = root / name
    if path.is_file() and path.read_bytes() == source.encode("utf-8"):
        continue
    with tempfile.NamedTemporaryFile(dir=root, prefix=".install-", delete=False) as stream:
        temporary = stream.name
        try:
            stream.write(source.encode("utf-8"))
            stream.close()
            os.replace(temporary, path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
`;
  }

  private deviceKey(connection: DeviceConnection): string {
    return JSON.stringify([connection.deviceId, connection.transport, connection.config]);
  }

  forget(connection: DeviceConnection): void { this.deployments.delete(this.deviceKey(connection)); }

  ensure(connection: DeviceConnection): Promise<boolean> {
    const key = this.deviceKey(connection);
    const current = this.deployments.get(key);
    if (current) return current;
    const deployment = this.deployScripts(connection, this.source + `print("${installed}")\n`).then((output) => {
      if (output.endsWith(installed)) return true;
      if (output.endsWith(pythonMissing)) return false;
      throw new Error("The device did not confirm installation of the terminal scripts.");
    });
    this.deployments.set(key, deployment);
    const forgetOnFailure = () => {
      if (this.deployments.get(key) === deployment) this.deployments.delete(key);
    };
    void deployment.then((available) => { if (!available) forgetOnFailure(); }, forgetOnFailure);
    return deployment;
  }

  installRecording(connection: DeviceConnection): Promise<string> {
    return this.install(connection, "install");
  }

  async installPlanningSkill(connection: DeviceConnection): Promise<void> {
    await this.install(connection, "install-planning-skill");
  }

  private async install(connection: DeviceConnection, mode: "install" | "install-planning-skill"): Promise<string> {
    const output = await this.deployScripts(connection, this.source + `
import runpy, sys
sys.argv[1:] = [${JSON.stringify(mode)}]
runpy.run_path(str(root / "collector.py"), run_name="__main__")
`);
    if (output.endsWith(pythonMissing)) throw new Error(pythonMissing);
    return output;
  }
}
