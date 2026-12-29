import { createHash } from "node:crypto";
import type { DeviceConnection } from "../../shared/domain";
import { deploymentCommand, type DeploymentStatus } from "../../shared/server-mode";
import { DeviceCommandRunner, type CommandRunner } from "../runtime/command-runner";

export function remoteDevice(connections: DeviceConnection[], id: string) {
  const device = connections.find((item) => item.deviceId === id);
  if (
    device?.transport !== "ssh" ||
    !device.config.host ||
    device.config.host.startsWith("-") ||
    device.config.user?.startsWith("-")
  )
    throw Error("Select an existing SSH device.");
  return device;
}

export function destination(connection: DeviceConnection) {
  const { host, user, port } = connection.config;
  return (user ? user + "@" : "") + host + (port ? ":" + port : "");
}

const macLabel = "com.superthread.server";
const macLogs = `target="gui/$(id -u)/${macLabel}"
if info=$(launchctl print "$target" 2>/dev/null); then
  echo "$info" | grep -E '^[[:space:]](state|pid|last exit code|runs) = ' || true
else
  echo 'LaunchAgent is not loaded. Check the Mac login session.'
fi
log="$HOME/.superthread/server/service.log"
if test -f "$log"; then tail -n 80 "$log"; fi`;

const installMac = `echo '== Checking macOS and launchd'
domain="gui/$(id -u)"
label="${macLabel}"
target="$domain/$label"
launchctl print "$domain" >/dev/null 2>&1 || {
  echo "Sign in to the Mac desktop as this SSH user and retry. Keep the Mac awake overnight."
  exit 1
}
node_bin=""
for candidate in "$(command -v node || true)" /opt/homebrew/bin/node /usr/local/bin/node /opt/homebrew/opt/node@24/bin/node /usr/local/opt/node@24/bin/node; do
  if test -x "$candidate" && "$candidate" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)'; then
    node_bin="$candidate"
    break
  fi
done
if test -z "$node_bin"; then
  node_bin=$("$SHELL" -lic 'node -p process.execPath' </dev/null 2>/dev/null | tail -n 1 || true)
fi
test -x "$node_bin" && "$node_bin" -e 'process.exit(Number(process.versions.node.split(".")[0]) < 24 ? 1 : 0)' || {
  echo 'Install Node.js 24 or newer on the Mac and retry.'
  exit 1
}
"$node_bin" --version
base="$HOME/.superthread"
units="$HOME/Library/LaunchAgents"
unit="$units/$label.plist"
log="$base/server/service.log"
mkdir -p "$base/server" "$units"
shlock -p "$$" -f "$base/deploy.pid" || { echo "Deployment already running."; exit 1; }
trap 'rm -f "$base/deploy.pid"' EXIT
stage=$(mktemp -d "$base/deploy.XXXXXXXX")
trap 'rm -rf -- "$stage"; rm -f "$base/deploy.pid"' EXIT
if test -e "$unit" && ! plutil -extract Label raw "$unit" | grep -Fxq "$label"; then
  echo "Another LaunchAgent owns this file."
  exit 1
fi
echo '== Uploading and verifying server'
cat > "$stage/server.mjs"
echo "$1  $stage/server.mjs" | shasum -a 256 --check
"$node_bin" --check "$stage/server.mjs"
ln -s "$node_bin" "$stage/server-node"
"$node_bin" -e '
  const [label, node, base, log] = process.argv.slice(1);
  const path = [require("node:path").dirname(node), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":");
  console.log(JSON.stringify({
    Label: label,
    ProgramArguments: [node, base + "/server.mjs"],
    EnvironmentVariables: {PATH: path},
    RunAtLoad: true, KeepAlive: true, ThrottleInterval: 5,
    StandardOutPath: log, StandardErrorPath: log,
    WorkingDirectory: base, Umask: 63
  }));
' "$label" "$node_bin" "$base" "$log" | plutil -convert xml1 -o "$stage/agent.plist" -
plutil -lint "$stage/agent.plist"
echo '== Installing macOS LaunchAgent'
active=no
if launchctl print "$target" >/dev/null 2>&1; then
  test -f "$unit" || { echo 'Another service owns this label.'; exit 1; }
  active=yes
fi
if test -f "$unit"; then cp "$unit" "$stage/previous-unit"; fi
if test -f "$base/server.mjs"; then cp "$base/server.mjs" "$stage/previous"; fi
if test -L "$base/server-node"; then cp -P "$base/server-node" "$stage/previous-node"; fi
# bootout can return while launchd is still removing the old job.
unloadMac() {
  launchctl bootout "$target" || return 1
  for attempt in {1..40}; do
    if ! launchctl print "$target" >/dev/null 2>&1; then return 0; fi
    sleep 0.25
  done
  echo 'Timed out waiting for the previous LaunchAgent to stop.'
  return 1
}
rollbackMac() {
  trap - ERR HUP TERM
  set +e
  echo '== Restoring previous installation'
  if launchctl print "$target" >/dev/null 2>&1; then unloadMac; fi
  if test -f "$stage/previous"; then mv "$stage/previous" "$base/server.mjs"; else rm -f "$base/server.mjs"; fi
  if test -L "$stage/previous-node"; then mv "$stage/previous-node" "$base/server-node"; else rm -f "$base/server-node"; fi
  if test -f "$stage/previous-unit"; then mv "$stage/previous-unit" "$unit"; else rm -f "$unit"; fi
  if test "$active" = yes; then launchctl bootstrap "$domain" "$unit"; fi
  exit 1
}
if test "$active" = yes; then unloadMac; fi
trap rollbackMac ERR HUP TERM
mv "$stage/server.mjs" "$base/server.mjs"
mv "$stage/server-node" "$base/server-node"
mv "$stage/agent.plist" "$unit"
echo '== Starting SuperThread Server'
launchctl bootstrap "$domain" "$unit" || rollbackMac
echo '== Checking server health'
for attempt in {1..20}; do
  if launchctl print "$target" >/dev/null 2>&1 &&
    echo '{"version":1,"operation":{"action":"health"}}' | "$node_bin" "$base/server.mjs" request | grep -Fq '"protocol":1'; then
    echo 'LaunchAgent active · protocol 1'
    exit 0
  fi
  sleep 1
done
if test -f "$log"; then tail -n 12 "$log"; fi
echo 'Health check failed.'
rollbackMac`;

