import { execFile as execFileCallback } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { promisify } from "node:util";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { ChangedFile, ConflictResult, IntegrateApprovedBranchOptions, IntegrationResult, RollbackResult, TestCommand, WorktreeDiff } from "./types.ts";

const execFile = promisify(execFileCallback);
const MAX_BUFFER = 16 * 1024 * 1024;

interface CommandOutput { stdout: string; stderr: string; exitCode: number }

export class CommandFailure extends Error {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  constructor(message: string, exitCode: number, stdout: string, stderr: string) {
    super(message);
    this.name = "CommandFailure";
    this.exitCode = exitCode;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

export class IntegrationVerificationError extends Error {
  readonly rollbackSha: string;
  readonly rollbackRef: string;
  readonly exitCode: number;
  readonly output: string;
  constructor(rollbackSha: string, rollbackRef: string, exitCode: number, output: string) {
    super(`Post-merge verification failed (exit ${exitCode}); target branch remains at rollback SHA ${rollbackSha}.`);
    this.name = "IntegrationVerificationError";
    this.rollbackSha = rollbackSha;
    this.rollbackRef = rollbackRef;
    this.exitCode = exitCode;
    this.output = output;
  }
}

export class IntegrationConflictError extends Error {
  readonly conflictingFiles: string[];
  readonly rollbackSha: string;
  constructor(files: string[], rollbackSha: string) {
    super(`Merge has conflicts${files.length ? `: ${files.join(", ")}` : "."}`);
    this.name = "IntegrationConflictError";
    this.conflictingFiles = files;
    this.rollbackSha = rollbackSha;
  }
}

async function run(file: string, args: string[], cwd: string): Promise<CommandOutput> {
  try {
    const result = await execFile(file, args, { cwd, encoding: "utf8", windowsHide: true, maxBuffer: MAX_BUFFER, shell: false });
    return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { code?: number | string; stdout?: string; stderr?: string };
    const exitCode = typeof failure.code === "number" ? failure.code : Number.parseInt(String(failure.code), 10);
    throw new CommandFailure(failure.message, Number.isFinite(exitCode) ? exitCode : -1, failure.stdout ?? "", failure.stderr ?? "");
  }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  return (await run("git", args, cwd)).stdout.trim();
}

async function canonical(path: string): Promise<string> { return realpath(resolve(path)); }

async function assertSameRepository(repoRoot: string, worktreePath: string): Promise<{ root: string; worktree: string }> {
  const root = await canonical(repoRoot);
  const worktree = await canonical(worktreePath);
  const [rootTop, worktreeTop] = await Promise.all([git(root, "rev-parse", "--show-toplevel"), git(worktree, "rev-parse", "--show-toplevel")]);
  if ((await canonical(rootTop)).toLowerCase() !== root.toLowerCase()) throw new Error("repoRoot must be the main repository worktree root.");
  if ((await canonical(worktreeTop)).toLowerCase() !== worktree.toLowerCase()) throw new Error("worktreePath must be a Git worktree root.");
  const [rootCommon, worktreeCommon] = await Promise.all([git(root, "rev-parse", "--git-common-dir"), git(worktree, "rev-parse", "--git-common-dir")]);
  const rootGitDir = await canonical(isAbsolute(rootCommon) ? rootCommon : resolve(root, rootCommon));
  const worktreeGitDir = await canonical(isAbsolute(worktreeCommon) ? worktreeCommon : resolve(worktree, worktreeCommon));
  if (rootGitDir.toLowerCase() !== worktreeGitDir.toLowerCase()) throw new Error("worktreePath does not belong to repoRoot.");
  return { root, worktree };
}

function parseStatus(output: string): ChangedFile[] {
  const entries = output.split("\0");
  const files: ChangedFile[] = [];
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index] ?? "";
    if (!entry) continue;
    const x = entry[0] ?? " ";
    const y = entry[1] ?? " ";
    const path = entry[2] === " " ? entry.slice(3) : entry.slice(2);
    const renamed = x === "R" || x === "C" || y === "R" || y === "C";
    const originalPath = renamed ? entries[++index] : undefined;
    files.push({
      path,
      status: `${x}${y}`,
      staged: x !== " " && x !== "?",
      unstaged: y !== " ",
      untracked: x === "?" && y === "?",
      ...(originalPath ? { originalPath } : {}),
    });
  }
  return files;
}

