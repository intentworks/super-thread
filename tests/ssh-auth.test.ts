import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { SshCredentialStore } from "../src/main/persistence/ssh-credential-store";
import { configureSshAuthentication, sshAuthenticationArgs } from "../src/main/runtime/ssh-auth";
import { DeviceCommandRunner } from "../src/main/runtime/command-runner";
import { sshTerminalArgs, TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { sshTunnelArgs, SshTunnelSupervisor } from "../src/main/runtime/ssh-tunnel-supervisor";
import { WorkspaceFileRuntime } from "../src/main/runtime/workspace-file-runtime";
import { addRemoteDeviceSchema, updateRemoteDeviceSchema } from "../src/shared/contract";
import type { DeviceConnection, Device, Session, Workspace } from "../src/shared/domain";
import type { IPty } from "node-pty";
import { testEncryption } from "./helpers/git-hosting";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";

const run = promisify(execFile);
const connection = (config: DeviceConnection["config"]): DeviceConnection => ({ deviceId: "remote", transport: "ssh", config });

test("remote device contract accepts aliases with no user/port and validates explicit auth", () => {
  const alias = { name: "CUDA", host: "dev3-cuda" };
  assert.deepEqual(addRemoteDeviceSchema.parse(alias), alias);
  assert.equal(updateRemoteDeviceSchema.safeParse({ ...alias, id: "remote", user: "" }).success, true);
  assert.equal(addRemoteDeviceSchema.safeParse({ ...alias, auth: "password" }).success, false);
  assert.equal(addRemoteDeviceSchema.safeParse({ ...alias, auth: "private-key", user: "builder" }).success, false);
  assert.equal(addRemoteDeviceSchema.safeParse({ ...alias, auth: "password", user: "builder", password: " a secret " }).success, true);
  for (const host of ["-F", "user@host", "host\n-oProxyCommand=bad"]) assert.equal(addRemoteDeviceSchema.safeParse({ ...alias, host }).success, false);
  assert.equal(addRemoteDeviceSchema.safeParse({ ...alias, password: "secret" }).success, false);
});

test("saved SSH secrets are encrypted, endpoint-bound, survive restart and reach only matching askpass prompts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ssh-auth-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "secrets.json"), cipher = testEncryption();
  const store = new SshCredentialStore(path, cipher);
  await store.initialize(); t.after(() => store.close());
  const input = { name: "GPU", host: "gpu.example", user: "builder", auth: "password" as const, password: " a test password ' $() " };
  const config = await store.prepare(input);
  const disk = await readFile(path, "utf8");
  assert.ok(!disk.includes(input.password));
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(config).includes(input.password));
  const env = store.environment(connection(config));
  assert.ok(!JSON.stringify(env).includes(input.password));
  assert.equal((await stat(dirname(env.SSH_ASKPASS!))).mode & 0o777, 0o700);
  assert.ok(!(await readFile(env.SSH_ASKPASS!, "utf8")).includes(input.password));
  const ask = (prompt: string) => run(env.SSH_ASKPASS!, [prompt], { env: { ...process.env, ...env } });
  assert.equal((await ask("builder@gpu.example's password: ")).stdout, input.password);
  await assert.rejects(ask("builder@jump.example's password: "));
  await assert.rejects(ask("Are you sure you want to continue connecting (yes/no)? "));
  assert.throws(() => store.environment(connection({ ...config, host: "other.example" })), /unlock SSH/);
  const { password: _password, ...edit } = input;
  assert.equal((await store.prepare({ ...edit, name: "Renamed" }, config)).credentialId, config.credentialId);
  await assert.rejects(store.prepare({ ...edit, host: "other.example" }, config), /Enter the SSH password/);
  const reloaded = new SshCredentialStore(path, cipher);
  await reloaded.initialize(); t.after(() => reloaded.close());
  const restoredEnv = reloaded.environment(connection(config));
  assert.equal((await run(restoredEnv.SSH_ASKPASS!, ["builder@gpu.example's password: "], { env: { ...process.env, ...restoredEnv } })).stdout, input.password);
  cipher.isEncryptionAvailable = () => false;
  assert.throws(() => reloaded.environment(connection(config)), /unlock SSH/);
  await assert.rejects(store.prepare(input), /encryption is unavailable/);
  cipher.isEncryptionAvailable = () => true;
  await store.remove(config.credentialId);
  await assert.rejects(ask("builder@gpu.example's password: "));
});

