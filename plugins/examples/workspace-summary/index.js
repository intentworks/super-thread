export function run(actionId, { workspace, project, device, thread, stats }) {
  if (actionId !== "summary") throw new Error("Unknown action");
  return {
    type: "text",
    title: "Workspace Summary",
    content: [
      `Workspace: ${workspace.name}`,
      `Project: ${project.name} (${project.code})`,
      `Device: ${device.name} · ${device.type}`,
      `Branch: ${workspace.branch || "None"}`,
      `Work Thread: ${thread?.name || "Standalone workspace"}`,
      `Running terminals: ${stats.runningTerminals} / ${stats.totalTerminals}`,
      `Todos: ${stats.openTodos} open, ${stats.completedTodos} completed`
    ].join("\n")
  };
}