export async function collectWorktreeDiff(repoRoot: string, worktreePath: string): Promise<WorktreeDiff> {
  const roots = await assertSameRepository(repoRoot, worktreePath);
  const [statusOutput, diffSummary] = await Promise.all([
    git(roots.worktree, "status", "--porcelain=v1", "-z", "--untracked-files=all"),
    git(roots.worktree, "diff", "--stat", "HEAD", "--"),
  ]);
  const changedFiles = parseStatus(statusOutput);
  const hasUntracked = changedFiles.some((file) => file.untracked);
  const hasUncommitted = changedFiles.some((file) => !file.untracked && (file.staged || file.unstaged));
  return {
    repoRoot: roots.root,
    worktreePath: roots.worktree,
    changedFiles,
    diffSummary: { text: diffSummary, changedFileCount: changedFiles.length },
    checks: { clean: changedFiles.length === 0, hasUncommitted, hasUntracked },
  };
}

function validateBranch(branch: string): string {
  if (!branch || branch.startsWith("-") || branch.startsWith("refs/") || branch.includes("\\")) throw new Error(`Invalid local branch name: ${branch}`);
  return branch;
}

function conflictPaths(output: string): string[] {
  const paths: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.match(/(?:Merge conflict in |CONFLICT \([^)]*\): Merge conflict in )(.+)$/i);
    if (match?.[1]) paths.push(match[1].trim());
  }
  return [...new Set(paths)];
}

export async function detectConflicts(repoRoot: string, sourceBranch: string, targetBranch: string): Promise<ConflictResult> {
  const root = await canonical(repoRoot);
  const source = validateBranch(sourceBranch);
  const target = validateBranch(targetBranch);
  const sourceRef = `refs/heads/${source}`;
  const targetRef = `refs/heads/${target}`;
  await Promise.all([git(root, "rev-parse", "--verify", `${sourceRef}^{commit}`), git(root, "rev-parse", "--verify", `${targetRef}^{commit}`)]);
  try {
    const result = await run("git", ["merge-tree", "--write-tree", targetRef, sourceRef], root);
    return { repoRoot: root, sourceBranch: source, targetBranch: target, hasConflicts: false, conflictingFiles: [], details: result.stdout.trim() };
  } catch (error) {
    if (!(error instanceof CommandFailure) || error.exitCode !== 1) throw error;
    const details = error.stdout || error.stderr;
    return { repoRoot: root, sourceBranch: source, targetBranch: target, hasConflicts: true, conflictingFiles: conflictPaths(details), details: details.trim() };
  }
}

async function checkedOutBranchWorktree(repoRoot: string, targetBranch: string): Promise<string | undefined> {
  const listing = await git(repoRoot, "worktree", "list", "--porcelain");
  let currentPath: string | undefined;
  for (const line of listing.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) currentPath = line.slice("worktree ".length);
    if (line === `branch refs/heads/${targetBranch}` && currentPath) return currentPath;
  }
  return undefined;
}

async function assertClean(path: string): Promise<void> {
  const status = await git(path, "status", "--porcelain=v1", "-z", "--untracked-files=all");
  if (status) throw new Error(`Target branch worktree must be clean before integration: ${path}`);
}

async function runVerification(command: TestCommand, cwd: string): Promise<CommandOutput> {
  if (!command.executable.trim() || !Array.isArray(command.args) || command.args.some((arg) => typeof arg !== "string")) throw new Error("testCommand must provide an executable and string argument array.");
  return run(command.executable, command.args, cwd);
}

