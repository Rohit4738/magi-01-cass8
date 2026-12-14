import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectWorktreeDiff, detectConflicts, integrateApprovedBranch, IntegrationVerificationError, rollbackIntegration } from "../../git-integrator/src/index.ts";

async function git(cwd: string, ...args: string[]): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    execFile("git", args, { cwd, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args.join(" ")} failed: ${String(stderr).trim()}`));
      else resolve(String(stdout).trim());
    });
  });
}

test("git-integrator: worktree diff, conflict detection, approval gate, and verification rollback", async () => {
  const root = await mkdtemp(join(tmpdir(), "magi-it-git-integrator-"));
  const repo = join(root, "repo");
  const worktree = join(root, "worktrees", "melchior", "TASK-INTEGRATION");
  let worktreeAdded = false;
  try {
    await mkdir(repo, { recursive: true });
    await git(repo, "init", "-q", "--initial-branch=main");
    await git(repo, "config", "user.name", "CASPER Integration Tests");
    await git(repo, "config", "user.email", "casper@example.invalid");
    await writeFile(join(repo, "shared.txt"), "base\n", "utf8");
    await git(repo, "add", "shared.txt");
    await git(repo, "commit", "-q", "-m", "init");
    const baseSha = await git(repo, "rev-parse", "HEAD");

    // collectWorktreeDiff: clean worktree, then untracked + uncommitted edits.
    await mkdir(join(root, "worktrees", "melchior"), { recursive: true });
    await git(repo, "worktree", "add", "-q", "-b", "melchior/TASK-INTEGRATION", worktree, "HEAD");
    worktreeAdded = true;
    const clean = await collectWorktreeDiff(repo, worktree);
    assert.equal(clean.checks.clean, true);
    assert.equal(clean.diffSummary.changedFileCount, 0);
    await writeFile(join(worktree, "feature.txt"), "feature\n", "utf8");
    await writeFile(join(worktree, "shared.txt"), "worktree edit\n", "utf8");
    const dirty = await collectWorktreeDiff(repo, worktree);
    assert.equal(dirty.checks.clean, false);
    assert.equal(dirty.checks.hasUntracked, true);
    assert.equal(dirty.checks.hasUncommitted, true);
    assert.deepEqual(dirty.changedFiles.map((file) => file.path).sort(), ["feature.txt", "shared.txt"]);
    await git(worktree, "add", "-A");
    await git(worktree, "commit", "-q", "-m", "feature work");
    await git(repo, "worktree", "remove", "--force", worktree);
    worktreeAdded = false;

    // Approval gate: no blank approval ID may touch the target branch.
    await assert.rejects(
      integrateApprovedBranch({ repoRoot: repo, sourceBranch: "melchior/TASK-INTEGRATION", targetBranch: "main", approvalId: " " }),
      /approvalId/,
    );
    assert.equal(await git(repo, "rev-parse", "main"), baseSha);
    assert.equal(await git(repo, "for-each-ref", "--format=%(refname)", "refs/magi/rollback"), "");

    // detectConflicts: non-destructive on a clean merge.
    const cleanMerge = await detectConflicts(repo, "melchior/TASK-INTEGRATION", "main");
    assert.equal(cleanMerge.hasConflicts, false);
    assert.deepEqual(cleanMerge.conflictingFiles, []);
    assert.equal(await git(repo, "rev-parse", "main"), baseSha);

    // Approved merge with passing verification.
    const merged = await integrateApprovedBranch({
      repoRoot: repo,
      sourceBranch: "melchior/TASK-INTEGRATION",
      targetBranch: "main",
      approvalId: "APP-IT-OK",
      testCommand: { executable: process.execPath, args: ["-e", "process.exit(0)"] },
    });
    assert.equal(merged.preMergeSha, baseSha);
    assert.notEqual(merged.mergeSha, baseSha);
    assert.equal(merged.verification.ran, true);
    assert.equal((await readFile(join(repo, "feature.txt"), "utf8")).replaceAll("\r\n", "\n"), "feature\n");
    assert.equal(await git(repo, "rev-parse", merged.rollbackRef), baseSha);

    // detectConflicts: opposing edits on the same file are reported without changing main.
    await git(repo, "switch", "-q", "-c", "casper/TASK-CONFLICT");
    await writeFile(join(repo, "shared.txt"), "feature version\n", "utf8");
    await git(repo, "add", "shared.txt");
    await git(repo, "commit", "-q", "-m", "conflicting feature edit");
    await git(repo, "switch", "-q", "main");
    await writeFile(join(repo, "shared.txt"), "main version\n", "utf8");
    await git(repo, "add", "shared.txt");
    await git(repo, "commit", "-q", "-m", "conflicting main edit");
    const beforeConflict = await git(repo, "rev-parse", "main");
    const conflict = await detectConflicts(repo, "casper/TASK-CONFLICT", "main");
    assert.equal(conflict.hasConflicts, true);
    assert.ok(conflict.conflictingFiles.includes("shared.txt"));
    assert.equal(await git(repo, "rev-parse", "main"), beforeConflict);
    assert.equal(await git(repo, "status", "--porcelain"), "");

    // Failed post-merge verification: target stays at pre-merge SHA and rollback restores it.
    await git(repo, "switch", "-q", "-c", "melchior/TASK-FAIL");
    await writeFile(join(repo, "unverified.txt"), "must not reach main\n", "utf8");
    await git(repo, "add", "unverified.txt");
    await git(repo, "commit", "-q", "-m", "unverified work");
    await git(repo, "switch", "-q", "main");
    const preMergeSha = await git(repo, "rev-parse", "main");
    await assert.rejects(
      integrateApprovedBranch({
        repoRoot: repo,
        sourceBranch: "melchior/TASK-FAIL",
        targetBranch: "main",
        approvalId: "APP-IT-FAIL",
        testCommand: { executable: process.execPath, args: ["-e", "process.exit(23)"] },
      }),
      (error: unknown) => {
        assert.ok(error instanceof IntegrationVerificationError);
        assert.equal(error.rollbackSha, preMergeSha);
        assert.equal(error.exitCode, 23);
        return true;
      },
    );
    assert.equal(await git(repo, "rev-parse", "main"), preMergeSha);
    assert.equal(await git(repo, "status", "--porcelain"), "");
    await assert.rejects(readFile(join(repo, "unverified.txt")), { code: "ENOENT" });
    const rollback = await rollbackIntegration(repo, "main", preMergeSha);
    assert.equal(rollback.restoredSha, preMergeSha);
    assert.equal(await git(repo, "rev-parse", "main"), preMergeSha);
  } finally {
    if (worktreeAdded) await git(repo, "worktree", "remove", "--force", worktree).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
