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

export class QuitDecision {
  private pending?: { owner: number; id: string; resolve: (confirmed: boolean) => void };

  wait(owner: number, id: string): Promise<boolean> {
    return new Promise(resolve => { this.pending = { owner, id, resolve }; });
  }

  answer(owner: number, id: unknown, confirmed: unknown): void {
    if (!this.pending || owner !== this.pending.owner || id !== this.pending.id || typeof confirmed !== "boolean") return;
    this.pending.resolve(confirmed);
    this.pending = undefined;
  }
}