// The bundle travels over stdin. Only its digest is passed as a shell argument.
export const installServer = `set -euo pipefail
umask 077
case "$(uname -s)" in
Darwin)
${installMac}
;;
Linux) echo '== Checking Linux and user services' ;;
*) echo "Choose a Linux or macOS device."; exit 1 ;;
esac
command -v node || { echo "Install Node.js 24 for noninteractive SSH sessions."; exit 1; }
node -e 'if (+process.versions.node.split(".")[0] < 24) throw Error("Node.js 24 or newer is required")'
node --version
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user show-environment >/dev/null || { echo "Start the systemd user manager for this SSH account."; exit 1; }
for tool in flock sha256sum loginctl journalctl; do
  command -v "$tool" >/dev/null || { echo "Missing dependency: $tool"; exit 1; }
done
base="$HOME/.superthread"
units="$HOME/.config/systemd/user"
mkdir -p "$base/server" "$units"
exec 9>"$base/deploy.lock"
flock -n 9 || { echo "Deployment already running."; exit 1; }
unit="$units/superthread.service"
if test -e "$unit" && ! grep -Fq 'Description=SuperThread Server' "$unit"; then
  echo "An unrelated superthread.service exists. Choose another account."
  exit 1
fi
if test "$(loginctl show-user "$(id -u)" -p Linger --value)" != yes; then
  echo "Enabling user services after logout"
  loginctl --no-ask-password enable-linger "$(id -u)" || { echo "Enable lingering for this account and retry."; exit 1; }
fi
stage=$(mktemp -d "$base/deploy.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
echo '== Uploading and verifying server'
cat > "$stage/server.mjs"
echo "$1  $stage/server.mjs" | sha256sum --check
node --check "$stage/server.mjs"
cat > "$stage/unit" <<EOF
[Unit]
Description=SuperThread Server
After=network.target

[Service]
Type=simple
UMask=0077
ExecStartPre=/usr/bin/rm -f %h/.superthread/server/api.sock
ExecStart="$(command -v node)" %h/.superthread/server.mjs
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
echo '== Installing user service'
if test -f "$base/server.mjs"; then cp "$base/server.mjs" "$stage/previous"; fi
if test -f "$unit"; then cp "$unit" "$stage/previous-unit"; fi
active=$(systemctl --user is-active superthread.service || true)
enabled=$(systemctl --user is-enabled superthread.service || true)
rollback() {
  trap - ERR HUP TERM
  set +e
  echo '== Restoring previous installation'
  systemctl --user stop superthread.service
  if test "$enabled" != enabled; then systemctl --user disable superthread.service; fi
  if test -f "$stage/previous"; then mv "$stage/previous" "$base/server.mjs"; else rm -f "$base/server.mjs"; fi
  if test -f "$stage/previous-unit"; then mv "$stage/previous-unit" "$unit"; else rm -f "$unit"; fi
  systemctl --user daemon-reload
  if test "$active" = active; then systemctl --user restart superthread.service; fi
  exit 1
}
trap rollback ERR HUP TERM
mv "$stage/server.mjs" "$base/server.mjs"
mv "$stage/unit" "$unit"
systemctl --user daemon-reload
systemctl --user enable superthread.service
echo '== Starting SuperThread Server'
systemctl --user restart superthread.service || rollback
echo '== Checking server health'
for attempt in {1..20}; do
  if systemctl --user is-active --quiet superthread.service &&
    echo '{"version":1,"operation":{"action":"health"}}' | node "$base/server.mjs" request | grep -Fq '"protocol":1'; then
    echo 'Service active · protocol 1'
    exit 0
  fi
  sleep 1
done
journalctl --user -u superthread.service -n 12 --no-pager || true
echo 'Health check failed.'
rollback`;

