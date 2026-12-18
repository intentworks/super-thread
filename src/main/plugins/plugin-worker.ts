import { parentPort, workerData } from "node:worker_threads";
import { evaluatePlugin } from "./plugin-sandbox";

evaluatePlugin(workerData).then(
  result => parentPort!.postMessage({ result }),
  error => parentPort!.postMessage({ error: error instanceof Error ? error.message.slice(0, 300) : "Plugin failed" })
);
