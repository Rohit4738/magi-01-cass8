import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface WorktreeInfo {
  path: string;
  branch: string | null;
  head: string | null;
}

export interface GitOverview {
  isGitRepo: boolean;
  currentBranch: string | null;
  worktrees: WorktreeInfo[];
  dirtyCount: number;
  changedFiles: string[];
  recentCommits: string[];
}

async function runGit(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd,
      timeout: 8000,
      windowsHide: true
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (err) {
    const e = err as { stdout?: string; stderr?: string; message?: string };
    return {
      ok: false,
      stdout: (e.stdout ?? '').trim(),
      stderr: (e.stderr ?? e.message ?? 'git failed').trim()
    };
  }
}

export function parseWorktreePorcelain(output: string): WorktreeInfo[] {
  if (!output.trim()) return [];
  const blocks = output.trim().split(/\r?\n\r?\n/);
  return blocks.map((block) => {
    let wtPath = '';
    let branch: string | null = null;
    let head: string | null = null;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) wtPath = line.slice('worktree '.length).trim();
      else if (line.startsWith('HEAD ')) head = line.slice('HEAD '.length).trim();
      else if (line.startsWith('branch ')) branch = line.slice('branch '.length).replace(/^refs\/heads\//, '').trim();
    }
    return { path: wtPath, branch, head };
  });
}

export async function getGitOverview(repoRoot: string): Promise<GitOverview> {
  if (!fs.existsSync(repoRoot)) {
    return { isGitRepo: false, currentBranch: null, worktrees: [], dirtyCount: 0, changedFiles: [], recentCommits: [] };
  }

  const check = await runGit(repoRoot, ['rev-parse', '--is-inside-work-tree']);
  if (!check.ok || check.stdout !== 'true') {
    return { isGitRepo: false, currentBranch: null, worktrees: [], dirtyCount: 0, changedFiles: [], recentCommits: [] };
  }

  const [branchRes, wtRes, statusRes, logRes] = await Promise.all([
    runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(repoRoot, ['worktree', 'list', '--porcelain']),
    runGit(repoRoot, ['status', '--short']),
    runGit(repoRoot, ['log', '-n', '5', '--oneline'])
  ]);

  const changedFiles = statusRes.ok && statusRes.stdout ? statusRes.stdout.split(/\r?\n/).slice(0, 12) : [];
  const recentCommits = logRes.ok && logRes.stdout ? logRes.stdout.split(/\r?\n/) : [];

  return {
    isGitRepo: true,
    currentBranch: branchRes.ok ? branchRes.stdout : null,
    worktrees: wtRes.ok ? parseWorktreePorcelain(wtRes.stdout) : [],
    dirtyCount: statusRes.ok && statusRes.stdout ? statusRes.stdout.split(/\r?\n/).length : 0,
    changedFiles,
    recentCommits
  };
}

export async function createTaskWorktree(
  repoRoot: string,
  agent: 'melchior' | 'casper',
  taskId: string
): Promise<{ worktreePath: string; branch: string }> {
  const safeTask = taskId.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeTask) throw new Error('Invalid taskId for worktree');

  const branch = `${agent}/${safeTask}`;
  const worktreePath = path.join(repoRoot, '.worktrees', agent, safeTask);
  fs.mkdirSync(path.dirname(worktreePath), { recursive: true });

  const res = await runGit(repoRoot, ['worktree', 'add', '-b', branch, worktreePath]);
  if (!res.ok) {
    throw new Error(`git worktree add failed: ${res.stderr}`);
  }
  return { worktreePath, branch };
}

export async function removeTaskWorktree(repoRoot: string, worktreePath: string): Promise<void> {
  const res = await runGit(repoRoot, ['worktree', 'remove', worktreePath]);
  if (!res.ok) {
    throw new Error(`git worktree remove failed: ${res.stderr}`);
  }
}
