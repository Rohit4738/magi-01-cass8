import { execFile as execFileCb } from "node:child_process";
import { access } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";

const VERSION_PATTERN = /codex-cli\s+(\S+)/i;

export interface DiscoveryOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  execFile?: (file: string, args: string[], options?: { timeout?: number; windowsHide?: boolean }) => Promise<{ stdout: string; stderr: string }>;
  fileExists?: (path: string) => Promise<boolean>;
}

const defaultExecFile: NonNullable<DiscoveryOptions["execFile"]> = (file, args, options = {}) =>
  new Promise((resolvePromise, rejectPromise) => {
    execFileCb(file, args, { ...options, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) rejectPromise(error);
      else resolvePromise({ stdout: String(stdout), stderr: String(stderr) });
    });
  });

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

function pathCandidates(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  const extensions = platform === "win32" ? [".EXE"] : [""];
  const names = platform === "win32" ? ["codex"] : ["codex"];
  return (env.PATH ?? "").split(delimiter).filter(Boolean).flatMap((dir) =>
    names.flatMap((name) => {
      const base = join(dir, name);
      return extensions.length && !/\.(exe)$/i.test(base)
        ? extensions.map((ext) => `${base}${ext}`)
        : [base];
    }),
  );
}

async function queryStoreInstallLocation(exec: NonNullable<DiscoveryOptions["execFile"]>): Promise<string | undefined> {
  const script = "$p=Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty InstallLocation; if ($p) { [Console]::Out.Write($p) }";
  for (const shell of ["powershell.exe", "pwsh.exe"]) {
    try {
      const { stdout } = await exec(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], { timeout: 5000, windowsHide: true });
      const location = stdout.trim();
      if (location) return location;
    } catch { /* Try the other installed PowerShell host. */ }
  }
  return undefined;
}

export async function discoverCodexExecutable(options: DiscoveryOptions = {}): Promise<{ path: string; version: string }> {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const exec = options.execFile ?? defaultExecFile;
  const fileExists = options.fileExists ?? exists;
  const candidates = pathCandidates(env, platform);

  if (platform === "win32") {
    const where = (env.SystemRoot ? join(env.SystemRoot, "System32", "where.exe") : "where.exe");
    try {
      const { stdout } = await exec(where, ["codex"], { timeout: 3000, windowsHide: true });
      candidates.unshift(...stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    } catch { /* PATH enumeration below remains available. */ }
  }

  const uniqueCandidates = [...new Set(candidates.filter((candidate) => platform !== "win32" || /\.exe$/i.test(candidate)).map((candidate) => resolve(candidate)))];
  let selected = "";
  for (const candidate of uniqueCandidates) {
    if (await fileExists(candidate)) { selected = candidate; break; }
  }

  if (!selected && platform === "win32") {
    const installLocation = await queryStoreInstallLocation(exec);
    if (installLocation) {
      const bundled = join(installLocation, "resources", "codex.exe");
      if (await fileExists(bundled)) selected = bundled;
    }
  }

  if (!selected) throw new Error("Codex CLI was not found on PATH or in the registered OpenAI.Codex package.");
  const { stdout, stderr } = await exec(selected, ["--version"], { timeout: 5000, windowsHide: true });
  const match = VERSION_PATTERN.exec(`${stdout}\n${stderr}`);
  if (!match?.[1]) throw new Error("The discovered executable did not report a recognizable codex-cli version.");
  return { path: selected, version: match[1] };
}
