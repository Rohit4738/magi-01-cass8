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

async function findAgyCli(): Promise<string | null> {
  const whereRes = await runCmd('where.exe', ['agy']);
  if (whereRes.ok && whereRes.stdout) {
    const first = whereRes.stdout.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  }
  const candidates = [
    path.join(path.dirname(process.execPath), 'tools', 'agy', 'agy.exe'),
    'D:\\rohit1\\tools\\agy\\agy.exe',
    path.join(process.env.USERPROFILE ?? '', '.local', 'bin', 'agy.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Links', 'agy.exe'),
    path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'antigravity-cli', 'agy.exe')
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

export async function detectEnvironment(
  magiRoot: string,
  overrides?: { openCodeCliOverride?: string; codexCliOverride?: string; agyCliOverride?: string }
): Promise<{
  balthasar: BinaryStatus;
  casper: BinaryStatus;
  melchior: BinaryStatus;
  agyCliPath: string | null;
  antigravityAppPath: string | null;
  toolchains: BinaryStatus[];
}> {
  const localAppData = process.env.LOCALAPPDATA ?? '';
  const antigravityExe = path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe');
  const agyInstalled = fs.existsSync(antigravityExe);
  const overrideAgy = overrides?.agyCliOverride?.trim();
  const agyCliPath = overrideAgy && fs.existsSync(overrideAgy) ? overrideAgy : await findAgyCli();
  let agyVer: string | null = null;
  if (agyCliPath) {
    const ver = await runCmd(agyCliPath, ['--version'], undefined, 6000);
    if (ver.ok) agyVer = ver.stdout.split(/\r?\n/)[0] ?? null;
  }
  const pySdkCheck = agyCliPath ? { ok: false } : await runCmd('python', ['-c', 'import google.antigravity; print("ok")']);

  const balthasar: BinaryStatus = {
    agent: 'BALTHASAR',
    name: 'Google Antigravity',
    found: Boolean(agyCliPath || agyInstalled),
    path: agyCliPath ?? (agyInstalled ? antigravityExe : null),
    version: agyVer ? `agy ${agyVer}` : pySdkCheck.ok ? 'SDK + App' : agyInstalled ? 'Desktop App (Handoff Mode)' : null,
    mode: agyCliPath ? 'agy CLI (auto / plan)' : pySdkCheck.ok ? 'SDK + Handoff' : 'Handoff Ready',
    detail: agyCliPath
      ? `Headless agy CLI${agyVer ? ` (${agyVer})` : ''} ready${agyInstalled ? ' + Desktop App' : ''}`
      : pySdkCheck.ok
        ? 'google-antigravity Python SDK detected'
        : agyInstalled
          ? 'Desktop App only; install agy CLI for autonomous control'
          : 'Antigravity not found'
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

  return {
    balthasar,
    casper,
    melchior,
    agyCliPath,
    antigravityAppPath: agyInstalled ? antigravityExe : null,
    toolchains
  };
}
