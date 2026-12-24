import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { AddRemoteDeviceInput, DeviceConnection } from "../../shared/domain";
import type { CredentialEncryption } from "./git-hosting-store";

type Config = DeviceConnection["config"];
const recordsSchema = z.record(z.string());
const binding = (config: Config): string => JSON.stringify([config.host, config.user || "", config.port ?? null, config.auth, config.identityFile ?? null]);
const askpassScript = `#!/bin/sh
case "$1" in
  *assword:*|*assphrase*) ;;
  *) exit 1 ;;
esac
exec /usr/bin/curl --silent --fail --max-time 5 --noproxy '*' --unix-socket "$SUPERTHREAD_SSH_SOCKET" -H "Authorization: Bearer $SUPERTHREAD_SSH_TOKEN" --data-urlencode "prompt=$1" http://localhost/credential
`;

/** Only encrypted, endpoint-bound secrets are persisted. The askpass helper contains no credentials. */
export class SshCredentialStore {
  private records: Record<string, string> = {};
  private writes: Promise<unknown> = Promise.resolve();
  private tokens = new Map<string, { credentialId: string; binding: string; prompt: string }>();
  private directory?: string;
  private server?: Server;
  constructor(private readonly path: string, private readonly encryption: CredentialEncryption) {}

  async initialize(): Promise<void> {
    try { this.records = recordsSchema.parse(JSON.parse(await readFile(this.path, "utf8"))); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Could not read saved SSH credentials."); }
    // The askpass broker is a Unix-domain socket and uses /bin/sh and curl.
    // Windows local workspaces need no SSH, so do not fail application
    // startup while preparing an SSH helper that cannot run on Windows.
    if (process.platform === "win32") return;
    // A short path avoids Unix socket length limits on macOS.
    this.directory = await mkdtemp(join(tmpdir(), "st-ssh-"));
    await chmod(this.directory, 0o700);
    await writeFile(join(this.directory, "askpass"), askpassScript, { mode: 0o700 });
    this.server = createServer(async (request, response) => {
      response.setHeader("Cache-Control", "no-store");
      const grant = this.tokens.get(request.headers.authorization?.replace(/^Bearer /, "") ?? "");
      try {
        if (request.method !== "POST" || request.url !== "/credential" || !grant) throw new Error();
        let body = "";
        for await (const chunk of request) { body += chunk; if (body.length > 8192) throw new Error(); }
        // ProxyJump inherits askpass too: never give a destination secret to another host's prompt.
        if (new URLSearchParams(body).get("prompt")?.trim() !== grant.prompt) throw new Error();
        response.end(this.secret(grant.credentialId, grant.binding));
      } catch { response.statusCode = 403; response.end(); }
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(join(this.directory!, "broker.sock"), resolve);
    });
    await chmod(join(this.directory, "broker.sock"), 0o600);
    this.server.unref();
  }

  async prepare(input: AddRemoteDeviceInput, current?: Config): Promise<Config> {
    const config: Config = { host: input.host, user: input.user, port: input.port,
      ...(input.auth ? { auth: input.auth } : {}),
      ...(input.auth === "private-key" ? { identityFile: input.identityFile } : {}) };
    if (config.auth && config.auth !== "ssh-config" && !config.user) throw new Error("Enter the SSH user.");
    if (config.auth === "private-key") {
      if (!config.identityFile || !(await stat(config.identityFile)).isFile()) throw new Error("Choose a local private key file.");
      if (config.identityFile.endsWith(".pub")) throw new Error("Choose the private key, not its .pub public key.");
    }
    const secret = input.auth === "password" ? input.password : input.auth === "private-key" ? input.keyPassphrase : undefined;
    if (secret !== undefined) {
      if (!this.encryption.isEncryptionAvailable()) throw new Error("Mac credential encryption is unavailable. Unlock your keychain and retry.");
      const credentialId = randomUUID();
      let encrypted: string;
      try { encrypted = this.encryption.encryptString(JSON.stringify({ binding: binding(config), secret })).toString("base64"); }
      catch { throw new Error("Could not encrypt SSH credentials. Unlock your keychain and retry."); }
      await this.update((draft) => { draft[credentialId] = encrypted; });
      config.credentialId = credentialId;
    } else if (current?.credentialId && binding(current) === binding(config)) {
      // Editing names/tunnels keeps the saved secret; changing its destination requires re-entry.
      config.credentialId = current.credentialId;
    } else if (config.auth === "password") throw new Error("Enter the SSH password for this connection.");
    return config;
  }

  environment(connection: DeviceConnection): NodeJS.ProcessEnv {
    if (!this.directory || !connection.config.credentialId) throw new Error("SSH credentials are unavailable.");
    const destination = binding(connection.config);
    this.secret(connection.config.credentialId, destination);
    let token = [...this.tokens].find(([, grant]) => grant.credentialId === connection.config.credentialId && grant.binding === destination)?.[0];
    if (!token) {
      const config = connection.config;
      let prompt: string;
      if (config.auth === "password") {
        const args = ["-G", ...(config.port ? ["-p", String(config.port)] : []), config.user ? `${config.user}@${config.host}` : String(config.host)];
        const effective = execFileSync("ssh", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
        const host = /^hostname (.+)$/m.exec(effective)?.[1];
        const user = /^user (.+)$/m.exec(effective)?.[1];
        if (!host || !user) throw new Error("Could not resolve this SSH host and user.");
        prompt = `${user}@${host}'s password:`;
      } else prompt = `Enter passphrase for key '${config.identityFile}':`;
      token = randomBytes(32).toString("hex");
      this.tokens.set(token, { credentialId: config.credentialId!, binding: destination, prompt });
    }
    return { SSH_ASKPASS: join(this.directory, "askpass"), SSH_ASKPASS_REQUIRE: "force",
      SUPERTHREAD_SSH_SOCKET: join(this.directory, "broker.sock"), SUPERTHREAD_SSH_TOKEN: token };
  }

  private secret(id: string, destination: string): string {
    try {
      if (!this.encryption.isEncryptionAvailable() || !this.records[id]) throw new Error();
      const value = JSON.parse(this.encryption.decryptString(Buffer.from(this.records[id], "base64")));
      if (value.binding !== destination || typeof value.secret !== "string") throw new Error();
      return value.secret;
    } catch { throw new Error("Could not unlock SSH credentials. Edit the device and re-enter its password or key passphrase."); }
  }

  async remove(id?: string): Promise<void> {
    if (!id) return;
    await this.update((draft) => { delete draft[id]; });
    for (const [token, grant] of this.tokens) if (grant.credentialId === id) this.tokens.delete(token);
  }

  private update(mutate: (draft: Record<string, string>) => void): Promise<void> {
    const write = this.writes.then(async () => {
      const draft = { ...this.records }; mutate(draft);
      await mkdir(dirname(this.path), { recursive: true });
      const temporary = `${this.path}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(draft), { mode: 0o600, flag: "wx" });
        await rename(temporary, this.path);
      } finally { await rm(temporary, { force: true }); }
      this.records = draft;
    });
    this.writes = write.catch(() => {});
    return write;
  }

  async close(): Promise<void> {
    this.tokens.clear();
    if (this.server) await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    if (this.directory) await rm(this.directory, { recursive: true, force: true });
  }
}
