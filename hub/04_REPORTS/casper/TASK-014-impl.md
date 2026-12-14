# TASK-014 — CASPER Implementation Report: Live E2E & Disposable Worktree Suite

**Agent:** CASPER (Rank 2, build mode) · **Date:** 2026-12-14T13:06:02Z
**Status:** Complete — typecheck PASS, 4/4 live tests PASS

## 1. Scope & boundaries

All new files are strictly inside `D:\rohit1\MAGI\packages\integration-tests\`.
No edits to `app\`, `native-helper\`, `packages\codex-adapter\`,
`packages\magi-hub-mcp\`, `packages\planner\`, `packages\decision-engine\`,
`packages\orchestrator\`, `feed.jsonl`, or `INDEX.md`. Nothing installed to
`C:\`; no external runtime dependencies added. Sibling packages were only
imported/read.

Every temp hub, SQLite DB, Git repo, and worktree is created with
`fs.mkdtemp(path.join(os.tmpdir(), ...))` and removed in a `finally` block.

## 2. Files

| File | Purpose |
|---|---|
| `package.json` | `@magi/integration-tests`, ESM, `typecheck`/`test` scripts using `app/node_modules/typescript/bin/tsc` and `node --test` |
| `tsconfig.json` | strict NodeNext, `erasableSyntaxOnly`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`, `typeRoots` → `../../app/node_modules/@types` |
| `tests/hub-server.test.ts` | Live `magi-hub-mcp` HTTP server over loopback |
| `tests/win32-helper.test.ts` | Live `magi-win32-helper.exe` NDJSON client |
| `tests/git-worktree.test.ts` | Disposable Git worktree isolation |
| `tests/planner-decision.test.ts` | Live planner + decision-engine pipeline |

## 3. Coverage

**A. `magi-hub-mcp` (live server, port 0).** Bearer auth: anonymous and wrong
token → 401; valid token → `initialize` and `tools/list` with all five tools.
Cross-agent impersonation: `sender`, `agent`, and `as` overrides each rejected
with `isError:true` and `Cross-agent identity override`. Secret redaction:
JWT, AWS `AKIA`-prefixed key, and PEM block are masked in the `postMessage`
response, outbox export, `feed.jsonl`, inbox read, and submitted report.
Round-trip: MELCHIOR `postMessage` → outbox export → (MAGI Core routing
emulated by copying the exported file into BALTHASAR's inbox) → BALTHASAR
`hub_read_inbox` → BALTHASAR `hub_submit_report`; report path and redacted
contents verified on disk.

**B. `magi-win32-helper.exe` (real release binary).** `ready` carries
protocol 1, `x86_64-pc-windows-gnu`, job objects and PDH/DXGI telemetry.
`telemetry.start` produced a real sample: 16 logical CPUs, ~16.5 GB total RAM,
and three GPU adapters (AMD Radeon iGPU, RTX 3050 Laptop dGPU, Microsoft Basic
Render Driver) with per-adapter VRAM and `pdh+dxgi` source. A long-lived child
was spawned via `process.execPath`, seen in `status`, killed with `kill
{all:true}` (reply `killed:[...]`, `forced:true`, matching `proc.exited`), and
a second child was stopped by `shutdown {graceMs:500}`; helper exited with
code 0. Stdin writes are guarded against EPIPE and pending replies are failed
on child exit.

**C. Disposable Git worktree.** Temp repo initialized and committed inside
`os.tmpdir()`; `git worktree add -b melchior/TASK-TEST` created a nested
worktree whose `.git` is a `gitdir:` pointer. `git status --short` is clean in
the worktree while the main repo has its own untracked file, and a worktree
file never appears in main-repo status. `finally` runs `worktree remove
--force` then deletes the temp root.

**D. planner + decision-engine.** `parseAndValidatePlan` accepted a three-task
plan with disjoint `requiredFiles` and a clean dependency chain (0 issues).
A `DecisionCase` received one approve claim per agent, each backed by a
`test_pass`, a zero-exit `command_exit`, and a *closed peer* `review_finding`
(produced by a different agent). `decide()` returned `CONSENSUS_APPROVED`,
`approved:true`, no blockers; `markCompleted()` returned `Completed`.

## 4. Verification

Run from `D:\rohit1\MAGI\packages\integration-tests`:

```
node ../../app/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json   # PASS
node --test tests/hub-server.test.ts tests/win32-helper.test.ts \
            tests/git-worktree.test.ts tests/planner-decision.test.ts       # 4 pass, 0 fail (~2.4s)
```

## 5. Notes & limits

- The hub server never writes recipient inboxes (MAGI Core does), so the test
  emulates routing by copying the exported outbox message; this keeps the
  round-trip real without touching the production `feed.jsonl`.
- Tokens and secret-shaped strings in tests are inert fixtures; no real
  credentials appear in the suite, this report, or the outbox message.
- Tests require `git` on PATH and the already-built helper at
  `native-helper/target/x86_64-pc-windows-gnu/release/magi-win32-helper.exe`.
- Not covered (outside assignment): `codex-adapter` and `orchestrator` live
  paths, quota state machine, and Windows service/job-object edge cases.