test("private-key selection supports encrypted keys without leaking passphrases or satisfying password prompts", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ssh-key-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const key = join(directory, "private key");
  await writeFile(key, "fixture", { mode: 0o600 });
  const store = new SshCredentialStore(join(directory, "secrets.json"), testEncryption());
  await store.initialize(); t.after(() => store.close());
  const config = await store.prepare({ name: "GPU", host: "gpu.example", user: "builder", auth: "private-key", identityFile: key, keyPassphrase: "test passphrase" });
  const env = store.environment(connection(config));
  assert.equal((await run(env.SSH_ASKPASS!, [`Enter passphrase for key '${key}': `], { env: { ...process.env, ...env } })).stdout, "test passphrase");
  await assert.rejects(run(env.SSH_ASKPASS!, ["builder@gpu.example's password: "], { env: { ...process.env, ...env } }));
  await writeFile(`${key}.pub`, "public");
  await assert.rejects(store.prepare({ name: "GPU", host: "gpu.example", user: "builder", auth: "private-key", identityFile: `${key}.pub` }), /not its .pub/);
});

test("commands, file reads, tunnels and embedded terminals share authentication; aliases preserve SSH defaults", async () => {
  const alias = connection({ host: "dev3-cuda" });
  const calls: Array<{ args: string[]; env?: NodeJS.ProcessEnv; input?: string }> = [];
  const runner = {
    async run(_program: string, args: string[], options?: { env?: NodeJS.ProcessEnv; input?: string }) {
      calls.push({ args, env: options?.env, input: options?.input });
      return { stdout: "", stderr: "", exitCode: 0 };
    }
  };
  await new DeviceCommandRunner(alias, runner).run("pwd", []);
  assert.deepEqual(calls[0]!.args, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "dev3-cuda", "'pwd'"]);
  assert.ok(!sshTerminalArgs(alias, "pwd").includes("-p"));
  assert.equal(sshTunnelArgs(alias).at(-1), "dev3-cuda");
  const key = connection({ host: "gpu.example", user: "builder", auth: "private-key", identityFile: "/tmp/my key" });
  for (const args of [sshTerminalArgs(key, "pwd"), sshTunnelArgs(key)]) assert.ok(args.includes("/tmp/my key"));
  const password = connection({ host: "gpu.example", user: "builder", auth: "password", credentialId: "opaque-id" });
  configureSshAuthentication(() => ({ SSH_ASKPASS: "/test/askpass", SSH_ASKPASS_REQUIRE: "force" }));
  await new DeviceCommandRunner(password, runner).run("pwd", []);
  assert.equal(calls[1]!.env?.SSH_ASKPASS, "/test/askpass");
  assert.ok(calls[1]!.args.includes("BatchMode=no"));
  const source = "print('Terminal helper source')";
  await new DeviceCommandRunner(password, runner).run("python3", ["-"], { input: source });
  assert.equal(calls[2]!.input, source);
  assert.ok(calls[2]!.args.includes("-T") && calls[2]!.args.includes("BatchMode=no"));
  assert.ok(!calls[2]!.args.join(" ").includes(source));
  assert.ok(sshAuthenticationArgs(password).includes("StrictHostKeyChecking=yes"));
  await new WorkspaceFileRuntime("/srv", password, {
    async run(_program, args, options) {
      assert.equal(options.env?.SSH_ASKPASS, "/test/askpass");
      assert.ok(args.includes("BatchMode=no"));
      return Buffer.from("file");
    },
    async stream() { assert.fail("Preview bytes should use the bounded reader"); }
  }).read("file.md");
  let tunnelEnv: NodeJS.ProcessEnv | undefined;
  const tunnels = new SshTunnelSupervisor((_args, env) => { tunnelEnv = env; throw new Error("test spawn"); });
  tunnels.sync([{ ...password, config: { ...password.config, tunnels: [{ direction: "local-to-remote", sourcePort: 3456, destinationHost: "localhost", destinationPort: 3456 }] } }]);
  assert.equal(tunnelEnv?.SSH_ASKPASS, "/test/askpass"); tunnels.stop();
  const runtime = new TerminalRuntime(undefined, (_program, _args, options) => {
    assert.equal(options.env?.SSH_ASKPASS, "/test/askpass");
    return { pid: 1, onData() {}, onExit() {}, kill() {} } as unknown as IPty;
  }, undefined, undefined, async () => "[SuperThread] Terminal scripts ready.");
  await runtime.create({ id: "terminal", kind: "shell" } as Session, { path: "/srv" } as Workspace, { id: "remote", type: "remote" } as Device, password);
  runtime.kill("terminal");
});

