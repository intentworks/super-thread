import type { ListResult } from "../../../plugins/sdk";
import { MAX_PLUGIN_SELECTION, MAX_PLUGIN_SELECTION_BYTES, textBytes } from "./manifest";

export function selectionLimit(result: ListResult): number {
  return result.maxSelection ?? MAX_PLUGIN_SELECTION;
}

export function filterPluginItems(result: ListResult, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  return result.items.filter(item =>
    item.label.toLocaleLowerCase().includes(needle) || item.description?.toLocaleLowerCase().includes(needle));
}

export function assemblePluginSelection(result: ListResult, selected: ReadonlySet<string>): string {
  if (!selected.size || selected.size > selectionLimit(result)) throw new Error("Choose items within the selection limit");
  const items = result.items.filter(item => selected.has(item.id));
  if (items.length !== selected.size) throw new Error("Selection contains an unknown item");
  // The sandbox and main process already validated each JSON value. Keep number literals intact.
  const content = result.format === "json-array"
    ? "[" + items.map(item => item.content.trim()).join(",") + "]"
    : items.map(item => item.content).join("\n");
  if (textBytes(content) > MAX_PLUGIN_SELECTION_BYTES) throw new Error("Selected content exceeds 1 MiB. Choose fewer items.");
  return content;
}
