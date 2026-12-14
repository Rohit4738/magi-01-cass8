# MAGI Task Index

> Single-writer file owned by **BALTHASAR / MAGI Core**. Do not edit directly.

| ID | Title | Assigned | Mode | Status | Dependencies | Files / Output |
|---|---|---|---|---|---|---|
| `TASK-001` | Initialize `D:\rohit1\MAGI\hub\` coordination hub & baseline docs | BALTHASAR | lead | `Completed` | — | `hub/` |
| `TASK-002` | Specify Win32 Job Object + Telemetry helper & OpenCode quota-signal contract | CASPER | `plan` | `Completed` | `TASK-001` | `04_REPORTS/casper/TASK-002-spec.md` |
| `TASK-003` | Specify Codex `app-server` / `exec` adapter contract & worktree smoke-test plan | MELCHIOR | read-only | `Completed` | `TASK-001` | `04_REPORTS/melchior/TASK-003-spec.md` |
| `TASK-004` | Scaffold MAGI desktop app (`app\`) + SQLite + Hub reader + Binary detector + UI | BALTHASAR | lead | `Completed` | `TASK-002`, `TASK-003` | `app/**` |
| `TASK-005` | Implement & compile Rust Win32 Helper (`native-helper\`) via GNU target | CASPER | `build` | `Completed` | `TASK-002` | `native-helper/**` |
| `TASK-006` | Implement TypeScript `CodexAdapter` & unit tests (`packages\codex-adapter\`) | MELCHIOR | `build` | `Completed` | `TASK-003` | `packages/codex-adapter/**` |
| `TASK-007` | Implement `magi-hub` local HTTP MCP server & tests (`packages\magi-hub-mcp\`) | MELCHIOR | `build` | `Completed` | `TASK-004`, `TASK-006` | `packages/magi-hub-mcp/**` |
| `TASK-008` | QA & security review of `codex-adapter` and `magi-hub-mcp` | CASPER | `plan` | `Completed` | `TASK-006`, `TASK-007` | `04_REPORTS/casper/TASK-008-qa-review.md` |
| `TASK-009` | Implement Phase 3 Prompt & Task-Plan package (`packages\planner\`) | MELCHIOR | `build` | `Completed` | `TASK-004`, `TASK-007` | `packages/planner/**` |
| `TASK-010` | Fix CASPER's 5 QA findings in `codex-adapter` & `magi-hub-mcp` + regression tests | MELCHIOR | `build` | `Completed` | `TASK-008` | `packages/codex-adapter/**`, `packages/magi-hub-mcp/**` |
| `TASK-011` | QA review of `packages\planner\` and `app\electron\` Phase 2/3 modules | CASPER | `plan` | `Skipped / Superseded` | `TASK-009` | — |
| `TASK-012` | Implement MAGI Decision & Consensus Engine (`packages\decision-engine\`) | CASPER | `build` | `Completed` | `TASK-004` | `packages/decision-engine/**` |
| `TASK-013` | Implement MAGI Orchestrator & Collaboration Loop (`packages\orchestrator\`) | MELCHIOR | `build` | `Completed` | `TASK-009`, `TASK-010`, `TASK-012` | `packages/orchestrator/**` |
| `TASK-014` | Build End-to-End Integration & Disposable Worktree Test Suite (`packages\integration-tests\`) | CASPER | `build` | `Completed` | `TASK-005`, `TASK-010`, `TASK-012` | `packages/integration-tests/**` |
| `TASK-015` | Implement Phase 5 Git Integration, Conflict Detection & Rollback (`packages\git-integrator\`) | MELCHIOR | `build` | `Completed` | `TASK-013` | `packages/git-integrator/**` |
| `TASK-016` | Implement `@magi/opencode-adapter` with SSE + REST reconciliation (`packages\opencode-adapter\`) | CASPER | `build` | `Completed` | `TASK-002`, `TASK-014` | `packages/opencode-adapter/**` |
| `TASK-017` | Real-time hub `fs.watch` IPC push | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/electron/main.ts` |
| `TASK-018` | Live `magi-hub-mcp` host service toggle | BALTHASAR | `lead` | `Completed` | `TASK-007` | `app/electron/mcpHost.ts` |
| `TASK-019` | Secret redaction filter for app logs & SQLite | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/electron/redact.ts` |
| `TASK-020` | Worktree diff & Project Activity inspector | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/electron/gitManager.ts` |
| `TASK-021` | BALTHASAR active/planning blink state | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/electron/main.ts` |
| `TASK-022` | Tactical alert banner & dynamic Consensus Core | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/src/App.tsx` |
| `TASK-023` | Selective context slicer within token budget | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/electron/contextSlicer.ts` |
| `TASK-024` | System diagnostics & SQLite `PRAGMA quick_check` | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/electron/database.ts` |
| `TASK-025` | Keyboard shortcuts (`Ctrl+Enter` and `Esc`) | BALTHASAR | `lead` | `Completed` | `TASK-004` | `app/src/App.tsx` |
| `TASK-026` | Expanded unit tests for new core modules (7/7 pass) | BALTHASAR | `lead` | `Completed` | `TASK-017..025` | `app/electron/tests/core.test.ts` |
| `TASK-027` | Implement Live Agent Session Bridge (`packages\session-bridge\`) | MELCHIOR | `build` | `Completed` | `TASK-013`, `TASK-015`, `TASK-016` | `packages/session-bridge/**` |
| `TASK-028` | Extend E2E tests for `git-integrator` & real `opencode serve` (`packages\integration-tests\`) | CASPER | `build` | `Superseded by TASK-029` | `TASK-014`, `TASK-015`, `TASK-016` | `packages/integration-tests/**` |
| `TASK-029` | Final E2E integration check & Release QA Sign-Off | CASPER | `build` | `Completed` | `TASK-027` | `packages/integration-tests/**`, `04_REPORTS/casper/FINAL-QA-SIGNOFF.md` |
| `TASK-030` | Installation/Recovery docs & Final Implementation Sign-Off | MELCHIOR | `build` | `Completed` | `TASK-027` | `docs/INSTALLATION-AND-RECOVERY.md`, `04_REPORTS/melchior/FINAL-IMPL-SIGNOFF.md` |
| `TASK-031` | Borderless NERV boot animation, SQLite Settings & How to Use Guide | BALTHASAR | `lead` | `Completed` | `TASK-026` | `app/**` |
