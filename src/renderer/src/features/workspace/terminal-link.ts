import { normalizeBrowserUrl } from "@/shared/browser-url";

/** Normalize a terminal hyperlink for the embedded Browser, rejecting unsafe protocols. */
export function internalTerminalLink(value: string): string | undefined {
  try {
    return normalizeBrowserUrl(value);
  } catch {
    return undefined;
  }
}
