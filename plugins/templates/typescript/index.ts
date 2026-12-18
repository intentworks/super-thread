import type { Run } from "../../sdk";

export const run: Run = (_actionId, { workspace, stats }) => ({
  type: "text",
  title: "Terminal Counts",
  content: `${workspace.name} · ${stats.runningTerminals} of ${stats.totalTerminals} terminals running`
});