export const serviceLogs = `if test "$(uname -s)" = Darwin; then
${macLogs}
exit 0
fi
export XDG_RUNTIME_DIR="/run/user/$(id -u)"
systemctl --user show superthread.service -p LoadState -p ActiveState -p SubState -p ActiveEnterTimestamp
journalctl --user -u superthread.service --no-pager -n 80 -o short-iso`;

function safeLog(text: string) {
  return text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/(password|authorization|token|api[_-]?key|bearer)\b[^\n]*/gi, "$1 [redacted]")
    .slice(-24000);
}

interface Job {
  key: string;
  state: DeploymentStatus;
  controller: AbortController;
}

export class ServerDeployment {
  private jobs = new Map<string, Job>();

  constructor(
    private connections: () => DeviceConnection[],
    private bundle: () => Promise<Buffer>,
    private runner: (device: DeviceConnection) => CommandRunner = (device) => new DeviceCommandRunner(device),
  ) {}

  close() {
    for (const job of this.jobs.values()) job.controller.abort();
    this.jobs.clear();
  }

  reconcile() {
    if (!this.jobs.size) return;
    const connections = this.connections();
    for (const [id, job] of this.jobs) {
      const current = connections.find((item) => item.deviceId === id);
      if (JSON.stringify(current) !== job.key) {
        job.controller.abort();
        this.jobs.delete(id);
      }
    }
  }

  async request(raw: unknown): Promise<DeploymentStatus> {
    const { action, deviceId } = deploymentCommand.parse(raw);
    this.reconcile();
    const device = remoteDevice(this.connections(), deviceId);
    let job = this.jobs.get(deviceId);
    if (!job || (action === "deploy" && job.state.phase !== "running")) {
      job = {
        key: JSON.stringify(device),
        controller: new AbortController(),
        state: { deviceId, phase: "idle", step: "", log: "" },
      };
      this.jobs.set(deviceId, job);
    }
    if (action === "deploy" && job.state.phase === "idle") void this.deploy(device, job);
    if (action === "logs") {
      const result = await this.runner(device).run("bash", ["-c", serviceLogs], {
        signal: job.controller.signal,
        timeoutMs: 15000,
      });
      this.reconcile();
      if (this.jobs.get(deviceId) !== job) throw Error("Device changed. Refresh logs.");
      job.state.serviceLog = safeLog(result.stdout + "\n" + result.stderr);
    }
    return { ...job.state };
  }

  private async deploy(device: DeviceConnection, job: Job) {
    const { state, controller } = job;
    state.startedAt = Date.now();
    state.phase = "running";
    state.step = "Connecting";
    const append = (message: string) => {
      state.log = safeLog(state.log + message);
      const steps = [...state.log.matchAll(/^== (.+)$/gm)];
      state.step = steps.at(-1)?.[1] ?? state.step;
    };
    try {
      const bundle = await this.bundle();
      const hash = createHash("sha256").update(bundle).digest("hex");
      this.reconcile();
      controller.signal.throwIfAborted();
      await this.runner(device).run("bash", ["-c", installServer, "superthread", hash], {
        input: bundle.toString("utf8"),
        signal: controller.signal,
        onOutput: append,
        timeoutMs: 120000,
      });
      this.reconcile();
      controller.signal.throwIfAborted();
      state.phase = "ready";
      state.step = "Server ready";
    } catch (error) {
      state.phase = "failed";
      append("\n" + (error instanceof Error ? error.message : "Deployment failed."));
    } finally {
      state.finishedAt = Date.now();
    }
  }
}
