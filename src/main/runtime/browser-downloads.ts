import { randomUUID } from "node:crypto";
import { link, stat, unlink } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { DownloadItem } from "electron";
import type { BrowserDownload } from "../../shared/domain";

function downloadName(name: string): string {
  const clean = basename(name.replaceAll("\\", "/")).replace(/[\u0000-\u001f\u007f:\u202a-\u202e\u2066-\u2069]/g, "_")
    .trim().replace(/^\.+/, "");
  if (!clean) return "download";
  if (Buffer.byteLength(clean) <= 230) return clean;
  const extension = extname(clean);
  return "download" + (Buffer.byteLength(extension) <= 32 ? extension : "");
}

// Publish only complete files. An exclusive link also handles simultaneous downloads
// and existing symlinks without a check-then-overwrite race.
async function publish(directory: string, temporary: string, name: string): Promise<string> {
  const extension = extname(name);
  const stem = name.slice(0, name.length - extension.length);
  for (let index = 0; index < 1000; index++) {
    const candidate = index ? `${stem} (${index})${extension}` : name;
    try {
      await link(temporary, join(directory, candidate));
      return candidate;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("Too many matching filenames");
}

export class BrowserDownloads {
  private entries: BrowserDownload[] = [];

  constructor(private readonly directory: string, private readonly changed: (entries: BrowserDownload[]) => void) {}

  snapshot(): BrowserDownload[] {
    return this.entries.map(entry => ({ ...entry }));
  }

  private notify(): void {
    let finished = 0;
    this.entries = this.entries.filter(entry => entry.status === "downloading" || ++finished <= 20);
    this.changed(this.snapshot());
  }

  start(event: { preventDefault(): void }, item: DownloadItem): void {
    const entry: BrowserDownload = {
      id: randomUUID(), name: downloadName(item.getFilename()), status: "downloading",
      received: item.getReceivedBytes(), total: item.getTotalBytes()
    };
    this.entries.unshift(entry);
    const extension = extname(entry.name);
    const temporary = join(this.directory, `.superthread-${entry.id}${Buffer.byteLength(extension) <= 32 ? extension : ""}`);
    try {
      item.setSavePath(temporary);
    } catch {
      event.preventDefault();
      entry.status = "failed";
      this.notify();
      return;
    }
    item.on("updated", () => {
      entry.received = item.getReceivedBytes();
      entry.total = item.getTotalBytes();
      this.notify();
    });
    item.once("done", async (_event, state) => {
      entry.received = item.getReceivedBytes();
      try {
        if (state === "completed") {
          entry.name = await publish(this.directory, temporary, entry.name);
          entry.status = "completed";
        } else entry.status = state === "cancelled" ? "cancelled" : "failed";
      } catch {
        entry.status = "failed";
      } finally {
        await unlink(temporary).catch(() => {});
        this.notify();
      }
    });
    this.notify();
  }

  async completedPath(id: string): Promise<string> {
    const entry = this.entries.find(entry => entry.id === id && entry.status === "completed");
    if (!entry) throw new Error("Download unavailable");
    const path = join(this.directory, entry.name);
    if (!(await stat(path)).isFile()) throw new Error("File unavailable");
    return path;
  }
}
