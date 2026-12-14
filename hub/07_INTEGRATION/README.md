# Integration & Merge Gates (Owner: BALTHASAR / MAGI Core)

No agent edits `main` directly. Once Phase 1 scaffolding and `git init` are approved:
1. Implementation tasks run inside isolated Git worktrees (`melchior/<task-id>`, `casper/<task-id>`).
2. MAGI Core collects diffs, checks for overlapping files, and runs automated tests.
3. CASPER (`plan` mode) reviews MELCHIOR's changes when required.
4. BALTHASAR records architectural approval and presents the diff/test summary for user approval before merging into `main`.
