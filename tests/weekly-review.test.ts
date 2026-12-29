import assert from "node:assert/strict";
import test from "node:test";
import { codexActivityDays, localCalendarWeek } from "../src/shared/weekly-review";
import { weeklyCommitsSchema } from "../src/shared/contract";

test("calendar weeks start at local Monday midnight and cross years", () => {
  const sunday = localCalendarWeek(new Date(2027, 0, 3, 23, 59));
  assert.equal(sunday.firstDay, "2026-12-28");
  assert.equal(sunday.lastDay, "2027-01-03");
  const monday = localCalendarWeek(new Date(2027, 0, 4, 0, 0));
  assert.equal(monday.firstDay, "2027-01-04");
  assert.equal(sunday.end.getTime(), monday.start.getTime());
  assert.equal(localCalendarWeek(monday.start, -1).firstDay, sunday.firstDay);
  const spring = localCalendarWeek(new Date(2027, 2, 14, 15));
  assert.equal(spring.end.getHours(), 0);
  assert.equal(spring.lastDay, "2027-03-14");
  assert.ok(weeklyCommitsSchema.safeParse({ workspaceId: "ws", start: spring.start.getTime(), end: spring.end.getTime() }).success);
  assert.equal(weeklyCommitsSchema.safeParse({ workspaceId: "ws", start: 0, end: 10_000_000_000 }).success, false);
});

test("older Codex sessions use observed endpoints without filling in intervening days", () => {
  const record = { firstSeenAt: new Date(2026, 11, 25, 12).toISOString(), lastSeenAt: new Date(2026, 11, 29, 12).toISOString() };
  assert.deepEqual(codexActivityDays(record), ["2026-12-25", "2026-12-29"]);
  assert.deepEqual(codexActivityDays({ ...record, activityDays: ["2026-12-25", "2026-12-28", "2026-12-29"] }),
    ["2026-12-25", "2026-12-28", "2026-12-29"]);
});
