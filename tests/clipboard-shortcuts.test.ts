import assert from "node:assert/strict";
import test from "node:test";
import { clipboardShortcuts } from "../src/renderer/src/features/workspace/components/ClipboardContextMenu";

test("document clipboard shortcuts use the platform modifier", () => {
  assert.deepEqual(clipboardShortcuts("darwin", "document"), { copy: "⌘C", cut: "⌘X", paste: "⌘V" });
  assert.deepEqual(clipboardShortcuts("win32", "document"), { copy: "Ctrl+C", cut: "Ctrl+X", paste: "Ctrl+V" });
});

test("terminal clipboard shortcuts preserve interrupt-safe Windows bindings", () => {
  assert.deepEqual(clipboardShortcuts("darwin", "terminal"), { copy: "⌘C", paste: "⌘V" });
  assert.deepEqual(clipboardShortcuts("win32", "terminal"), { copy: "Ctrl+Shift+C", paste: "Ctrl+Shift+V" });
  assert.deepEqual(clipboardShortcuts("linux", "terminal"), {});
});
