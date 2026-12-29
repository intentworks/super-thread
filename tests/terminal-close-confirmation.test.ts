import assert from "node:assert/strict";
import test from "node:test";
import { requestTerminalClose, QuitDecision } from "../src/main/application/terminal-close-confirmation";

test("tab close returns running programs and inspection failures for an app confirmation", async () => {
  for (const inspection of [
    { running: ["Workspace / Terminal — sleep"], unchecked: [] },
    { running: [], unchecked: ["Workspace / Terminal — SSH unavailable"] }
  ]) {
    const killed: string[] = [];
    const service = {
      inspectTerminalPrograms: async (ids: string[]) => { assert.deepEqual(ids, ["terminal-1"]); return inspection; },
      killSession: async (id: string) => { killed.push(id); }
    };
    assert.deepEqual(await requestTerminalClose(service, "terminal-1"), inspection);
    assert.deepEqual(killed, []);
    assert.equal(await requestTerminalClose(service, "terminal-1", true), undefined);
    assert.deepEqual(killed, ["terminal-1"]);
  }
});

test("idle tab closes immediately and confirmed close skips another inspection", async () => {
  const inspected: string[][] = [];
  const killed: string[] = [];
  const service = {
    inspectTerminalPrograms: async (ids: string[]) => { inspected.push(ids); return { running: [], unchecked: [] }; },
    killSession: async (id: string) => { killed.push(id); }
  };
  assert.equal(await requestTerminalClose(service, "idle"), undefined);
  assert.equal(await requestTerminalClose(service, "confirmed", true), undefined);
  assert.deepEqual(inspected, [["idle"]]);
  assert.deepEqual(killed, ["idle", "confirmed"]);
});

test("only the current window and request can confirm quit, including after cancellation", async () => {
  const decision = new QuitDecision();
  const first = decision.wait(1, "one");
  decision.answer(2, "one", true);
  decision.answer(1, "one", "true");
  decision.answer(1, "one", false);
  assert.equal(await first, false);
  const second = decision.wait(1, "two");
  decision.answer(1, "one", false);
  decision.answer(1, "two", true);
  assert.equal(await second, true);
});
