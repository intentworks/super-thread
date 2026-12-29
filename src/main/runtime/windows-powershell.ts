import { win32 } from "node:path";

export const windowsPowerShell = win32.join(process.env.SystemRoot || "C:\\Windows",
  "System32", "WindowsPowerShell", "v1.0", "powershell.exe");

function quotePowerShellArgument(value: string): string {
  return `'${value.replace(/['\u2018-\u201b]/g, quote => quote + quote)}'`;
}

export function powerShellCommand(program: string, ...args: string[]): string {
  return "& " + [program, ...args].map(quotePowerShellArgument).join(" ");
}

export function powerShellTerminalArgs(cwd: string, command?: string): string[] {
  // Windows PowerShell can start in its installation directory despite ConPTY's cwd.
  const location = `Set-Location -LiteralPath ${quotePowerShellArgument(cwd)} -ErrorAction Stop`;
  return powerShellArgs(command ? `${location}\n${command}` : location, true);
}

export function powerShellArgs(command?: string, interactive = false, profile = true): string[] {
  const args = ["-NoLogo"];
  if (!profile) args.push("-NoProfile");
  if (!interactive) args.push("-NonInteractive");
  if (!command) return args;
  if (interactive) args.push("-NoExit");
  const encoding = "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)";
  const script = interactive ? command : `${encoding}
$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
try {
${command}
  if (-not $?) { exit 1 }
} catch {
  [Console]::Error.WriteLine($_.ToString())
  exit 1
}`;
  return [...args, "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
}

// Use the process tree for Windows where POSIX foreground groups are unavailable.
export const powerShellProcessArgs = powerShellArgs(
  'Get-CimInstance Win32_Process -ErrorAction Stop | ForEach-Object { "{0} {1} R {2}`t{3}" -f $_.ProcessId, $_.ParentProcessId, $_.Name, ($_.CommandLine -replace "[`r`n`t]", " ") }',
  false, false
);
