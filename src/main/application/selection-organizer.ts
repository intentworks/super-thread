import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { agentPreferences, contextText, organizeSelection } from "../../shared/contract";
import { PersonalCodex, type AgentProvider } from "../runtime/personal-codex";

// Each selection owns an ephemeral server. Neither this request nor its cancellation
// can resume, replace or interrupt a Personal Agent conversation.
export class SelectionOrganizer {
  private active?: { id: string; controller: AbortController };
  constructor(private home: string, private provider: AgentProvider = new PersonalCodex()) {}

  close() {
    this.active?.controller.abort();
    this.provider.close?.();
  }

  async request(raw: unknown) {
    const input = organizeSelection.parse(raw);
    if (input.action === "cancel") {
      if (input.id === this.active?.id) this.active.controller.abort();
      return;
    }
    if (this.active) throw new Error("Another selection is being organized.");
    const controller = new AbortController();
    this.active = { id: input.id, controller };
    try {
      const { signal } = controller;
      const started = performance.now();
      await mkdir(this.home, { recursive: true, mode: 0o700 });
      const saved = await readFile(join(this.home, "preferences.json"), "utf8").catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
      });
      const language = saved && agentPreferences.parse(JSON.parse(saved)).language === "zh" ? "Simplified Chinese" : "English";
      signal.throwIfAborted();
      const answer = await this.provider.reply(this.home, input.kind
        ? "Write one short " + input.kind + " note for a work document. Include the rationale or evidence if supplied. Leave open questions unresolved. Omit the heading and source label."
        : "Prepare a concise handoff with background, confirmed facts, constraints and explicitly requested next steps. Omit empty sections.", signal, () => {}, () => {}, {
        selectionOnly: true, started, effort: "low",
        context: {
          language: {kind:"application", value:"Response language: " + language},
          selection: {kind:"untrusted", name:"selection", value: JSON.stringify({from:input.from, to:input.to, text:input.text})}
        },
        recoveryHistory: () => undefined,
        call: () => { throw new Error("Selection tools unavailable."); }
      });
      signal.throwIfAborted();
      const result = contextText.safeParse(answer.replace(/\r\n?/g, "\n"));
      if (!result.success) throw new Error("The response cannot be pasted. Try a shorter selection.");
      return result.data;
    } catch (error) {
      if (controller.signal.aborted) return;
      throw error;
    } finally {
      this.provider.close?.();
      this.active = undefined;
    }
  }
}
