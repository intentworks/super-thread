import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { JsonValue } from "../../../plugins/sdk";
import { configurationSchema, jsonValue } from "../../shared/plugins/page-contract";
import { environmentKey, type PageManifest } from "../../shared/plugins/manifest";

const record = z.object({
  values: z.record(environmentKey, z.object({ value: z.string(), secret: z.boolean() })),
  origins: z.array(z.string()),
  storage: z.record(jsonValue),
  retained: z.boolean().optional()
});
type RecordData = z.infer<typeof record>;

export class PluginData {
  private readonly queue = new Map<string, Promise<unknown>>();

  constructor(private readonly root: string, private readonly encryption: {
    isEncryptionAvailable(): boolean;
    encryptString(value: string): Buffer;
    decryptString(value: Buffer): string;
  }) {}

  private path(id: string) { return join(this.root, id + ".json"); }

  private async load(id: string): Promise<RecordData> {
    try { return record.parse(JSON.parse(await readFile(this.path(id), "utf8"))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return { values: {}, origins: [], storage: {} };
    }
  }

  private update<T>(id: string, mutate: (data: RecordData) => T | Promise<T>): Promise<T> {
    const previous = this.queue.get(id);
    const pending = (async () => {
      await previous?.catch(() => {});
      const data = await this.load(id);
      const result = await mutate(data);
      await mkdir(this.root, { recursive: true, mode: 0o700 });
      const temporary = this.path(id) + "." + randomUUID();
      try {
        await writeFile(temporary, JSON.stringify(data), { flag: "wx", mode: 0o600 });
        await rename(temporary, this.path(id));
      } finally { await rm(temporary, { force: true }); }
      return result;
    })();
    this.queue.set(id, pending);
    void pending.finally(() => { if (this.queue.get(id) === pending) this.queue.delete(id); }).catch(() => {});
    return pending;
  }

  async configuration(id: string) {
    const { values, origins, storage, retained } = await this.load(id);
    return {
      origins, storageBytes: Buffer.byteLength(JSON.stringify(storage)), retained,
      values: Object.entries(values).map(([key, field]) => ({ key, secret: field.secret, value: field.secret ? undefined : field.value }))
    };
  }

  configure(manifest: PageManifest, input: z.output<typeof configurationSchema>) {
    const { id } = manifest;
    return this.update(id, data => {
      if (data.retained) throw new Error("Restore or discard the saved plugin data first");
      const values = Object.create(null) as RecordData["values"];
      for (const { key, value, secret } of input.values) {
        if (Object.hasOwn(values, key)) throw new Error("Duplicate environment variable");
        const hidden = secret || !!manifest.env.find(field => field.key === key)?.secret;
        const existing = Object.hasOwn(data.values, key) ? data.values[key] : undefined;
        if (value === null) {
          if (existing?.secret && hidden) values[key] = existing;
        } else if (hidden) {
          if (!this.encryption.isEncryptionAvailable()) throw new Error("Unlock the Mac keychain to save plugin credentials");
          values[key] = { secret: true, value: this.encryption.encryptString(JSON.stringify([id, key, value])).toString("base64") };
        } else values[key] = { secret: false, value };
      }
      data.values = values;
      data.origins = manifest.permissions.includes("network") ? [...new Set(input.origins)] : [];
    });
  }

  async environment(manifest: PageManifest) {
    const data = await this.load(manifest.id);
    if (data.retained) throw new Error("Restore or discard the saved plugin data in Settings → Plugins");
    const values: Record<string, string> = Object.create(null);
    for (const field of manifest.env) if (field.default !== undefined) values[field.key] = field.default;
    for (const [key, field] of Object.entries(data.values)) {
      if (!field.secret) values[key] = field.value;
      else {
        if (!this.encryption.isEncryptionAvailable()) throw new Error("Unlock the Mac keychain to load plugin credentials");
        const [id, name, value] = JSON.parse(this.encryption.decryptString(Buffer.from(field.value, "base64")));
        if (id !== manifest.id || name !== key || typeof value !== "string") throw new Error("Invalid plugin credential");
        values[key] = value;
      }
    }
    for (const field of manifest.env) {
      if (field.required && !values[field.key]) throw new Error(`Configure ${field.label} in Settings → Plugins`);
    }
    return { values, origins: data.origins };
  }

  async read(id: string, key: string) {
    const { storage } = await this.load(id);
    return Object.hasOwn(storage, key) ? storage[key] : undefined;
  }

  async keys(id: string) { return Object.keys((await this.load(id)).storage); }

  write(id: string, key: string, value: JsonValue | undefined, signal: AbortSignal) {
    return this.update(id, data => {
      signal.throwIfAborted();
      if (data.retained) throw new Error("Plugin data is retained");
      const storage = { ...data.storage };
      if (value === undefined) delete storage[key];
      else Object.defineProperty(storage, key, { value, enumerable: true, configurable: true });
      if (Buffer.byteLength(JSON.stringify(storage)) > 5 * 1024 * 1024) throw new Error("Plugin storage exceeds 5 MiB");
      data.storage = storage;
    });
  }

  clear(id: string, signal?: AbortSignal) {
    return this.update(id, data => { signal?.throwIfAborted(); data.storage = {}; });
  }

  retain(id: string, remove: boolean) {
    return this.update(id, data => {
      data.values = remove ? {} : Object.fromEntries(Object.entries(data.values).filter(([, value]) => !value.secret));
      data.origins = [];
      if (remove) data.storage = {};
      data.retained = !remove && (Object.keys(data.storage).length > 0 || Object.keys(data.values).length > 0);
    });
  }

  restore(id: string, restore: boolean) {
    return this.update(id, data => {
      if (!data.retained) return;
      if (!restore) { data.storage = {}; data.values = {}; }
      data.retained = false;
    });
  }
}
