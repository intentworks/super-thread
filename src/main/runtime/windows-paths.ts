import { win32 } from "node:path";

export function normalizeWindowsPath(path: string): string {
  return win32.normalize(path).replace(/[\\/]$/, "");
}
