import type { Worker, WorkerOptions } from "node:worker_threads";
import type { ActionResult } from "../../../plugins/sdk";
import type { PluginJob } from "./plugin-sandbox";
import { actionResultSchema } from "../../shared/plugins/manifest";

export class PluginRuntime {
  private readonly workers = new Set<Worker>();

  constructor(private readonly start: (options: WorkerOptions) => Worker) {}

  async execute(job: PluginJob, signal?: AbortSignal): Promise<ActionResult | null> {
    if (signal?.aborted) throw new Error("Plugin action cancelled");
    if (this.workers.size >= 4) throw new Error("Too many plugins running. Try again shortly.");
    const worker = this.start({ workerData: job });
    this.workers.add(worker);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abort: (() => void) | undefined;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(new Error("Plugin action cancelled"));
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(() => reject(new Error("Plugin timed out")), 3000);
        worker.once("error", reject);
        worker.once("exit", () => reject(new Error("Plugin worker stopped")));
        worker.once("message", ({ error, result }) => {
          if (error) return reject(new Error(error));
          if (!job.invocation && result === null) return resolve(null);
          const parsed = actionResultSchema.safeParse(result);
          if (!parsed.success) return reject(new Error("Invalid plugin result"));
          resolve(parsed.data);
        });
      });
    } finally {
      clearTimeout(timer);
      if (abort) signal?.removeEventListener("abort", abort);
      try { await worker.terminate(); }
      finally { this.workers.delete(worker); }
    }
  }

  shutdown(): void {
    for (const worker of this.workers) void worker.terminate();
  }
}
