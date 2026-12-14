# TASK-027 — MELCHIOR Implementation Report: Live Agent Session Bridge

**Agent:** MELCHIOR (Rank 3) · **Mode:** build
**Date:** 2026-12-14T13:45:00Z · **Status:** complete (typecheck PASS, 5/5 tests PASS)
**Scope:** `D:\rohit1\MAGI\packages\session-bridge\` only. No files were written in `app\`, `native-helper\`, `packages\git-integrator\`, `packages\opencode-adapter\`, `feed.jsonl`, or `INDEX.md`. No installers were run; no external runtime dependencies were added.

## Files created

- `packages/session-bridge/package.json` — `@magi/session-bridge`, private ESM, `typecheck`/`test` scripts using `app/node_modules/typescript/bin/tsc` and `node --test`.
- `packages/session-bridge/tsconfig.json` — strict NodeNext, `erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, types from `app/node_modules/@types`.
- `packages/session-bridge/src/types.ts` — ports, events, approval, execution-state, and integration types.
- `packages/session-bridge/src/session-bridge.ts` — `LiveSessionBridge` + `createSessionBridge`.
- `packages/session-bridge/src/index.ts` — public exports.
- `packages/session-bridge/tests/bridge.test.ts` — 5 mock-based tests.

## What it does

### Real execution state

- `getExecutionStates()` returns `{ MELCHIOR, CASPER, BALTHASAR }` booleans.
- `onExecutionStateChange` fires only on a real 0↔1 transition: incremented before an adapter turn starts, decremented in `run()`'s `finally`, on completion event, on error, or on cancellation. Concurrent runs for one agent keep the flag `true` until the last one ends.
- `setExecution(agent, isExecuting)` lets MAGI mark BALTHASAR activity explicitly; the bridge itself dispatches only MELCHIOR/CASPER.
- Tests assert `false → true → false` on turn completion, execution failure, explicit cancel, and `stopAll()`.

### Dispatch routing

- MELCHIOR: worktree path is `worktreeRoot/<TASK-ID>` (default provisioned with `git worktree add -b melchior/<TASK-ID>`), then `codex.startTask({taskId, worktreePath})` and `codex.sendTurn(taskId, prompt)`.
- CASPER: `client.openSession({ mode, title })` → `adapter.connect(sessionId)` → `adapter.sendPrompt(...)`. `mode` comes from the orchestrator: `plan` for reviews, `build` for coding. Review findings are included in the prompt.
- Adapters are structural ports (`codex`, `opencode: { client, adapter }`), so the package imports only types from the other packages — no runtime coupling or new dependencies.

### Approval Gate (no auto-approve)

- `approval.required` (Codex) and `permission.asked` (opencode) become a `BridgeApprovalRequest` with an opaque `approvalId`, raw adapter ID, task, kind, summary, and detail. `onApprovalRequired` receives it; no reply is sent.
- Only `resolveApproval(approvalId, decision)` calls `codex.approveAction` or `adapter.resolvePermission`. Decisions are validated per source (`accept|decline|cancel` vs `once|always|reject`); unknown/stale IDs throw.
- `stopAll()` answers outstanding approvals with `cancel`/`reject` (fail-closed, never approve).

### Gated integration

- `approveIntegration(taskId, approvalId)` records an explicit user approval.
- `integrateApproved({ taskId, approvalId, sourceBranch?, targetBranch?, testCommand? })` refuses unless that ID was explicitly approved, then delegates to `@magi/git-integrator` with `sourceBranch = melchior/<TASK-ID>` and `targetBranch = main` by default. Result is surfaced as an `integration` event.

### Cancellation / lifecycle

- `cancelTask(taskId)` and `stopAll()` complete runs as cancelled, abort their signals, interrupt Codex/opencode, and clear pending approvals. `close()` unsubscribes listeners, closes the opencode stream, and stops all work.

## Verification

- `node .../typescript/bin/tsc --noEmit -p tsconfig.json` — PASS.
- `node --test tests/bridge.test.ts` — 5 pass / 0 fail (~0.22s):
  1. `isExecuting` true only while a Codex turn is in flight.
  2. Failed execution and explicit cancellation both clear `isExecuting`.
  3. MELCHIOR worktree routing vs CASPER plan/build sessions.
  4. Approval forwarding; no reply before explicit decision; gated integration.
  5. `stopAll()` cancels runs, interrupts adapters, rejects pending approvals.

## Limitations / risks

- Tests use mock adapters and integrator; no live `codex app-server` or `opencode serve` smoke test was run. Event-shape assumptions come from the existing adapter packages.
- Default `toResponse` returns a transcript summary plus a `file_diff` pointer for MELCHIOR but no CASPER `approved`/evidence. To drive the orchestrator's DecisionEngine end-to-end, supply a `toResponse` mapper that parses review output and attaches real verification evidence. This is deliberate: the bridge never fabricates test passes.
- Default worktree provisioning assumes a fresh branch; retrying a previously failed task with an existing `melchior/<TASK-ID>` branch will surface a git error. Supply `prepareWorktree` to customize.
- BALTHASAR state has no adapter dispatch path; it is tracked only via `setExecution`.
- `close()` starts `stopAll()` without awaiting it; callers should `await stopAll()` before closing if they need deterministic shutdown.

## Follow-up implementation and verification — 2026-12-14

The bridge was extended and re-verified after the initial report above:

- Execution-state transitions now begin at actual Codex/OpenCode turn dispatch or adapter start events, not during worktree/session setup. Completion, adapter errors, cancellation, and `stopAll()` restore the state. MAGI Core can mirror a live BALTHASAR handoff through the BALTHASAR-only `setExecution` method.
- CASPER sessions receive the task's isolated worktree directory. Build prompts now say implement/fix, while plan prompts request structured review JSON; malformed or unstructured reviews fail closed. Adapter action approvals no longer count as approval for integration. Main integration approvals are explicit and single-use.
- Cancellation clears that task's pending approvals with Codex `cancel` or OpenCode `reject`.
- Final verification: strict `tsc --noEmit` passed and `node --test packages\\session-bridge\\tests\\*.test.ts` passed 10/10, including the original five tests and five additional regressions for execution timing, worktree routing, structured review parsing, approval separation, and cancellation.
