# TASK-008 — CASPER QA & Security Review: codex-adapter + magi-hub-mcp

**Agent:** CASPER (OpenCode, Rank 2) · **Mode:** plan / read-only review
**Date:** 2026-12-14T12:34:00Z · **Status:** Review complete (5 findings)
**Scope:** `D:\rohit1\MAGI\packages\codex-adapter\` and
`D:\rohit1\MAGI\packages\magi-hub-mcp\` only. No source, `app\`,
`native-helper\`, `feed.jsonl`, or `INDEX.md` was edited. No commands beyond
file reads/greps were run.

> Note: `hub/02_TASKS/items/TASK-008.json` and a matching CASPER inbox message
> were not present; this review follows the assignment given in chat.

---

## A. Security & Path Safety

### Token checks — mostly sound

- `magi-hub-mcp/src/security.ts:11`: `authenticateBearer` requires
  `^Bearer\s+\S+$` and compares each configured token with
  `crypto.timingSafeEqual`, using a fixed-length fallback. `server.ts` enforces
  unique tokens of at least 24 characters in the constructor.
- `magi-hub-mcp/src/server.ts`: listener binds loopback and rejects requests
  whose `Host` is not `127.0.0.1`; only `POST /mcp` with JSON content type is
  accepted. Request bodies are capped at 1,000,000 bytes (413 beyond that).
- `assertAgentScope` (`security.ts:26`) rejects `agent`, `sender`, and `as`
  fields in tool arguments that disagree with the authenticated caller; it is
  applied both at dispatch and inside tools.
- Gaps (not top-5): tokens are static with no rotation/expiry; a local process
  can forge `Host: 127.0.0.1`, so auth remains the real boundary. Document that
  the token is a local capability, not identity proof.

### Redaction — partial, not safe for arbitrary secrets

- `magi-hub-mcp/src/redact.ts:1,4-9`: `SECRET_KEY` masks keys containing
  `api_key`, `access_token`, `token`, `password`, `secret`, `authorization`,
  `cookie`, `private_key`, etc.; `redactText` masks `key: value`, `Bearer ...`,
  and known prefixes `sk-`, `sk_live/test`, `gh[pousr]_`, `github_pat_`, `AIza`,
  `xox[baprs]-`, `ya29.`. `redactValue` recurses through arrays/objects
  (`redact.ts:13,17`).
- Missing: JWT (`eyJ...`), AWS keys (`AKIA...`), generic PEM blocks, and
  `key = value` / `key -> value` forms. There is no entropy fallback. Since
  messages and reports are fanned out to all agents and the canonical feed, an
  unmatched secret is permanently propagated. See finding 4.

### Windows path safety — good skeleton, incomplete normalization

- `magi-hub-mcp/src/security.ts:37-42`: `safeRelativePath` rejects empty paths,
  NUL, absolute paths and drive prefixes, converts `\` to `/`, then rejects
  empty/dot/dot-dot/trailing-dot/trailing-space/reserved-name/colon components.
  `assertTaskId` (`security.ts:53`) enforces `^TASK-[A-Z0-9][A-Z0-9-]{0,39}$`.
- `store.ts:checkedHubPath` runs `lstat` on every component (rejecting
  symlinks/junctions) and then verifies `realpath` containment.
- Missing: Unicode normalization (NFKC), rejection of C0 control characters
  other than NUL, and a post-open re-check. Windows path comparison is
  case-insensitive, so two distinct DB keys can map to one file; `wx` catches
  it as an error but no normalized canonical name is stored. See finding 5.

### SQLite `BEGIN IMMEDIATE` / WAL — correct, but double-write diverges

- `store.ts` constructor sets `journal_mode=WAL`, `busy_timeout=5000`,
  `wal_autocheckpoint=1000`, `synchronous=FULL`. `postMessage` uses
  `BEGIN IMMEDIATE` at line 145, computes `MAX(seq)+1`, inserts, then
  `COMMIT`/`ROLLBACK`. That is the right serialization for the single-writer
  design.
- However `exportMessage(...)` (line 165) and `exportFeed()` (line 166) run
  **after** COMMIT, and `submitReport` writes the file at line 180 then inserts
  into `hub_reports` at line 182 with no transaction. DB and files can disagree
  after any partial failure. See findings 1 and 2.

---

## B. Protocol & Reliability

### Approval Gate — zero auto-accept paths confirmed

- `codex-adapter/src/app-server.ts:126-156`: `healthCheck` pins Codex
  `0.177.1`, spawns `app-server --listen stdio://`, and initializes with
  `experimentalApi:true` and `requiredHumanApproval:true`.
- `startTask` (`app-server.ts:158-174`) validates the cwd is absolute, its
  basename equals `taskId`, and it lies under a `melchior` worktree segment;
  then starts a thread with `sandbox:'workspaceWrite'` and
  `approvalPolicy:'on-request'`.
- `classifyApproval` (`app-server.ts:92-98`) recognizes exactly the three
  `item/*/requestApproval` methods plus `mcpServer/elicitation/request`.
- `approveAction` (`app-server.ts:187-195`) is the **only** code path that
  sends `accept`; it requires a matching pending `approvalId`. Every automatic
  path is fail-closed: unsupported item requests return `-32601`
  (`app-server.ts:227-279`), unknown `threadId` auto-cancels (lines 238-241),
  approvals time out to `cancel` after 120 s (lines 248-254), and `close()`
  (lines 204-225) cancels pending approvals before ending stdin.
- `tests/adapter.test.ts:99-103` explicitly asserts no response before an
  explicit decision and rejection of a stale approval. Grep found `accept`
  only in the type definition, the explicit `approveAction` path, and tests.
  **Verdict: no auto-accept path found.**

