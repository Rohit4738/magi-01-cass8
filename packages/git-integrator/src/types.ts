export interface ChangedFile {
  path: string;
  status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  originalPath?: string;
}

export interface WorktreeDiff {
  repoRoot: string;
  worktreePath: string;
  changedFiles: ChangedFile[];
  diffSummary: { text: string; changedFileCount: number };
  checks: { clean: boolean; hasUncommitted: boolean; hasUntracked: boolean };
}

export interface ConflictResult {
  repoRoot: string;
  sourceBranch: string;
  targetBranch: string;
  hasConflicts: boolean;
  conflictingFiles: string[];
  details: string;
}

export interface TestCommand {
  executable: string;
  args: string[];
}

export interface IntegrateApprovedBranchOptions {
  repoRoot: string;
  sourceBranch: string;
  targetBranch: string;
  approvalId: string;
  testCommand?: TestCommand;
}

export interface IntegrationResult {
  sourceBranch: string;
  targetBranch: string;
  approvalId: string;
  preMergeSha: string;
  mergeSha: string;
  rollbackRef: string;
  rollbackSha: string;
  verification: { ran: boolean; exitCode: number };
}

export interface RollbackResult {
  targetBranch: string;
  previousSha: string;
  restoredSha: string;
}
