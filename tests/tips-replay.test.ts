import { test } from "node:test";
import assert from "node:assert/strict";
import { modes, prediction, replay, scores } from "./fixtures/tips/replay";
import type { Row } from "./fixtures/tips/replay";

test("ST-15–18 paired offline replay checks the first suggestion, its basis and abstention", async () => {
  const rows = await replay();
  assert.equal(rows.length, 80);
  assert.equal(new Set(rows.map((r) => r.id)).size, 80);
  assert.equal(new Set(rows.map((r) => r.id.split("/")[0])).size, 8);
  assert.ok(rows.every((r) => r.calls <= 1));
  for (const row of rows)
    assert.equal(row.answers.memory, row.expected, row.id);
  for (const mode of modes) assert.equal(scores(rows, mode).total, 80);
  assert.ok(scores(rows, "state").falsePromptRate! > 0);
  assert.ok(scores(rows, "memory").correct >= scores(rows, "excerpt").correct);
});

test("scores distinguish a wrong source, help, harm, silence and missing denominators", () => {
  const wrong = prediction(
    {
      progress: "",
      suggestions: [
        {
          tipId: "sample",
          revision: 0,
          kind: "step",
          action: "OK",
          why: "OK",
          source: "wrong Todo",
        },
      ],
      related: [],
    },
    ["correct Todo"],
  );
  assert.equal(wrong, "wrongSource");
  const rows: Row[] = [
    {
      id: "1",
      calls: 1,
      expected: "step",
      answers: {
        memory: wrong,
        excerpt: "step",
        flat: "step",
        state: "silent",
      },
    },
    {
      id: "2",
      calls: 1,
      expected: "silent",
      answers: {
        memory: "silent",
        excerpt: "step",
        flat: "step",
        state: "silent",
      },
    },
  ];
  const result = scores(rows, "memory");
  assert.equal(result.helped, 1);
  assert.equal(result.harmed, 1);
  assert.equal(result.netVsExcerpt, 0);
  assert.equal(result.firstPrecision, 0);
  assert.equal(scores(rows, "state").firstPrecision, null);
  assert.equal(scores(rows, "excerpt").falsePromptRate, 1);
});
