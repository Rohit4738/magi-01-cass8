import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

async function git(cwd: string, ...args: string[]): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    execFile("git", args, { cwd, windowsHide: true, encoding: "utf8" }, (error, stdout, stderr) => {
      if (error) reject(new Error(`git ${args.join(" ")} failed: ${stderr.trim()}`));
      else resolve(String(stdout));
    });
  });
}

test("disposable git worktree: .git pointer and status isolation", async () => {
  const root = await mkdtemp(join(tmpdir(), "magi-it-git-"));
  const repo = join(root, "repo");
  const worktree = join(root, "worktrees", "melchior", "TASK-TEST");
  try {
    await mkdir(repo, { recursive: true });
    await git(repo, "init", "-q");
    await git(repo, "config", "user.email", "casper@example.invalid");
    await git(repo, "config", "user.name", "CASPER");
    await writeFile(join(repo, "README.md"), "# fixture\n");
    await git(repo, "add", "README.md");
    await git(repo, "commit", "-q", "-m", "init");

    await mkdir(join(root, "worktrees", "melchior"), { recursive: true });
    await git(repo, "worktree", "add", "-b", "melchior/TASK-TEST", worktree, "HEAD");

    const dotGit = await readFile(join(worktree, ".git"), "utf8");
    assert.match(dotGit, /^gitdir:/);
    assert.equal((await git(worktree, "status", "--short")).trim(), "");

    await writeFile(join(repo, "dirty-main.txt"), "uncommitted\n");
    assert.match(await git(repo, "status", "--short"), /dirty-main\.txt/);
    assert.equal((await git(worktree, "status", "--short")).trim(), "");

    await writeFile(join(worktree, "dirty-worktree.txt"), "uncommitted\n");
    assert.match(await git(worktree, "status", "--short"), /dirty-worktree\.txt/);
    assert.doesNotMatch(await git(repo, "status", "--short"), /dirty-worktree\.txt/);
  } finally {
    await git(repo, "worktree", "remove", "--force", worktree).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
