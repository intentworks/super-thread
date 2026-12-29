import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { ServerDeployment, installServer, serviceLogs } from "../src/main/application/server-deployment";
import type { DeviceConnection } from "../src/shared/domain";

const remote: DeviceConnection = {
  deviceId: "remote",
  transport: "ssh",
  config: { host: "fixture", port: 2222, user: "me" },
};
const deploy = { action: "deploy", deviceId: remote.deviceId };
const status = { ...deploy, action: "status" };
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("server deployment joins concurrent requests, streams logs and expires replaced connections", async () => {
  let device = remote;
  let finish!: () => void;
  let signal: AbortSignal | undefined;
  let count = 0;
  const jobs = new ServerDeployment(
    () => [device],
    async () => Buffer.from("server code"),
    (selected) => ({
      async run(program, args, options) {
        assert.equal(selected, remote);
        assert.equal(program, "bash");
        assert.equal(args[1], installServer);
        assert.equal(options?.input, "server code");
        signal = options?.signal;
        count++;
        options?.onOutput?.("== Checking server health\nAuthorization: Bearer private-value\n");
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    }),
  );
  await Promise.all([jobs.request(deploy), jobs.request(deploy)]);
  assert.equal(count, 1);
  const progress = await jobs.request(status);
  assert.equal(progress.phase, "running");
  assert.equal(progress.step, "Checking server health");
  assert.doesNotMatch(progress.log, /private-value/);
  device = { ...remote, config: { host: "replacement" } };
  jobs.reconcile();
  assert.ok(signal?.aborted);
  finish();
  await settle();
  assert.equal((await jobs.request(status)).phase, "idle");
  await assert.rejects(jobs.request({ ...deploy, deviceId: "local" }));
  await assert.rejects(jobs.request({ ...deploy, command: "unexpected" }));
});

test("failed installation can retry and read bounded journal output", async () => {
  let fail = true;
  const jobs = new ServerDeployment(
    () => [remote],
    async () => Buffer.from("code"),
    () => ({
      async run() {
        if (fail) throw Error("No user service manager");
        return { stdout: "a".repeat(30000) + "ActiveState=active", stderr: "", exitCode: 0 };
      },
    }),
  );
  await jobs.request(deploy);
  await settle();
  const failed = await jobs.request(status);
  assert.equal(failed.phase, "failed");
  assert.match(failed.log, /No user service/);
  fail = false;
  await jobs.request(deploy);
  await settle();
  const ready = await jobs.request({ ...deploy, action: "logs" });
  assert.equal(ready.phase, "ready");
  assert.match(ready.serviceLog!, /ActiveState=active/);
  assert.ok(ready.serviceLog!.length <= 24000);
});

test(
  "installer verifies the input and restores the earlier unit and bundle on restart failure",
  { skip: process.platform === "win32" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "deployment-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const stubs = `
      uname() { echo Linux; }
      loginctl() { echo yes; }
      flock() { return 0; }
      journalctl() { return 0; }
      systemctl() {
        case "$2" in
          is-active) echo active ;;
          is-enabled) echo enabled ;;
          restart) test "$failRestart" = no ;;
        esac
      }
      node() {
        if test "$#" -ge 2 && test "$2" = request; then echo '{"reply":{"protocol":1}}'; else command node "$@"; fi
      }
      sha256sum() { shasum -a 256 --check; }
    `;
    const run = (input: string, failRestart = "no") =>
      spawnSync(
        "bash",
        [
          "-c",
          stubs + installServer.replaceAll("$HOME", "$fixture"),
          "superthread",
          createHash("sha256").update(input).digest("hex"),
        ],
        {
          env: { ...process.env, fixture: root, failRestart },
          input,
          encoding: "utf8",
          timeout: 5000,
        },
      );
    const first = run("export const version=1");
    assert.equal(first.status, 0, first.stderr);
    const bundle = join(root, ".superthread/server.mjs");
    assert.equal(readFileSync(bundle, "utf8"), "export const version=1");
    const second = run("export const version=2", "yes");
    assert.notEqual(second.status, 0);
    assert.match(second.stdout, /Restoring previous/);
    assert.equal(readFileSync(bundle, "utf8"), "export const version=1");
    assert.match(
      readFileSync(join(root, ".config/systemd/user/superthread.service"), "utf8"),
      /Restart=on-failure/,
    );
  },
);

test(
  "macOS LaunchAgent installs, reads logs and restores the prior version on failed upgrade",
  { skip: process.platform !== "darwin" },
  (t) => {
    const root = mkdtempSync(join(tmpdir(), "server Mac & test-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const launchctl = `
      launchctl() {
        case "$1" in
          print)
            if test "$scenario" = signed-out; then return 1; fi
            if test "$2" = "gui/$(id -u)"; then return 0; fi
            test -f "$fixture/loaded" || return 1
            echo " state = running"
          ;;
          bootout) rm -f "$fixture/loaded" ;;
          bootstrap)
            if grep -q broken "$fixture/.superthread/server.mjs"; then return 1; fi
            plutil -lint "$3" || return 1
            touch "$fixture/loaded"
            echo "LaunchAgent started" >> "$fixture/.superthread/server/service.log"
          ;;
          *) return 1 ;;
        esac
      }
    `;
    const run = (script: string, input = "", scenario = "normal") =>
      spawnSync(
        "/bin/bash",
        [
          "-c",
          launchctl + script.replaceAll("$HOME", "$fixture"),
          "superthread",
          createHash("sha256").update(input).digest("hex"),
        ],
        {
          env: { ...process.env, fixture: root, scenario },
          input,
          encoding: "utf8",
          timeout: 8000,
        },
      );
    const bundle = "console.log(JSON.stringify({reply:{protocol:1}}));";
    const missing = run(installServer, bundle, "signed-out");
    assert.notEqual(missing.status, 0);
    assert.match(missing.stdout, /Sign in to the Mac desktop/);
    const first = run(installServer, bundle);
    assert.equal(first.status, 0, first.stdout + first.stderr);
    assert.match(first.stdout, /LaunchAgent active/);
    const plist = join(root, "Library/LaunchAgents/com.superthread.server.plist");
    const config = JSON.parse(
      spawnSync("plutil", ["-convert", "json", "-o", "-", plist], { encoding: "utf8" }).stdout,
    );
    assert.equal(config.Label, "com.superthread.server");
    assert.equal(config.RunAtLoad, true);
    assert.equal(config.ProgramArguments[1], join(root, ".superthread/server.mjs"));
    assert.equal(config.StandardOutPath, config.StandardErrorPath);
    const upgrade = run(installServer, "// broken");
    assert.notEqual(upgrade.status, 0);
    assert.match(upgrade.stdout, /Restoring previous/);
    assert.equal(readFileSync(join(root, ".superthread/server.mjs"), "utf8"), bundle);
    const logs = run(serviceLogs);
    assert.match(logs.stdout, /state = running/);
    assert.match(logs.stdout, /LaunchAgent started/);
  },
);
