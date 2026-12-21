import assert from "node:assert/strict";
import test from "node:test";
import type { CodexSessionRecord } from "../src/shared/domain";
import { codexSessionGroups } from "../src/shared/codex-session";
import { localTodoDate } from "../src/shared/todos";

function record(id: string, lastSeenAt: string, projectId = "project"): CodexSessionRecord {
  return { codexSessionId: id, projectId, projectName: projectId, projectCode: projectId,
    deviceId: "device", deviceName: "Device", workspaceId: "workspace", workspaceName: "Workspace",
    terminalId: "terminal", cwd: "/tmp", firstSeenAt: "2020-01-01T00:00:00Z", lastSeenAt };
}

test("Codex sessions are grouped by local date and sorted newest first across projects without mutating records", () => {
  const records = Object.freeze([
    record("old", new Date(2026, 11, 18, 23).toISOString()),
    record("morning", new Date(2026, 11, 20, 9).toISOString()),
    record("newest", new Date(2026, 11, 20, 18).toISOString(), "other-project"),
    record("yesterday", new Date(2026, 11, 19, 23).toISOString())
  ]);
  const groups = codexSessionGroups(records);
  assert.deepEqual([...groups.keys()], ["2026-12-20", "2026-12-19", "2026-12-18"]);
  assert.deepEqual([...groups.values()].flat().map((item) => item.codexSessionId), ["newest", "morning", "yesterday", "old"]);
  assert.equal(records[0]?.codexSessionId, "old");
});

test("Codex grouping compares instants with timezone offsets and uses local calendar boundaries", () => {
  const records = [record("earlier", "2026-12-20T10:00:00+08:00"), record("later", "2026-12-20T03:00:00Z")];
  const groups = codexSessionGroups(records);
  assert.deepEqual([...groups.values()].flat().map((item) => item.codexSessionId), ["later", "earlier"]);
  for (const [day, entries] of groups) {
    for (const entry of entries) assert.equal(day, localTodoDate(new Date(entry.lastSeenAt)));
  }
});

test("Codex grouping keeps invalid dates last and breaks ties deterministically", () => {
  const a = record("a", "2026-12-20T00:00:00Z");
  const b = record("b", a.lastSeenAt);
  const invalid = record("invalid", "invalid");
  assert.deepEqual([...codexSessionGroups([invalid, b, a]).values()].flat(), [a, b, invalid]);
  assert.deepEqual([...codexSessionGroups([record("z", ""), invalid]).keys()], [undefined]);
  assert.equal(codexSessionGroups([]).size, 0);
});
