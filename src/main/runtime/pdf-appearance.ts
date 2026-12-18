import type { WebContents } from "electron";

const PDF_VIEWER_URL = "chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html";

// Chromium paints the PDF itself independently of prefers-color-scheme. Keep
// this override inside its trusted viewer, without giving documents a preload.
export function useDarkPdfAppearance(contents: WebContents): void {
  contents.on("did-finish-load", () => {
    if (contents.isDestroyed() || contents.getURL() !== PDF_VIEWER_URL) return;
    void contents.executeJavaScript(`(() => {
      if (location.href !== ${JSON.stringify(PDF_VIEWER_URL)}) return;
      const root = document.querySelector('pdf-viewer')?.shadowRoot;
      if (!root || root.querySelector('#superthread-pdf-appearance')) return;
      const style = document.createElement('style');
      style.id = 'superthread-pdf-appearance';
      style.textContent = '@media screen { #plugin { filter: invert(1) hue-rotate(180deg); } }';
      root.append(style);
    })()`).catch(() => { /* The guest can close or navigate while loading. */ });
  });
}
