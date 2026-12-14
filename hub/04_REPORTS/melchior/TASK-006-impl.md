# TASK-006 — CodexAdapter implementation report

**Status:** Implemented in the assigned package. No app, native-helper, hub feed, task index, or other agent files were changed.

## Delivered

- `src/app-server.ts`: NDJSON JSON-RPC client and Codex app-server adapter for `initialize`/`initialized`, thread and turn start, streamed notifications, turn interrupt, and approval requests/responses. Approval requests are surfaced to MAGI, correlated by original JSON-RPC ID, and never auto-accepted; stale requests fail and timeout/close paths cancel.
- `src/exec-jsonl.ts`: bounded `codex exec --json` JSONL event parser, including compact lifecycle events and malformed-line handling.
- `src/discovery.ts`: Windows PATH lookup followed by dynamically queried `Get-AppxPackage -Name OpenAI.Codex` `InstallLocation`; validates `resources\codex.exe` and its `--version`. Does not hardcode versioned WindowsApps paths.
- `src/redact.ts`: recursive secret-key redaction and credential-pattern masking for strings.
- `src/types.ts`, `src/index.ts`, strict `tsconfig.json`, package scripts/dev type dependencies, and mocked Node test-runner coverage.

The app-server adapter enforces CLI 0.177.1 by default, requires an absolute `melchior/<task-id>` worktree path, sets `workspaceWrite` and `on-request` on thread creation, and exposes a process-tree termination hook for MAGI’s Job Object. The exec fallback only parses events; task process ownership/cancellation remains with the MAGI runner, and `exec` has no live approval callback in this CLI version.

## Verification

- Strict TypeScript check passed: `node app\node_modules\typescript\bin\tsc --noEmit -p packages\codex-adapter\tsconfig.json`.
- Node built-in tests passed: `node --test packages\codex-adapter\tests\*.test.ts` — 8 passed, 0 failed.
- Tests use mocked JSON-RPC/JSONL streams and injectable executable discovery; no live Codex inference or real Windows sandbox/worktree sentinel test was run.

