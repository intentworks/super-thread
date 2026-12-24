import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { WorkspaceService } from "../src/main/application/workspace-service";
import { JsonStore } from "../src/main/persistence/json-store";
import { WindowsTerminalService } from "../src/main/application/windows-terminal-service";
import { TerminalRuntime } from "../src/main/runtime/terminal-runtime";
import { powerShellArgs, powerShellCommand, windowsPowerShell } from "../src/main/runtime/windows-powershell";
import type { Device, DeviceConnection, Session, Workspace } from "../src/shared/domain";

const ok = { stdout: "", stderr: "", exitCode: 0 };

test("noninteractive PowerShell commands suppress progress and print terminating errors as text", () => {
  const args = powerShellArgs("throw 'disk is full'");
  const script = Buffer.from(args.at(-1)!, "base64").toString("utf16le");
  assert.match(script, /\$ProgressPreference = 'SilentlyContinue'/);
  assert.match(script, /\$ErrorActionPreference = 'Stop'/);
  assert.match(script, /\[Console\]::Error\.WriteLine\(\$_.ToString\(\)\)/);
});

test("Windows startup shares initialization, blocks on failure and retries before device startup", async t => {
  const dir = await mkdtemp(join(tmpdir(), "st-start-"));
  let attempts = 0;
  const windowsTerminal = new WindowsTerminalService({
    async run() { if (++attempts === 1) throw new Error("PowerShell unavailable"); return ok; }
  });
  const service = new WorkspaceService(new JsonStore(join(dir, "state.json")), undefined, undefined, undefined,
    undefined, undefined, undefined, undefined, undefined, false, windowsTerminal);
  t.after(async () => { service.shutdown(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  const start = service.initializeWindowsDevice();
  assert.equal(start, service.initializeWindowsDevice());
  await assert.rejects(start, /PowerShell unavailable/);
  await service.initializeWindowsDevice();
  assert.equal(attempts, 2);
  assert.equal(service.snapshot().deviceInitializations?.[0]?.status, "ready");
});

test("Windows runs local checks in PowerShell and skips Unix terminal integrations", async t => {
  const dir = await mkdtemp(join(tmpdir(), "st-native-"));
  let checks = 0;
  const windowsTerminal = new WindowsTerminalService({
    async run(program, args) {
      assert.equal(program, windowsPowerShell);
      assert.ok(args.includes("-NoProfile"));
      checks++;
      return ok;
    }
  });
  const run = async (program: string, args: string[]) => {
    assert.equal(program, windowsPowerShell);
    assert.match(Buffer.from(args.at(-1)!, "base64").toString("utf16le"), /codex --version/);
    return { ...ok, stdout: "codex 1.2.3" };
  };
  const terminal = new TerminalRuntime(undefined, undefined, undefined, undefined, async () => assert.fail("Unexpected Unix terminal scripts"));
  const service = new WorkspaceService(new JsonStore(join(dir, "state.json")), terminal, undefined, undefined,
    undefined, () => ({ run }), {
      async installRecording() { return assert.fail("Unexpected recording setup"); },
      async installPlanningSkill() { assert.fail("Unexpected planning skill setup"); }
    }, undefined, undefined, true, windowsTerminal);
  t.after(async () => { service.shutdown(); await rm(dir, { recursive: true, force: true }); });
  await service.initialize();
  await service.initializeWindowsDevice();
  assert.equal(service.snapshot().deviceInitializations?.[0]?.status, "ready");
  const local = service.snapshot().devices.find(device => device.type === "local")!;
  assert.equal(await service.runDeviceCommand(local.id, "codex --version"), "codex 1.2.3");
  assert.equal(windowsTerminal.usesPowerShell({ deviceId: "remote", transport: "ssh", config: {} }), false);
  assert.equal(checks, 1);
});

test("PowerShell opens a native Windows workspace and retains its ConPTY across reattachment", { skip: process.platform !== "win32", timeout: 20_000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "st-conpty-"));
  const cwd = join(root, "文 档's [work]");
  await mkdir(cwd);
  const device: Device = { id: "local", name: "This PC", type: "local", status: "online", createdAt: "now", codexRecordingEnabled: true };
  const connection: DeviceConnection = { deviceId: device.id, transport: "local", config: {} };
  const workspace = { id: "workspace", path: cwd } as Workspace;
  const session: Session = { id: "terminal", workspaceId: workspace.id, name: "Terminal", status: "running", shell: "powershell.exe", createdAt: "now" };
  const runtime = new TerminalRuntime(undefined, undefined, undefined, undefined, async () => assert.fail("Unexpected Unix terminal scripts"), () => true);
  t.after(async () => { runtime.kill(session.id); await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  const launched = AbortSignal.timeout(12_000);
  const output = (match: string | RegExp) => new Promise<void>((resolve, reject) => {
    const abort = () => {
      runtime.off("output", inspect);
      reject(new Error("Timed out waiting for PowerShell output"));
    };
    const inspect = () => {
      const data = runtime.attach(session.id).data.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
      if (!(typeof match === "string" ? data.includes(match) : match.test(data))) return;
      runtime.off("output", inspect);
      launched.removeEventListener("abort", abort);
      resolve();
    };
    if (launched.aborted) return abort();
    launched.addEventListener("abort", abort, { once: true });
    runtime.on("output", inspect);
    inspect();
  });
  await runtime.create(session, workspace, device, connection, undefined, undefined, powerShellCommand("Write-Output", "launch argument’s $literal"));
  await output("launch argument’s $literal");
  runtime.resize(session.id, 90, 25);
  const before = runtime.attach(session.id);
  runtime.write(session.id, "[Console]::WriteLine(('cwd ' + (Get-Location).ProviderPath))\r");
  await output(/cwd .*文 档's \[work\]/);
  assert.ok(runtime.attach(session.id).sequence > before.sequence);
  assert.deepEqual(await runtime.inspectPrograms([session.id]), [{ sessionId: session.id, programs: [], error: undefined }]);
  const exited = new Promise(resolve => runtime.once("exit", resolve));
  runtime.kill(session.id);
  await exited;
  assert.equal(runtime.has(session.id), false);
});

test("Windows PowerShell preserves literal Agent commands and reports verification failures", { skip: process.platform !== "win32" }, async () => {
  const result = spawnSync(windowsPowerShell, powerShellArgs(powerShellCommand("Write-Output", "文 ' ’ $x"), false, false), { timeout: 15_000, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "文 ' ’ $x");
  const failure = spawnSync(windowsPowerShell, powerShellArgs("cmd.exe /d /c exit 7", false, false), { timeout: 15_000 });
  assert.notEqual(failure.status, 0);
});
