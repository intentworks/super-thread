import { agentSettingsSchema, parseLaunch, formatLaunch } from "../src/shared/plugins/agent-settings";
import assert from "node:assert/strict";
import test from "node:test";
import { createSessionSchema } from "../src/shared/contract";
import { manifestSchema } from "../src/shared/plugins/manifest";

test("plugin manifests can contribute Agent terminals without changing v1 actions", () => {
  const parsed = manifestSchema.parse({
    id: "example.agents", name: "Example Agents", version: "1.0.0", apiVersion: 1,
    main: "index.js", permissions: ["workspace.read"],
    contributes: {
      workspaceActions: [{ id: "summary", title: "Summary" }],
      agents: [{ id: "example.agent", name: "Example", command: "example", check: "example --version", args: [] }]
    }
  });
  assert.equal(parsed.contributes.agents[0]?.command, "example");
});

test("Agent sessions are mutually exclusive with custom terminal presets", () => {
  assert.equal(createSessionSchema.safeParse({ workspaceId: "w", agentId: "example.agent" }).success, true);
  assert.equal(createSessionSchema.safeParse({ workspaceId: "w", terminalPresetId: "p", agentId: "example.agent" }).success, false);
});

test("Agent settings validate commands and preserve literal launch arguments", () => {
  const settings = { pluginId: "superthread.agents", agentId: "feynman", launch: "feynman", enabled: false, install: "" };
  assert.equal(agentSettingsSchema.safeParse(settings).success, true);
  for (const launch of ["", "   ", "''", "tool 'unfinished", "tool\nother", "tool\0"]) {
    assert.equal(agentSettingsSchema.safeParse({ ...settings, launch }).success, false);
  }
  const args = ["", "user's profile", "a b", "$var", "a\\b"];
  assert.deepEqual(parseLaunch(formatLaunch({ command: "tool", args })), ["tool", ...args]);
});

test("custom Agents require a separate ID and a nonempty name", () => {
  const custom = { pluginId: "superthread.custom", agentId: "custom.12345678-1234-4321-abcd-123456789abc",
    name: " My assistant ", launch: "demo --profile test", install: "", enabled: true };
  assert.equal(agentSettingsSchema.parse(custom).name, "My assistant");
  for (const patch of [{ name: " " }, { name: "a\nb" }, { agentId: "feynman" }, { pluginId: "superthread.agents" }]) {
    assert.equal(agentSettingsSchema.safeParse({ ...custom, ...patch }).success, false);
  }
});
