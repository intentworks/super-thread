import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { installedManifestSchema, resourcePath, type PageManifest, type PluginManifest } from "../../shared/plugins/manifest";

const recordSchema = z.object({
  manifest: installedManifestSchema, enabled: z.boolean(), revision: z.string().uuid(), digest: z.string().length(64)
}).strict();
export type PluginRecord = z.infer<typeof recordSchema>;
export type Bundle =
  | { manifest: Extract<PluginManifest, { apiVersion: 1 }>; source: string }
  | PageBundle;
export interface PageBundle { manifest: PageManifest; assets: Map<string, Buffer> }

async function readAssets(root: string, main: string): Promise<Map<string, Buffer>> {
  const assets = new Map<string, Buffer>();
  let total = 0;
  let count = 0;
  const walk = async (directory: string, prefix = "") => {
    await checkedDirectory(directory);
    for (const name of (await readdir(directory)).sort()) {
      if (!prefix && name === "manifest.json") continue;
      if (++count > 512) throw new Error("Plugin exceeds 512 resources");
      const path = resourcePath.parse(prefix + name);
      const full = join(root, path);
      const info = await lstat(full);
      if (info.isDirectory()) await walk(full, path + "/");
      else {
        const file = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const stat = await file.stat();
          if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new Error("Invalid or oversized plugin resource");
          total += stat.size;
          if (total > 24 * 1024 * 1024) throw new Error("Plugin resources exceed 24 MiB");
          const data = Buffer.alloc(stat.size);
          const { bytesRead } = await file.read(data, 0, stat.size, 0);
          if (bytesRead !== stat.size || (await file.stat()).mtimeMs !== stat.mtimeMs) throw new Error("Plugin resource changed while being copied");
          assets.set(path, data);
        } finally { await file.close(); }
      }
    }
  };
  await walk(root);
  const entry = assets.get(main);
  if (!entry?.length) throw new Error("Missing plugin HTML entry");
  new TextDecoder("utf-8", { fatal: true }).decode(entry);
  return assets;
}

async function checkedDirectory(path: string) {
  if (!(await lstat(path)).isDirectory()) throw new Error("Expected a plugin folder without symbolic links");
}

async function readText(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > limit) throw new Error("Invalid or oversized plugin file");
    const data = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(data, 0, stat.size, 0);
    if (bytesRead !== stat.size) throw new Error("Plugin file changed while reading");
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } finally { await file.close(); }
}

export async function readBundle(path: string): Promise<Bundle> {
  await checkedDirectory(path);
  const raw = await readText(join(path, "manifest.json"), 64 * 1024);
  const parsed = installedManifestSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(`Invalid manifest (${issue.path.join(".")}): ${issue.message.slice(0, 200)}`);
  }
  if (parsed.data.apiVersion === 2) return { manifest: parsed.data, assets: await readAssets(path, parsed.data.main) };
  return { manifest: parsed.data, source: await readText(join(path, "index.js"), 1024 * 1024) };
}

function digest(bundle: Bundle) {
  const hash = createHash("sha256").update(JSON.stringify(bundle.manifest)).update("\0");
  if ("source" in bundle) hash.update(bundle.source);
  else for (const [path, data] of bundle.assets) hash.update(JSON.stringify([path, data.length])).update(data);
  return hash.digest("hex");
}

export class PluginStore {
  private readonly root: string;
  private readonly index: string;
  constructor(userData: string) {
    this.root = join(userData, "plugins");
    this.index = join(userData, "plugins.json");
  }

  async load(): Promise<PluginRecord[]> {
    try {
      const records = recordSchema.array().parse(JSON.parse(await readFile(this.index, "utf8")));
      if (new Set(records.map(r => r.manifest.id)).size !== records.length) throw new Error();
      return records;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw new Error("Cannot read plugins.json. Restore the plugin index before making changes.");
    }
  }

  // Each installation has an immutable directory. Only the atomic index swap publishes it.
  async stage(bundle: Bundle, enabled: boolean): Promise<PluginRecord> {
    await mkdir(this.root, { recursive: true });
    await checkedDirectory(this.root);
    const revision = randomUUID();
    const dir = join(this.root, revision);
    await mkdir(dir);
    try {
      await writeFile(join(dir, "manifest.json"), JSON.stringify(bundle.manifest));
      if ("source" in bundle) await writeFile(join(dir, "index.js"), bundle.source);
      else for (const [path, data] of bundle.assets) {
        const target = join(dir, path);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, data, { flag: "wx" });
      }
      return { revision, manifest: bundle.manifest, enabled, digest: digest(bundle) };
    } catch (error) {
      await this.discard(revision);
      throw error;
    }
  }

  async bundle(record: PluginRecord): Promise<Bundle> {
    await checkedDirectory(this.root);
    const bundle = await readBundle(join(this.root, record.revision));
    if (digest(bundle) !== record.digest) throw new Error("Plugin files changed. Reimport the plugin.");
    return bundle;
  }

  async source(record: PluginRecord) {
    const bundle = await this.bundle(record);
    if (!("source" in bundle)) throw new Error("Choose a workspace plugin page");
    return bundle.source;
  }

  async save(records: PluginRecord[]) {
    const temporary = this.index + "." + randomUUID();
    try {
      await writeFile(temporary, JSON.stringify(records, null, 2), { flag: "wx" });
      await rename(temporary, this.index);
    } finally { await rm(temporary, { force: true }).catch(() => {}); }
  }

  async discard(revision: string) {
    try {
      await checkedDirectory(this.root);
      await rm(join(this.root, revision), { recursive: true, force: true });
    } catch (error) { console.warn("Could not clean up unused plugin copy", error); }
  }
}
