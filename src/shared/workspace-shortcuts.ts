export interface WorkspaceShortcut {
  commandHeld: boolean;
  tabIndex?: number;
}

interface ShortcutInput {
  type: string;
  key: string;
  meta: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
  isAutoRepeat: boolean;
}

export function workspaceShortcut(input: ShortcutInput, platform: "darwin" | "win32" = "darwin"): WorkspaceShortcut {
  const modifier = platform === "win32" ? input.control : input.meta;
  const commandHeld = platform === "win32"
    ? (input.key === "Control" ? input.type !== "keyUp" : modifier)
    : (input.key === "Meta" ? input.type !== "keyUp" : modifier);
  const digit = /^[1-9]$/.test(input.key) ? Number(input.key) : 0;
  const tabIndex = commandHeld && !input.alt && !input.shift && (platform === "win32" ? !input.meta : !input.control)
    && input.type === "keyDown" && !input.isAutoRepeat && digit ? digit - 1 : undefined;
  return { commandHeld, tabIndex };
}
