import { app, clipboard, dialog, net, session, shell, type BrowserWindow, type MessageBoxOptions } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadTo, prepareUpdateImage } from "../runtime/update-download";
import { findUpdate, selectPlatformUpdateAsset, type UpdateAsset, type UpdateRelease } from "./update-release";

const hour = 60 * 60_000;
const updateCommands = "git switch main && git pull --ff-only && npm install && npm run dev";

export class UpdateService {
  private busy = false;
  private reminder?: { version: string; until: number };
  // The renamed Electron executable in scripts/dev.mjs also reports isPackaged.
  private readonly packaged = app.isPackaged && !process.defaultApp;
  private readonly currentVersion = app.getVersion();
  private readonly reminderPath = join(app.getPath("userData"), this.packaged ? "release-update-reminder.json" : "source-update-reminder.json");
  private readonly downloadSession = session.fromPartition("superthread-app-updates", { cache: false });

  constructor(private readonly getWindow: () => BrowserWindow | null) {
    // Ignore callbacks from transfers cancelled before Chromium emitted will-download.
    this.downloadSession.on("will-download", (event, item) => {
      if (!item.getSavePath()) event.preventDefault();
    });
  }

  start(): void {
    const initial = setTimeout(() => { void this.check(false); }, 10_000);
    const periodic = setInterval(() => { void this.check(false); }, 6 * hour);
    app.once("will-quit", () => {
      clearTimeout(initial);
      clearInterval(periodic);
    });
  }

  async check(manual: boolean): Promise<void> {
    if (this.busy || (!manual && !this.getWindow()?.isVisible())) return;
    this.busy = true;
    let retry = false;
    try {
      const release = await findUpdate(this.currentVersion, (url, options) => net.fetch(url, options));
      if (!release) {
        if (manual) await this.show({ message: "You’re up to date.", detail: `No stable release newer than Super Thread ${this.currentVersion} was found.` });
        return;
      }
      if (!manual && (!this.getWindow()?.isVisible() || await this.isDeferred(release.version))) return;
      const result = await this.show({
        message: `Super Thread ${release.version} is available`,
        detail: `Current version: ${this.currentVersion}` + (this.packaged ? "" :
          "\n\nFrom the SuperThread checkout, review your local changes, then switch to main, pull the latest code, install dependencies and restart the development app."),
        buttons: ["Later", "Release Notes", this.packaged ? "Download Update" : "Copy Update Commands"],
        defaultId: 2,
        cancelId: 0
      });
      await this.defer(release.version);
      if (result.response === 1) await shell.openExternal(release.notesUrl);
      if (result.response === 2) {
        if (this.packaged) await this.install(release);
        else clipboard.writeText(updateCommands);
      }
    } catch (error) {
      if (manual) {
        const result = await this.show({
          type: "error",
          message: "Could not check for updates",
          detail: this.errorMessage(error),
          buttons: ["Close", "Retry"],
          cancelId: 0,
          defaultId: 1
        });
        retry = result.response === 1;
      }
    } finally {
      this.busy = false;
    }
    if (retry) await this.check(true);
  }

  private async isDeferred(version: string): Promise<boolean> {
    if (!this.reminder) {
      this.reminder = await readFile(this.reminderPath, "utf8").then(data => JSON.parse(data)).catch(() => undefined);
    }
    return this.reminder?.version === version && this.reminder.until > Date.now();
  }

  private async defer(version: string): Promise<void> {
    this.reminder = { version, until: Date.now() + 24 * hour };
    await writeFile(this.reminderPath, JSON.stringify(this.reminder), { mode: 0o600 }).catch(() => undefined);
  }

  private async install(release: UpdateRelease): Promise<void> {
    for (;;) {
      try {
        const asset = selectPlatformUpdateAsset(release, process.platform === "win32" ? "win32" : "darwin", process.arch);
        if (process.platform === "win32") {
          const path = await this.downloadInstaller(asset);
          const error = await shell.openPath(path);
          if (error) throw new Error(error);
        } else if (!await this.openImage(asset)) return;
      } catch (error) {
        const result = await this.show({
          type: "error",
          message: "Could not prepare the update",
          detail: this.errorMessage(error),
          buttons: ["Later", "Release Notes", "Retry"],
          defaultId: 2,
          cancelId: 0
        });
        if (result.response === 2) continue;
        if (result.response === 1) await shell.openExternal(release.notesUrl);
        return;
      }
      const result = await this.show({
        message: "Update downloaded",
        detail: "Quit Super Thread, then drag it from the disk image into Applications and replace the old copy. Reopen Super Thread to start the new version.\n\nRunning terminal sessions will end when you quit.",
        buttons: ["Later", "Quit Super Thread"],
        defaultId: 0,
        cancelId: 0
      });
      if (result.response === 1) app.quit();
      return;
    }
  }

  private async openImage(asset: UpdateAsset): Promise<boolean> {
    const transfer = new AbortController();
    const prompt = new AbortController();
    const window = this.getWindow();
    const progress = (fraction: number): void => {
      if (window && !window.isDestroyed()) window.setProgressBar(fraction);
    };
    let downloadPrompt: Promise<void> | undefined;
    let image: string;
    try {
      image = await prepareUpdateImage(join(app.getPath("userData"), "updates"), asset, transfer.signal, (path, signal) => {
        progress(0);
        downloadPrompt = this.show({
          message: "Downloading Super Thread",
          detail: "Download progress appears in the Dock.",
          buttons: ["Cancel Download"],
          cancelId: 0,
          signal: prompt.signal
        }).then(() => { if (!prompt.signal.aborted) transfer.abort(); }, () => transfer.abort());
        return downloadTo(this.downloadSession, asset, progress)(path, signal);
      });
    } catch (error) {
      if (transfer.signal.aborted) return false;
      throw error;
    } finally {
      prompt.abort();
      progress(-1);
      await downloadPrompt;
    }
    const error = await shell.openPath(image);
    if (error) throw new Error(error);
    return true;
  }

  private async downloadInstaller(asset: UpdateAsset): Promise<string> {
    const destination = join(app.getPath("userData"), "updates", asset.name);
    await downloadTo(this.downloadSession, asset, fraction => this.getWindow()?.setProgressBar(fraction))(destination, new AbortController().signal);
    this.getWindow()?.setProgressBar(-1);
    return destination;
  }

  private show(options: MessageBoxOptions) {
    const window = this.getWindow();
    return window?.isVisible() ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