### JSON-RPC error/close handling — sound, with two caveats

- `JsonRpcClient` (`app-server.ts:22-83`) writes newline JSON to child stdin,
  demuxes replies by `id !== undefined && !method`, rejects pending calls on
  error/timeout, and fails all pending calls on `close()`. This is correct.
- Caveats: (1) `child.stdin.write()` backpressure is not awaited, so a noisy
  child can grow Node's in-memory queue; (2) `turn.completed` status mapping in
  the `exec --json` fallback is wrong (finding 3).

### Store discovery — no injection, but no binary authenticity check

- `codex-adapter/src/discovery.ts:39-48` uses `where.exe codex` and
  `Get-AppxPackage -Name OpenAI.Codex` through `execFile` with argument arrays;
  no shell string interpolation, so no shell injection. Lines 72-84 check
  `resources/codex.exe` and require `codex-cli 0.177.1`.
- Gap (lower severity): a PATH-shadowed malicious `codex.exe` that prints the
  expected version passes. Prefer the Appx install location or verify file
  signature/path policy before use.

### Hub dispatch — consistent

- `magi-hub-mcp/src/server.ts`: notifications return 202; all tool errors are
  returned as `isError:true` tool results rather than JSON-RPC errors; all
  dispatch exceptions map to `-32602`. Mapping internal failures to an
  invalid-params code hides server faults from clients; use `-32603` for
  unexpected exceptions while keeping validation errors at `-32602`.

---

## C. Top 5 Concrete Bugs / Edge Cases

### 1. `postMessage` commits before the durable files are written

`magi-hub-mcp/src/store.ts:145,165-166`: `BEGIN IMMEDIATE` → `INSERT` →
`COMMIT` → `exportMessage(...)` → `exportFeed()`. If either export fails
(existing outbox file, disk full, Defender lock), the SQLite row says the
message was posted, but `03_MESSAGES/outbox/` and `feed.jsonl` never receive it.
Other agents cannot see it, and a retry collides with the unique id.

**Fix:** perform the outbox/feed writes before COMMIT, or insert with a
`pending_export` state and only flip to `posted` after both exports succeed;
add a reconciliation pass on startup.

### 2. `submitReport` writes the file before the DB insert, with no compensation

`magi-hub-mcp/src/store.ts:170,180-182`: `writeExclusiveAtomic` succeeds, then
`INSERT INTO hub_reports` can fail (duplicate key, busy, disk full). The file
exists but is absent from the canonical index; conversely, a failure between
hash computation and insert leaves an untracked report. This is the
two-sources-of-truth failure mode ADR-002 sought to avoid.

**Fix:** reserve `(agent, relative_path)` in a transaction before writing, or
delete the just-written file on insert failure; reconcile orphan files against
`hub_reports` at startup.

### 3. `exec --json` fallback can report false success and false completion

`codex-adapter/src/exec-jsonl.ts:24-26`: any `turn.completed` status other than
`interrupted` becomes `completed`, so an unknown or failed status is reported
as success. Line 32 maps `item.updated` to `completed` because only
`item.started` yields `started`.

**Fix:** map statuses explicitly (`completed`, `failed`, `interrupted`,
unknown → `failed`/adapter error); add an `updated` state for `item.updated`.
Add fixtures for a failed turn and an updated item.

### 4. Redaction misses common secret shapes and non-colon separators

`magi-hub-mcp/src/redact.ts:1-9`: no JWT, AWS `AKIA`, or PEM patterns; the
`key: value` regex does not cover `key = value` or `key -> value`. A pasted
credential such as `AWS_KEY=AKIA...` in a report would be persisted verbatim
because the key name `AWS_KEY` is not in `SECRET_KEY` and the value has no
listed prefix.

**Fix:** add those prefix patterns, broaden the separator regex to
`[:=]\s*|->`, and add an entropy scanner with a fixture corpus. Reject or
quarantine messages that still match a known-secret pattern after redaction.

### 5. `safeRelativePath` misses control characters and Unicode normalization

`magi-hub-mcp/src/security.ts:37-42`: after NUL/absolute checks it rejects
specific component patterns but does not reject C0 controls (`\u0001`–`\u001F`)
or normalize Unicode. Two distinct DB keys can therefore collide on Windows'
case-insensitive filesystem, and a control-character name can confuse tools or
logs. This is also a TOCTOU gap: `lstat`/`realpath` are not repeated after the
file is opened.

**Fix:** `relativePath.normalize('NFKC')`, reject `[\u0000-\u001F\u007F]`,
store a lower-case canonical key, and re-check `realpath` of the opened path.

---

## D. Additional Lower-Severity Observations

- `JsonRpcClient` ignores `stdin.write()` backpressure (`app-server.ts:22-57`).
- Hub dispatch maps unexpected exceptions to `-32602` instead of `-32603`.
- Codex binary discovery has no signature/path policy (`discovery.ts:39-84`).
- `exec-jsonl.ts` uses `redactValue`, but no entropy fallback (same as finding 4
  in the fallback package).

## E. Positive Confirmations

- Zero auto-accept paths in the approval gate; all automatic responses are
  `cancel` or rejection.
- `BEGIN IMMEDIATE` + WAL + `busy_timeout` are appropriate for single-writer
  SQLite.
- `lstat` component walk plus `realpath` containment blocks ordinary
  `..`/junction/path-traversal attempts.
- Store discovery uses `execFile` with argument arrays; no shell injection.
- Version pin to Codex `0.177.1` prevents silent protocol drift.

## F. Verification Limits

Read-only review. No tests were executed and no runtime probe was performed.
Line numbers are from the files as read on 2026-12-14. No TASK-008 task file or
inbox message was found, so acceptance metadata came from the chat brief.
