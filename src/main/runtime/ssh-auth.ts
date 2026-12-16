import type { DeviceConnection } from "../../shared/domain";

type EnvironmentProvider = (connection: DeviceConnection) => NodeJS.ProcessEnv;
let environmentProvider: EnvironmentProvider | undefined;

/** Installed once by the main process; secrets never enter the bridge snapshot. */
export function configureSshAuthentication(provider: EnvironmentProvider): void { environmentProvider = provider; }
export function sshEnvironment(connection: DeviceConnection): NodeJS.ProcessEnv {
  if (!connection.config.credentialId) return {};
  if (!environmentProvider) throw new Error("SSH credentials are unavailable. Restart SuperThread and retry.");
  return environmentProvider(connection);
}

export function sshAuthenticationArgs(connection: DeviceConnection, batch = true): string[] {
  const { auth, identityFile, credentialId } = connection.config;
  const args = batch ? ["-o", `BatchMode=${credentialId ? "no" : "yes"}`] : auth && auth !== "ssh-config" ? ["-o", "BatchMode=no"] : [];
  if (auth === "password") args.push("-o", "PreferredAuthentications=password", "-o", "PasswordAuthentication=yes", "-o", "PubkeyAuthentication=no", "-o", "NumberOfPasswordPrompts=1");
  if (auth === "private-key" && identityFile) args.push("-i", identityFile, "-o", "IdentitiesOnly=yes", "-o", "PubkeyAuthentication=yes", "-o", "PreferredAuthentications=publickey");
  // Never silently accept an unknown or changed server while supplying saved credentials.
  if (credentialId) args.push("-o", "StrictHostKeyChecking=yes");
  return args;
}
