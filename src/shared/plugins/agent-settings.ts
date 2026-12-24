import { z } from "zod";
import { pluginId } from "./manifest";
import type { InstalledAgent } from "./contract";

// Keep launch arguments literal, including quoted paths and empty arguments.
export function parseLaunch(value: string): string[] {
  const words: string[] = [];
  let word = "", quote = "", started = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i]!;
    if (char === "\\" && quote !== "'") {
      if (++i === value.length) return [];
      word += value[i];
    } else if (quote && char === quote) quote = "";
    else if (!quote && (char === "'" || char === '"')) quote = char;
    else if (!quote && /\s/.test(char)) {
      if (started) words.push(word);
      word = ""; started = false;
      continue;
    } else word += char;
    started = true;
  }
  if (quote) return [];
  if (started) words.push(word);
  return words;
}

export function formatLaunch(agent: Pick<InstalledAgent, "command" | "args">): string {
  return [agent.command, ...agent.args].map(value =>
    /^[\w./:@+=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`
  ).join(" ");
}

const line = z.string().trim().max(16384).regex(/^[^\x00-\x1f\x7f]*$/);
export const customAgentOwner = "superthread.custom";
export const customAgentId = z.string().regex(/^custom\.[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/);
export const agentSettingsSchema = z.object({
  pluginId, agentId: pluginId, enabled: z.boolean(),
  launch: line.refine(value => !!parseLaunch(value)[0]?.trim(), "Enter an executable and close all quotes."),
  install: line.max(4096),
  name: line.min(1, "Enter an Agent name.").max(80).optional()
}).strict().refine(settings => settings.pluginId === customAgentOwner
  ? !!settings.name && customAgentId.safeParse(settings.agentId).success
  : settings.name === undefined, "Invalid custom Agent configuration.");
export type AgentSettingsInput = z.infer<typeof agentSettingsSchema>;
export interface ConfiguredAgent extends InstalledAgent {
  installCommand: string;
  installCheck: string;
}
