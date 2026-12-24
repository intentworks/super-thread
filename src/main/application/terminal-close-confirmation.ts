import type { MessageBoxOptions } from "electron";
import type { TerminalCloseInspection } from "../../shared/domain";

interface TerminalCloseService {
  inspectTerminalPrograms(ids: string[]): Promise<TerminalCloseInspection>;
  killSession(id: string): Promise<void>;
}

export async function requestTerminalClose(service: TerminalCloseService, id: string, force = false): Promise<TerminalCloseInspection | undefined> {
  if (!force) {
    const inspection = await service.inspectTerminalPrograms([id]);
    if (inspection.running.length || inspection.unchecked.length) return inspection;
  }
  await service.killSession(id);
  return undefined;
}

export function terminalCloseOptions(inspection: TerminalCloseInspection, action: "quit" | "close"): MessageBoxOptions | undefined {
  if (!inspection.running.length && !inspection.unchecked.length) return;
  const sections: string[] = [];
  if (inspection.running.length) sections.push(`Programs still running:\n${inspection.running.join("\n")}`);
  if (inspection.unchecked.length) sections.push(`Could not check these terminals:\n${inspection.unchecked.join("\n")}`);
  return {
    type: "warning",
    buttons: [action === "quit" ? "Quit Super Thread" : "Close Terminal", "Cancel"],
    cancelId: 1,
    defaultId: 1,
    message: inspection.running.length ? "Programs are still running in terminals" : "Terminal activity could not be checked",
    detail: sections.join("\n\n")
  };
}
