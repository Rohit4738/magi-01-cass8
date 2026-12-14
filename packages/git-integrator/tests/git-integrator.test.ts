import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { collectWorktreeDiff, detectConflicts, integrateApprovedBranch, IntegrationVerificationError, rollbackIntegration } from "../src/index.ts";

const execFile = promisify(execFileCallback);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execFile("git", args, { cwd, encoding: "utf8", windowsHide: true, shell: false });
  return result.stdout.trim();
}

async function createRepo() {
  const base = await mkdtemp(join(tmpdir(), "magi-git-integrator-test-"));
  const repo = join(base, "repo");
  await mkdir(repo);
  await git(repo, "init", "--initial-branch=main");
  await git(repo, "config", "user.name", "MAGI Tests");
  await git(repo, "config", "user.email", "magi-tests@example.invalid");
  await writeFile(join(repo, "shared.txt"), "base\n", "utf8");
  await git(repo, "add", "shared.txt");
  await git(repo, "commit", "-m", "initial");
  const baseSha = await git(repo, "rev-parse", "HEAD");
  return { base, repo, baseSha };
}

async function createFeature(repo: string, fileName = "feature.txt", content = "feature\n"): Promise<void> {
  await git(repo, "switch", "-c", "feature");
  await writeFile(join(repo, fileName), content, "utf8");
  await git(repo, "add", fileName);
  await git(repo, "commit", "-m", "feature work");
  await git(repo, "switch", "main");
}

test("collectWorktreeDiff reports clean and untracked worktree state; approved merge is rollbackable", async () => {
  const env = await createRepo();
  const worktree = join(env.base, "feature-worktree");
  try {
    await createFeature(env.repo);
    const clean = await collectWorktreeDiff(env.repo, env.repo);
    assert.equal(clean.checks.clean, true);
    assert.equal(clean.diffSummary.changedFileCount, 0);

    await git(env.repo, "worktree", "add", worktree, "feature");
    await writeFile(join(worktree, "untracked.txt"), "temporary\n", "utf8");
    await writeFile(join(worktree, "shared.txt"), "uncommitted edit\n", "utf8");
    const diff = await collectWorktreeDiff(env.repo, worktree);
    assert.equal(diff.checks.clean, false);
    assert.equal(diff.checks.hasUntracked, true);
    assert.equal(diff.checks.hasUncommitted, true);
    assert.deepEqual(diff.changedFiles.map((file) => file.path).sort(), ["shared.txt", "untracked.txt"]);
    await git(env.repo, "worktree", "remove", "--force", worktree);

    const result = await integrateApprovedBranch({
      repoRoot: env.repo, sourceBranch: "feature", targetBranch: "main", approvalId: "approval-15",
      testCommand: { executable: process.execPath, args: ["-e", "process.exit(0)"] },
    });
    assert.equal(result.preMergeSha, env.baseSha);
    assert.notEqual(result.mergeSha, env.baseSha);
    assert.equal(result.verification.ran, true);
    assert.equal((await readFile(join(env.repo, "feature.txt"), "utf8")).replaceAll("\r\n", "\n"), "feature\n");
    assert.equal(await git(env.repo, "rev-parse", result.rollbackRef), env.baseSha);

    const rollback = await rollbackIntegration(env.repo, "main", result.rollbackSha);
    assert.equal(rollback.restoredSha, env.baseSha);
    assert.equal(await git(env.repo, "rev-parse", "main"), env.baseSha);
    assert.equal(await git(env.repo, "status", "--porcelain"), "");
  } finally {
    await git(env.repo, "worktree", "remove", "--force", worktree).catch(() => undefined);
    await rm(env.base, { recursive: true, force: true });
  }
});

test("detectConflicts is non-destructive and leaves target branch unchanged", async () => {
  const env = await createRepo();
  try {
    await git(env.repo, "switch", "-c", "feature");
    await writeFile(join(env.repo, "shared.txt"), "feature version\n", "utf8");
    await git(env.repo, "add", "shared.txt");
    await git(env.repo, "commit", "-m", "feature edit");
    await git(env.repo, "switch", "main");
    await writeFile(join(env.repo, "shared.txt"), "main version\n", "utf8");
    await git(env.repo, "add", "shared.txt");
    await git(env.repo, "commit", "-m", "main edit");
    const before = await git(env.repo, "rev-parse", "main");
    const conflicts = await detectConflicts(env.repo, "feature", "main");
    assert.equal(conflicts.hasConflicts, true);
    assert.ok(conflicts.conflictingFiles.includes("shared.txt"));
    assert.equal(await git(env.repo, "rev-parse", "main"), before);
    assert.equal(await git(env.repo, "status", "--porcelain"), "");
  } finally { await rm(env.base, { recursive: true, force: true }); }
});

test("integration refuses missing approval before creating refs or changing target", async () => {
  const env = await createRepo();
  try {
    await createFeature(env.repo);
    await assert.rejects(integrateApprovedBranch({ repoRoot: env.repo, sourceBranch: "feature", targetBranch: "main", approvalId: " " }), /approvalId/);
    assert.equal(await git(env.repo, "rev-parse", "main"), env.baseSha);
    assert.equal(await git(env.repo, "for-each-ref", "--format=%(refname)", "refs/magi/rollback"), "");
  } finally { await rm(env.base, { recursive: true, force: true }); }
});

test("failed post-merge verification retains the pre-merge target and exposes rollback SHA", async () => {
  const env = await createRepo();
  try {
    await createFeature(env.repo);
    await assert.rejects(
      integrateApprovedBranch({
        repoRoot: env.repo, sourceBranch: "feature", targetBranch: "main", approvalId: "approval-fail",
        testCommand: { executable: process.execPath, args: ["-e", "process.exit(23)"] },
      }),
      (error: unknown) => {
        assert.ok(error instanceof IntegrationVerificationError);
        assert.equal(error.rollbackSha, env.baseSha);
        assert.equal(error.exitCode, 23);
        return true;
      },
    );
    assert.equal(await git(env.repo, "rev-parse", "main"), env.baseSha);
    assert.equal(await git(env.repo, "status", "--porcelain"), "");
    await assert.rejects(readFile(join(env.repo, "feature.txt")), { code: "ENOENT" });
  } finally { await rm(env.base, { recursive: true, force: true }); }
});
