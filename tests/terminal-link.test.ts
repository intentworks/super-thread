import assert from "node:assert/strict";
import test from "node:test";
import { internalTerminalLink } from "../src/renderer/src/features/workspace/terminal-link";

test("terminal links normalize network URLs for the internal Browser and reject unsafe protocols", () => {
  assert.equal(internalTerminalLink("https://example.com/docs"), "https://example.com/docs");
  assert.equal(internalTerminalLink("localhost:3000"), "http://localhost:3000/");
  assert.equal(internalTerminalLink("javascript:alert(1)"), undefined);
  assert.equal(internalTerminalLink("file:///tmp/report"), undefined);
});
