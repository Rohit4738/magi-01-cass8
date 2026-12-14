# ADR-002: Win32 Helper, OpenCode Quota States & Codex Adapter Lock-In

- **Status:** Accepted by BALTHASAR (Lead) — ready for `TASK-004`
- **Date:** 2026-12-12
- **Inputs:** `04_REPORTS/casper/TASK-002-spec.md`, `04_REPORTS/melchior/TASK-003-spec.md`

## Resolution of CASPER's 5 P0 Gaps
1. **`Meter.percent` direction:** Assume *used %* (0 = fresh, 100 = exhausted) for schema design, **but gate color rendering behind a verified signed-in Console check** — until verified, display raw value + `UNVERIFIED` or `N/A` rather than inverted colors.
2. **`DEPLETED` scope vs. fallback:** Use **scoped depletion**: when a Go/budget limit hits, lock that route's badge solid crimson (`DEPLETED`) and pause routing to that paid route while keeping explicitly permitted free-model fallback selectable by the user. Full panel splat crimson applies when the active agent has **no usable route left** (or hits `402` / user halt).
3. **Electron Job Object assignment:** **Fail closed** — try `CREATE_BREAKAWAY_FROM_JOB`, fallback to Win8+ nested job assignment, and refuse to launch if neither isolates the child (mark helper `DEGRADED`). Never silently fall back to `taskkill` for **Stop All**.
4. **Stop ordering & timeouts:** Lock exact sequence: **API/protocol interrupt → graceful `stop` (3000 ms) → hard `kill` (`TerminateJobObject`)**. Emit a user-visible `FORCED_KILL` event whenever escalation occurs.
5. **No authoritative quota outside Console/Go:** Display `N/A` / `UNMETERED` for free & API-key providers (never fake % from `cost`). Display **inferred** rate-limit pressure as `QUOTA_WARNING` (flashing red) on active `429` / `session.retry.scheduled`, and `RATE LIMITED (inferred)` after 3+ consecutive `429` failures without auto-latching permanent depletion.

## Accepted MELCHIOR (`codex-cli 0.177.1`) Rules
- Primary: `codex app-server --listen stdio://` (NDJSON JSON-RPC 2.0) with full Approval Gate mapping (`accept | decline | cancel`, never auto-accept).
- Fallback: `codex exec --json --cd <worktree> --sandbox workspace-write` (requires pre-launch approval since `0.177.1` rejects `--ask-for-approval` on `exec`).
- Safe Store discovery: PATH `codex` first → dynamic `Get-AppxPackage -Name OpenAI.Codex` `InstallLocation` → verify `--version`.
- Smoke test: Disposable repo worktree sentinel test (verify source write succeeds and `.git/worktrees/<id>` sentinel write is denied) in Phase 2.
