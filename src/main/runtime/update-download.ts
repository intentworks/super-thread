import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DownloadItem, Session } from "electron";
import type { UpdateAsset } from "../application/update-release";

const idleTimeout = 60_000;
const downloadHosts = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);
type Transfer = (path: string, signal: AbortSignal) => Promise<void>;

export function trustedDownloadChain(chain: string[], url: string): boolean {
  return chain[0] === url && chain.slice(1).every(value => {
    try {
      const next = new URL(value);
      return next.protocol === "https:" && !next.username && !next.password && !next.port && downloadHosts.has(next.hostname);
    } catch {
      return false;
    }
  });
}

export function downloadTo(session: Session, asset: UpdateAsset, progress: (fraction: number) => void): Transfer {
  return (path, signal) => new Promise<void>((resolve, reject) => {
    const url = `${asset.url}?superthread-download=${randomUUID()}`;
    let item: DownloadItem | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (error?: unknown): void => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      session.removeListener("will-download", start);
      if (error) reject(error);
      else resolve();
    };
    const cancel = (error: unknown): void => {
      finish(error);
      item?.cancel();
    };
    const abort = (): void => cancel(signal.reason);
    const resetTimer = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => cancel(new Error("The update download timed out.")), idleTimeout);
    };
    const start = (event: Electron.Event, download: DownloadItem): void => {
      const chain = download.getURLChain();
      if (chain[0] !== url) return;
      if (!trustedDownloadChain(chain, url)) {
        event.preventDefault();
        finish(new Error("GitHub redirected the disk image to an unexpected address."));
        return;
      }
      item = download;
      item.setSavePath(path);
      resetTimer();
      item.on("updated", (_event, state) => {
        if (state !== "progressing") return;
        const bytes = download.getReceivedBytes();
        if (bytes > asset.size) {
          cancel(new Error("The disk image is larger than expected."));
          return;
        }
        progress(bytes / asset.size);
        resetTimer();
      });
      item.once("done", (_event, state) => {
        item = undefined;
        if (state === "completed") finish();
        else finish(new Error(`The update download was ${state}.`));
      });
    };
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    session.prependListener("will-download", start);
    resetTimer();
    try {
      session.downloadURL(url);
    } catch (error) {
      finish(error);
    }
  });
}

async function matchesAsset(path: string, asset: UpdateAsset, signal: AbortSignal): Promise<boolean> {
  try {
    if ((await stat(path)).size !== asset.size) return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path, { signal })) hash.update(bytes);
  return hash.digest("hex") === asset.sha256;
}

export async function prepareUpdateImage(directory: string, asset: UpdateAsset, signal: AbortSignal, transfer: Transfer): Promise<string> {
  signal.throwIfAborted();
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const cached = join(directory, asset.name);
  if (await matchesAsset(cached, asset, signal)) return cached;

  const temporary = await mkdtemp(join(directory, "download-"));
  const staged = join(temporary, asset.name);
  try {
    await transfer(staged, signal);
    if (!await matchesAsset(staged, asset, signal)) {
      throw new Error("The disk image did not match GitHub’s size and SHA-256 checksum.");
    }
    signal.throwIfAborted();
    await rename(staged, cached);
    return cached;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
