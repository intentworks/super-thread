import type { ConfiguredAgent } from "../../shared/plugins/agent-settings";
import type { AgentInstallState } from "../../shared/plugins/contract";
import type { CommandProgress } from "../runtime/command-runner";

type Run = (deviceId: string, command: string, progress: CommandProgress) => Promise<string>;

export class AgentInstalls {
  private readonly jobs = new Map<string, { deviceId: string; state: AgentInstallState; controller?: AbortController }>();

  constructor(private readonly run: Run) {}

  list(deviceId: string): AgentInstallState[] {
    return [...this.jobs.values()].filter(job => job.deviceId === deviceId).map(job => ({ ...job.state }));
  }

  clear(deviceId: string, agentId: string) {
    const key = JSON.stringify([deviceId, agentId]);
    if (this.jobs.get(key)?.controller) throw new Error("Cancel the installation before editing this Agent.");
    this.jobs.delete(key);
  }

  cancel(deviceId: string, agentId: string) {
    this.jobs.get(JSON.stringify([deviceId, agentId]))?.controller?.abort();
  }

  shutdown() {
    for (const job of this.jobs.values()) job.controller?.abort();
  }

  async install(deviceId: string, agent: ConfiguredAgent) {
    const key = JSON.stringify([deviceId, agent.id]);
    if (this.jobs.get(key)?.controller) throw new Error("Installation already in progress");
    if (!agent.installCommand) throw new Error("Automatic installation unavailable");
    const controller = new AbortController();
    const { signal } = controller;
    const state: AgentInstallState = { agentId: agent.id, startedAt: Date.now(), stage: "Installing", output: "" };
    this.jobs.set(key, { deviceId, state, controller });
    try {
      await this.run(deviceId, agent.installCommand, {
        signal, onOutput: chunk => { state.output = (state.output + chunk).slice(-8192); }
      });
      signal.throwIfAborted();
      state.stage = "Verifying";
      const output = await this.run(deviceId, agent.installCheck, { signal });
      if (!output.trim()) throw new Error(`${agent.name} installation could not be verified`);
      if (agent.check !== agent.installCheck) await this.run(deviceId, agent.check, { signal });
      signal.throwIfAborted();
      state.stage = "Installed";
      state.output = "";
      return true;
    } catch (cause) {
      if (signal.aborted) state.stage = "Cancelled";
      else {
        state.error = `${state.stage} failed. ${cause instanceof Error ? cause.message : String(cause)}`;
        state.stage = "Failed";
      }
      return false;
    } finally {
      this.jobs.set(key, { deviceId, state });
    }
  }
}
