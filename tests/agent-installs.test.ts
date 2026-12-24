import assert from "node:assert/strict";
import test from "node:test";
import { AgentInstalls } from "../src/main/application/agent-installs";
import { ProcessCommandRunner } from "../src/main/runtime/command-runner";

const agent = {
  id: "demo", name: "Demo", pluginId: "test", pluginRevision: "1", enabled: true,
  command: "demo", args: [], check: "demo --version", installCommand: "setup", installCheck: "demo --version"
};

test("installation progress is bounded, cancellable and isolated by device", async () => {
  const installs = new AgentInstalls(async (device, command, { signal, onOutput }) => {
    if (device === "a") {
      onOutput?.("x".repeat(9000) + "downloading");
      return new Promise<string>((_, reject) => signal!.addEventListener("abort", () => reject(signal!.reason)));
    }
    if (command === agent.check) assert.equal(installs.list(device)[0]?.stage, "Verifying");
    return "v1";
  });
  const first = installs.install("a", agent);
  assert.equal(installs.list("a")[0]?.output.length, 8192);
  assert.ok(installs.list("a")[0]?.output.endsWith("downloading"));
  await assert.rejects(installs.install("a", agent), /already in progress/);
  assert.throws(() => installs.clear("a", agent.id), /Cancel/);
  await installs.install("b", agent);
  assert.equal(installs.list("b")[0]?.stage, "Installed");
  installs.cancel("a", agent.id);
  await first;
  assert.equal(installs.list("a")[0]?.stage, "Cancelled");
  installs.clear("a", agent.id);
  assert.deepEqual(installs.list("a"), []);
});

test("installation failure identifies the stage and a retry starts fresh", async () => {
  let attempt = 0;
  const installs = new AgentInstalls(async (_, command) => {
    if (command === "setup" && ++attempt === 1) throw new Error("offline");
    return attempt === 2 ? "" : "v1";
  });
  await installs.install("a", agent);
  assert.match(installs.list("a")[0]?.error ?? "", /Installing failed.*offline/);
  await installs.install("a", agent);
  assert.match(installs.list("a")[0]?.error ?? "", /Verifying failed/);
  await installs.install("a", agent);
  assert.equal(installs.list("a")[0]?.error, undefined);
  assert.equal(installs.list("a")[0]?.stage, "Installed");
  assert.equal(await installs.install("a", { ...agent, enabled: false }), true);
  await assert.rejects(installs.install("a", { ...agent, installCommand: "" }), /unavailable/);
});

test("command progress streams both pipes and aborts without waiting for normal exit", async () => {
  const controller = new AbortController();
  let output = "";
  await assert.rejects(new ProcessCommandRunner().run(process.execPath,
    ["-e", "console.log('begin'); console.error('warning'); setInterval(()=>{}, 1000)"], {
      signal: controller.signal, timeoutMs: 5000,
      onOutput: chunk => {
        output += chunk;
        if (output.includes("begin") && output.includes("warning")) controller.abort();
      }
    }), /cancelled/);
  await assert.rejects(new ProcessCommandRunner().run(process.execPath, ["-e", "setInterval(()=>{}, 1000)"],
    { signal: new AbortController().signal, timeoutMs: 100 }), /timed out/);
});