test("device saves keep secrets outside snapshots, serialize replacements, roll back conflicts and remove unused credentials", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ssh-device-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const secretsPath = join(directory, "secrets.json"), snapshotPath = join(directory, "state.json");
  const credentials = new SshCredentialStore(secretsPath, testEncryption());
  await credentials.initialize(); t.after(() => credentials.close());
  const store = new JsonStore(snapshotPath);
  const service = new WorkspaceService(store, undefined, undefined, undefined,
    { sync() {}, stop() {}, reconnectAll() {}, setReconnectEnabled() {} },
    () => ({ async run() { return { stdout: "", stderr: "", exitCode: 0 }; } }), undefined, undefined, credentials);
  await service.initialize(); t.after(() => service.shutdown());
  const base = { name: "GPU", host: "gpu.example", user: "builder", auth: "password" as const, codexRecordingEnabled: false };
  await service.addDevice({ ...base, password: "test secret" });
  const device = service.snapshot().devices.find((item) => item.type === "remote")!;
  const original = service.snapshot().connections.find((item) => item.deviceId === device.id)!;
  assert.ok(!JSON.stringify(service.snapshot()).includes("test secret"));
  assert.ok(!(await readFile(snapshotPath, "utf8")).includes("test secret"));
  await Promise.all([
    service.updateDevice({ ...base, id: device.id, password: "replacement secret" }),
    service.updateDevice({ ...base, id: device.id, name: "Renamed" })
  ]);
  const replaced = service.snapshot().connections.find((item) => item.deviceId === device.id)!;
  assert.notEqual(replaced.config.credentialId, original.config.credentialId);
  assert.equal(Object.keys(JSON.parse(await readFile(secretsPath, "utf8"))).length, 1);
  assert.doesNotThrow(() => credentials.environment(replaced));
  await assert.rejects(service.updateDevice({ ...base, id: device.id, host: "other.example" }), /Enter the SSH password/);
  const tunnel = { direction: "local-to-remote" as const, sourcePort: 3456, destinationHost: "localhost", destinationPort: 3456 };
  await service.addDevice({ name: "Other", host: "other.example", tunnels: [tunnel], codexRecordingEnabled: false });
  await assert.rejects(service.updateDevice({ ...base, id: device.id, password: "rejected replacement", tunnels: [tunnel] }), /already has a tunnel/);
  assert.equal(service.snapshot().connections.find((item) => item.deviceId === device.id)!.config.credentialId, replaced.config.credentialId);
  assert.equal(Object.keys(JSON.parse(await readFile(secretsPath, "utf8"))).length, 1);
  await service.deleteDevice(device.id);
  assert.deepEqual(JSON.parse(await readFile(secretsPath, "utf8")), {});
});
