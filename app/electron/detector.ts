import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { BinaryStatus } from './types';

const execFileAsync = promisify(execFile);

async function runCmd(
  exe: string,
  args: string[],
  envOverrides?: Record<string, string>,
  timeout = 4000
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(exe, args, {
      timeout,
      windowsHide: true,
      env: envOverrides ? { ...process.env, ...envOverrides } : process.env
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout ?? '').trim(),
      stderr: (e.stderr ?? e.message ?? 'Command failed').trim()
    };
  }
}

function findOpenCodeCli(): string | null {
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const appData = process.env.APPDATA ?? '';

  const stable = path.join(localAppData, 'Programs', 'ai.opencode.desktop', 'resources', 'opencode-cli.exe');
  if (fs.existsSync(stable)) return stable;

  const cliDir = path.join(appData, 'ai.opencode.desktop', 'cli');
  if (fs.existsSync(cliDir)) {
    const entries = fs.readdirSync(cliDir, { withFileTypes: true }).filter((d) => d.isDirectory());
    for (const entry of entries) {
      const candidate = path.join(cliDir, entry.name, 'opencode-cli.exe');
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

async function findCodexCli(): Promise<string | null> {
  const whereRes = await runCmd('where.exe', ['codex']);
  if (whereRes.ok && whereRes.stdout) {
    const first = whereRes.stdout.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  }

  const psRes = await runCmd(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      '(Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty InstallLocation)'
    ],
    undefined,
    5000
  );
  if (psRes.ok && psRes.stdout) {
    const installLoc = psRes.stdout.split(/\r?\n/)[0]?.trim();
    if (installLoc) {
      const candidate = path.join(installLoc, 'app', 'resources', 'codex.exe');
      const altCandidate = path.join(installLoc, 'resources', 'codex.exe');
      if (fs.existsSync(candidate)) return candidate;
      if (fs.existsSync(altCandidate)) return altCandidate;
    }
  }
  return null;
}

export async function detectEnvironment(
  magiRoot: string,
  overrides?: { openCodeCliOverride?: string; codexCliOverride?: string }
): Promise<{
  balthasar: BinaryStatus;
  casper: BinaryStatus;
  melchior: BinaryStatus;
  toolchains: BinaryStatus[];
}> {
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const antigravityExe = path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe');
  const agyInstalled = fs.existsSync(antigravityExe);
  const pySdkCheck = await runCmd('python', ['-c', 'import google.antigravity; print("ok")']);

  const balthasar: BinaryStatus = {
    agent: 'BALTHASAR',
    name: 'Google Antigravity',
    found: agyInstalled,
    path: agyInstalled ? antigravityExe : null,
    version: pySdkCheck.ok ? 'SDK + App' : agyInstalled ? 'Desktop App (Handoff Mode)' : null,
    mode: pySdkCheck.ok ? 'SDK + Handoff' : 'Handoff Ready',
    detail: pySdkCheck.ok
      ? 'google-antigravity Python SDK detected'
      : agyInstalled
        ? 'Antigravity.exe installed; Python SDK not installed (using Handoff Mode)'
        : 'Antigravity.exe not found'
  };

  const overrideOpenCode = overrides?.openCodeCliOverride?.trim();
  const openCodePath = overrideOpenCode && fs.existsSync(overrideOpenCode) ? overrideOpenCode : findOpenCodeCli();
  let openCodeVer: string | null = null;
  if (openCodePath) {
    const xdgTmp = path.join(os.tmpdir(), 'magi-opencode-probe');
    fs.mkdirSync(xdgTmp, { recursive: true });
    const ver = await runCmd(openCodePath, ['--version'], {
      XDG_DATA_HOME: xdgTmp,
      XDG_STATE_HOME: xdgTmp,
      XDG_CONFIG_HOME: xdgTmp
    });
    if (ver.ok) openCodeVer = ver.stdout.split(/\r?\n/)[0] ?? null;
  }

  const casper: BinaryStatus = {
    agent: 'CASPER',
    name: 'OpenCode CLI',
    found: Boolean(openCodePath),
    path: openCodePath,
    version: openCodeVer,
    mode: 'serve / plan / build',
    detail: openCodePath
      ? `Verified CLI${openCodeVer ? ` (${openCodeVer})` : ''}`
      : 'opencode-cli.exe not found in LocalAppData or AppData'
  };

  const overrideCodex = overrides?.codexCliOverride?.trim();
  const codexPath = overrideCodex && fs.existsSync(overrideCodex) ? overrideCodex : await findCodexCli();
  let codexVer: string | null = null;
  if (codexPath) {
    const ver = await runCmd(codexPath, ['--version']);
    if (ver.ok) codexVer = ver.stdout.split(/\r?\n/)[0] ?? null;
  }

  const melchior: BinaryStatus = {
    agent: 'MELCHIOR',
    name: 'OpenAI Codex CLI',
    found: Boolean(codexPath),
    path: codexPath,
    version: codexVer,
    mode: 'app-server / exec',
    detail: codexPath
      ? `Verified CLI${codexVer ? ` (${codexVer})` : ''}`
      : 'codex executable not resolved on PATH or Appx InstallLocation'
  };

  const [gitRes, rustRes, nodeRes] = await Promise.all([
    runCmd('git', ['--version']),
    runCmd('rustc', ['--version']),
    runCmd('node', ['-v'])
  ]);
  const exeHelper = path.join(path.dirname(process.execPath), 'magi-win32-helper.exe');
  const releaseHelper = path.join(magiRoot, 'native-helper', 'target', 'release', 'magi-win32-helper.exe');
  const gnuHelper = path.join(
    magiRoot,
    'native-helper',
    'target',
    'x86_64-pc-windows-gnu',
    'release',
    'magi-win32-helper.exe'
  );
  const helperPath = fs.existsSync(exeHelper)
    ? exeHelper
    : fs.existsSync(releaseHelper)
      ? releaseHelper
      : gnuHelper;
  const helperFound = fs.existsSync(helperPath);

  const toolchains: BinaryStatus[] = [
    {
      agent: 'TOOLCHAIN',
      name: 'Git',
      found: gitRes.ok,
      path: gitRes.ok ? 'git' : null,
      version: gitRes.ok ? gitRes.stdout : null,
      mode: 'worktree',
      detail: gitRes.ok ? gitRes.stdout : 'git not found'
    },
    {
      agent: 'TOOLCHAIN',
      name: 'Node.js',
      found: nodeRes.ok,
      path: nodeRes.ok ? 'node' : null,
      version: nodeRes.ok ? nodeRes.stdout : null,
      mode: 'runtime',
      detail: nodeRes.ok ? nodeRes.stdout : 'node not found'
    },
    {
      agent: 'TOOLCHAIN',
      name: 'Rust (rustc)',
      found: rustRes.ok,
      path: rustRes.ok ? 'rustc' : null,
      version: rustRes.ok ? rustRes.stdout : null,
      mode: 'native-helper',
      detail: rustRes.ok ? rustRes.stdout : 'rustc not found'
    },
    {
      agent: 'TOOLCHAIN',
      name: 'Win32 Helper',
      found: helperFound,
      path: helperFound ? helperPath : null,
      version: helperFound ? 'Built' : null,
      mode: 'job-objects+pdh',
      detail: helperFound ? 'magi-win32-helper.exe ready' : 'Pending TASK-005 (CASPER)'
    }
  ];

  return { balthasar, casper, melchior, toolchains };
}
