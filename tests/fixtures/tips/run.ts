import { modes, replay, scores } from "./replay";
const rows = await replay();
if (process.argv.includes("--json")) console.log(JSON.stringify(rows, null, 2));
else {
  console.table(modes.map((mode) => scores(rows, mode)));
  console.log(
    "Offline synthetic fixtures. Scores measure first action type, source and timing only.",
  );
  for (const row of rows)
    if (row.answers.memory !== row.expected) console.log(row);
}
