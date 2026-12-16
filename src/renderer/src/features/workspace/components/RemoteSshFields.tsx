import { Eye, EyeOff, FolderOpen } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { AddRemoteDeviceInput, DeviceConnection } from "@/shared/domain";
import { Field } from "./Modal";

export function useRemoteSshForm(current?: DeviceConnection["config"], open = true) {
  const [user, setUser] = useState(current?.user ?? "");
  const [port, setPort] = useState(current?.port?.toString() ?? "");
  const [auth, setAuth] = useState<NonNullable<AddRemoteDeviceInput["auth"]>>(current?.auth ?? "ssh-config");
  const [identityFile, setIdentityFile] = useState(current?.identityFile ?? "");
  const [password, setPassword] = useState("");
  const [keyPassphrase, setKeyPassphrase] = useState("");
  const config = { user: user.trim() || undefined, port: port ? Number(port) : undefined, auth,
    ...(auth === "private-key" ? { identityFile } : {}) };
  const input = { ...config, ...(auth === "password" && password ? { password } : {}), ...(auth === "private-key" && keyPassphrase ? { keyPassphrase } : {}) };
  const saved = (host: string): boolean => Boolean(current?.credentialId && host.trim() === current.host &&
    config.user === (current.user || undefined) && config.port === current.port && auth === current.auth &&
    config.identityFile === current.identityFile);
  const valid = (host: string): boolean => (!port || Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535) &&
    (auth === "ssh-config" || Boolean(user.trim())) && (auth !== "private-key" || Boolean(identityFile)) &&
    (auth !== "password" || Boolean(password) || saved(host));
  const clearSecrets = (): void => { setPassword(""); setKeyPassphrase(""); };
  useEffect(() => { if (!open) clearSecrets(); }, [open]);
  const reset = (): void => { setUser(""); setPort(""); setAuth("ssh-config"); setIdentityFile(""); clearSecrets(); };
  return { user, setUser, port, setPort, auth, setAuth, identityFile, setIdentityFile, password, setPassword, keyPassphrase, setKeyPassphrase, config, input, saved, valid, clearSecrets, reset };
}

export function RemoteSshFields({ form, host, disabled }: { form: ReturnType<typeof useRemoteSshForm>; host: string; disabled: boolean }): ReactNode {
  const id = useId();
  const [showSecret, setShowSecret] = useState(false);
  const saved = form.saved(host);
  const secret = form.auth === "password" ? form.password : form.keyPassphrase;
  const setSecret = form.auth === "password" ? form.setPassword : form.setKeyPassphrase;
  const chooseKey = async (): Promise<void> => {
    try { const path = await window.desktop.selectPrivateKey(); if (path) { form.setIdentityFile(path); form.setKeyPassphrase(""); } }
    catch (error) { toast.error(error instanceof Error ? error.message : String(error)); }
  };
  return <>
    <Field label="Authentication" hint="SSH config uses this Mac’s ~/.ssh/config and SSH Agent."><select name="sshAuthentication" value={form.auth} disabled={disabled} onChange={(event) => { form.setAuth(event.target.value as typeof form.auth); form.clearSecrets(); setShowSecret(false); }}><option value="ssh-config">SSH config / Agent</option><option value="password">Password</option><option value="private-key">Private key</option></select></Field>
    <div className="form-grid two">
      <Field label={form.auth === "ssh-config" ? "SSH user (optional)" : "SSH user (required)"} hint={form.auth === "ssh-config" ? "Leave empty to use your SSH configuration." : undefined}><input name="sshUser" autoComplete="username" autoCorrect="off" autoCapitalize="none" spellCheck={false} value={form.user} onChange={(event) => form.setUser(event.target.value)} required={form.auth !== "ssh-config"} maxLength={80} disabled={disabled} /></Field>
      <Field label="Port (optional)" hint="Leave empty to use SSH config, or default to 22."><input name="sshPort" type="number" value={form.port} onChange={(event) => form.setPort(event.target.value)} min="1" max="65535" placeholder="From SSH config" disabled={disabled} /></Field>
    </div>
    {form.auth === "private-key" && <div className="field"><label htmlFor={`${id}-key`}>Private key (required)</label><div className="path-control"><input id={`${id}-key`} name="sshPrivateKey" value={form.identityFile} readOnly required placeholder="Choose a private key on this Mac" disabled={disabled} /><button type="button" className="button" onClick={() => void chooseKey()} disabled={disabled}><FolderOpen size={14} /> Choose…</button></div><small>The file stays on this Mac. Select the private key, not the .pub file.</small></div>}
    {form.auth !== "ssh-config" && <div className="field"><label htmlFor={`${id}-secret`}>{form.auth === "password" ? saved ? "Password (leave empty to keep saved)" : "Password (required)" : saved ? "Key passphrase (leave empty to keep saved)" : "Key passphrase (optional)"}</label><div className="path-control"><input id={`${id}-secret`} name={form.auth === "password" ? "sshPassword" : "sshKeyPassphrase"} type={showSecret ? "text" : "password"} autoComplete="current-password" autoCorrect="off" autoCapitalize="none" spellCheck={false} value={secret} onChange={(event) => setSecret(event.target.value)} required={form.auth === "password" && !saved} maxLength={16384} disabled={disabled} aria-describedby={`${id}-secret-hint`} /><button type="button" className="icon-button" disabled={disabled} aria-label={showSecret ? "Hide secret" : "Show secret"} aria-pressed={showSecret} onClick={() => setShowSecret(!showSecret)}>{showSecret ? <EyeOff size={15} /> : <Eye size={15} />}</button></div><small id={`${id}-secret-hint`}>Encrypted on this Mac. Changing the host, user, port or key requires re-entering saved credentials.</small></div>}
    <p className="settings-hint">For a new host, first connect once in your system terminal to verify its host key.</p>
  </>;
}
