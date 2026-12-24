import test from "node:test";
import assert from "node:assert/strict";
import { workspaceShortcut } from "../src/shared/workspace-shortcuts";
import { selectPlatformUpdateAsset } from "../src/main/application/update-release";

test("Windows workspace shortcuts use Ctrl and keep macOS on Command", () => {
  assert.equal(workspaceShortcut({ type: "keyDown", key: "2", meta: false, control: true, alt: false, shift: false, isAutoRepeat: false }, "win32").tabIndex, 1);
  assert.equal(workspaceShortcut({ type: "keyDown", key: "2", meta: true, control: false, alt: false, shift: false, isAutoRepeat: false }, "darwin").tabIndex, 1);
  assert.equal(workspaceShortcut({ type: "keyDown", key: "2", meta: false, control: true, alt: false, shift: false, isAutoRepeat: false }, "darwin").tabIndex, undefined);
});

test("Windows update selection requires a verified x64 installer", () => {
  const release = { version: "1.2.3", notesUrl: "", assets: [{ name: "SuperThread-1.2.3-x64.exe", state: "uploaded", size: 10, digest: `sha256:${"a".repeat(64)}` }] };
  assert.equal(selectPlatformUpdateAsset(release, "win32", "x64").name, "SuperThread-1.2.3-x64.exe");
  assert.throws(() => selectPlatformUpdateAsset(release, "win32", "arm64"), /architecture/);
});
