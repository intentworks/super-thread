import assert from "node:assert/strict";
import test from "node:test";
import { chatDateLabel } from "../src/renderer/src/features/workspace/agent-chat-dates";

test("chat headings use local calendar days and zero-padded dates", () => {
  const today = new Date(2026, 2, 10, 0, 1);
  assert.equal(chatDateLabel(new Date(2026, 2, 10).getTime(), today), "今天");
  assert.equal(chatDateLabel(new Date(2026, 2, 9, 23, 59).getTime(), today), "昨天");
  assert.equal(chatDateLabel(new Date(2026, 2, 8, 23, 59).getTime(), today), "03-08");
  assert.equal(chatDateLabel(new Date(2025, 2, 8).getTime(), today), "2025-03-08");
});

test("yesterday takes precedence over the year on New Year's Day", () => {
  const today = new Date(2027, 0, 1);
  assert.equal(chatDateLabel(new Date(2026, 11, 31).getTime(), today), "昨天");
  assert.equal(chatDateLabel(new Date(2026, 11, 30).getTime(), today), "2026-12-30");
});
