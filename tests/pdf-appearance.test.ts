import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import type { WebContents } from "electron";
import { useDarkPdfAppearance } from "../src/main/runtime/pdf-appearance";

const viewerUrl = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html";

function fixture() {
  const events = new EventEmitter();
  let url = viewerUrl, destroyed = false;
  const scripts: string[] = [];
  useDarkPdfAppearance(Object.assign(events, {
    isDestroyed: () => destroyed,
    getURL: () => url,
    executeJavaScript: async (script: string) => { scripts.push(script); }
  }) as unknown as WebContents);
  return { events, scripts, navigate: (next: string) => { url = next; }, close: () => { destroyed = true; } };
}

test("PDF appearance reapplies on guest reload and leaves closed guests alone", () => {
  const { events, scripts, close } = fixture();
  events.emit("did-finish-load");
  events.emit("did-finish-load");
  assert.equal(scripts.length, 2);
  close();
  events.emit("did-finish-load");
  assert.equal(scripts.length, 2);
});

test("PDF styling never executes in web pages or other extension documents", () => {
  const { events, scripts, navigate } = fixture();
  for (const url of [
    "https://example.com/paper.pdf", "about:blank",
    "chrome-extension://other/index.html", `${viewerUrl}.html`,
    `https://example.com/?viewer=${viewerUrl}`
  ]) {
    navigate(url);
    events.emit("did-finish-load");
  }
  assert.deepEqual(scripts, []);
  navigate(viewerUrl);
  events.emit("did-finish-load");
  assert.equal(scripts.length, 1);
});

test("guest teardown during script execution does not reject outside the appearance handler", async () => {
  const events = new EventEmitter();
  useDarkPdfAppearance(Object.assign(events, {
    isDestroyed: () => false,
    getURL: () => viewerUrl,
    executeJavaScript: async () => { throw new Error("Guest closed"); }
  }) as unknown as WebContents);
  events.emit("did-finish-load");
  await new Promise((resolve) => setImmediate(resolve));
});
