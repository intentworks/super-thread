import { randomUUID } from "node:crypto";
import { contextTransfer, type ContextPasteTarget } from "../../shared/contract";
import type { AppSnapshot } from "../../shared/domain";
import { availableForContext } from "../../shared/terminal-activity";
import type { TerminalRuntime } from "../runtime/terminal-runtime";

export class ContextTransfer {
  private pending?: { token: string; target: ContextPasteTarget; write: (data: string) => void };

  constructor(private snapshot: () => AppSnapshot, private terminals: Pick<TerminalRuntime, "preparePaste">) {}

  private check(target: ContextPasteTarget) {
    const snapshot = this.snapshot();
    const item = snapshot.runningCodexSessions?.find(i => i.terminalId === target.terminalId &&
      i.runId === target.runId && i.codexSessionId === target.codexSessionId);
    if (!item || item.idleVersion !== target.version || !availableForContext(snapshot, item)) {
      throw new Error("Codex changed or is unavailable. Select an idle session again.");
    }
  }

  request(raw: unknown): string | undefined {
    const input = contextTransfer.parse(raw);
    if (input.action === "prepare") {
      this.pending = undefined;
      this.check(input.target);
      const write = this.terminals.preparePaste(input.target.terminalId);
      if (!write) throw new Error("Terminal unavailable.");
      this.pending = { token: randomUUID(), target: input.target, write };
      return this.pending.token;
    }
    const pending = this.pending;
    if (!pending || pending.token !== input.token) {
      if (input.action === "cancel") return;
      throw new Error("The preview expired. Select an idle session again.");
    }
    // Consume before writing. Never retry a PTY write after an ambiguous failure.
    this.pending = undefined;
    if (input.action === "cancel") return;
    this.check(pending.target);
    pending.write('\x1b[200~' + input.text.replaceAll('\n', '\r') + '\x1b[201~');
    return undefined;
  }
}