export async function integrateApprovedBranch(options: IntegrateApprovedBranchOptions): Promise<IntegrationResult> {
  if (typeof options.approvalId !== "string" || !options.approvalId.trim()) throw new Error("A non-empty approvalId is required; integration is fail-closed.");
  const repoRoot = await canonical(options.repoRoot);
  const sourceBranch = validateBranch(options.sourceBranch);
  const targetBranch = validateBranch(options.targetBranch);
  if (sourceBranch === targetBranch) throw new Error("sourceBranch and targetBranch must differ.");
  const sourceRef = `refs/heads/${sourceBranch}`;
  const targetRef = `refs/heads/${targetBranch}`;
  const [preMergeSha, sourceSha] = await Promise.all([
    git(repoRoot, "rev-parse", "--verify", `${targetRef}^{commit}`),
    git(repoRoot, "rev-parse", "--verify", `${sourceRef}^{commit}`),
  ]);
  void sourceSha;
  const targetWorktree = await checkedOutBranchWorktree(repoRoot, targetBranch);
  if (targetWorktree) await assertClean(targetWorktree);
  const rollbackRef = `refs/magi/rollback/${createHash("sha256").update(options.approvalId).digest("hex").slice(0, 16)}/${targetBranch}/${randomUUID()}`;
  await git(repoRoot, "update-ref", rollbackRef, preMergeSha);
  const candidateWorktree = await mkdtemp(join(tmpdir(), "magi-approved-merge-"));
  let candidateAdded = false;
  try {
    await git(repoRoot, "worktree", "add", "--detach", candidateWorktree, preMergeSha);
    candidateAdded = true;
    try {
      await git(candidateWorktree, "-c", "core.hooksPath=NUL", "merge", "--no-ff", "--no-edit", sourceRef);
    } catch (error) {
      if (error instanceof CommandFailure && error.exitCode === 1) {
        const status = await git(candidateWorktree, "status", "--porcelain=v1", "--untracked-files=all").catch(() => error.stdout);
        const files = status.split(/\r?\n/).filter((line) => line.startsWith("UU ") || line.startsWith("AA ") || line.startsWith("DD ")).map((line) => line.slice(3));
        throw new IntegrationConflictError(files, preMergeSha);
      }
      throw error;
    }
    const mergeSha = await git(candidateWorktree, "rev-parse", "HEAD");
    let verification = { ran: false, exitCode: 0 };
    if (options.testCommand) {
      try {
        const result = await runVerification(options.testCommand, candidateWorktree);
        verification = { ran: true, exitCode: result.exitCode };
      } catch (error) {
        if (!(error instanceof CommandFailure)) throw error;
        throw new IntegrationVerificationError(preMergeSha, rollbackRef, error.exitCode, `${error.stdout}${error.stderr}`);
      }
    }
    const currentTarget = await git(repoRoot, "rev-parse", "--verify", `${targetRef}^{commit}`);
    if (currentTarget !== preMergeSha) throw new Error("Target branch moved during integration; refusing to overwrite concurrent work.");
    await git(repoRoot, "update-ref", targetRef, mergeSha, preMergeSha);
    if (targetWorktree) {
      try { await git(targetWorktree, "reset", "--hard", mergeSha); }
      catch (error) {
        await git(repoRoot, "update-ref", targetRef, preMergeSha, mergeSha).catch(() => undefined);
        await git(targetWorktree, "reset", "--hard", preMergeSha).catch(() => undefined);
        throw error;
      }
    }
    return { sourceBranch, targetBranch, approvalId: options.approvalId, preMergeSha, mergeSha, rollbackRef, rollbackSha: preMergeSha, verification };
  } finally {
    if (candidateAdded) await git(repoRoot, "worktree", "remove", "--force", candidateWorktree).catch(async () => rm(candidateWorktree, { recursive: true, force: true }));
    else await rm(candidateWorktree, { recursive: true, force: true });
  }
}

export async function rollbackIntegration(repoRootPath: string, targetBranchName: string, rollbackShaValue: string): Promise<RollbackResult> {
  const repoRoot = await canonical(repoRootPath);
  const targetBranch = validateBranch(targetBranchName);
  const targetRef = `refs/heads/${targetBranch}`;
  const [previousSha, rollbackSha] = await Promise.all([
    git(repoRoot, "rev-parse", "--verify", `${targetRef}^{commit}`),
    git(repoRoot, "rev-parse", "--verify", `${rollbackShaValue}^{commit}`),
  ]);
  const targetWorktree = await checkedOutBranchWorktree(repoRoot, targetBranch);
  if (targetWorktree) {
    await assertClean(targetWorktree);
    await git(targetWorktree, "reset", "--hard", rollbackSha);
  } else {
    await git(repoRoot, "update-ref", targetRef, rollbackSha, previousSha);
  }
  return { targetBranch, previousSha, restoredSha: rollbackSha };
}

export type { ChangedFile, ConflictResult, IntegrateApprovedBranchOptions, IntegrationResult, RollbackResult, TestCommand, WorktreeDiff } from "./types.ts";
