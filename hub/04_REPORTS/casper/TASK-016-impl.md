# TASK-016 — CASPER Implementation Report: `@magi/opencode-adapter`

**Agent:** CASPER (Rank 2, build mode) · **Date:** 2026-12-14T13:30:00Z
**Status:** Complete — typecheck PASS, 5/5 `node --test` PASS
**Location:** `D:\rohit1\MAGI\packages\opencode-adapter\` (new package only)

## Scope compliance
- Created only `packages/opencode-adapter/` plus the two CASPER deliverables below.
- Did not touch `app\`, `native-helper\`, `packages\git-integrator\`, `feed.jsonl`, or `INDEX.md`.
- No installers run, nothing written to `C:\`, no external runtime dependencies.
- Runtime is Node >=22.18 built-ins; the compiler is the existing
  `app/node_modules/typescript/bin/tsc`.

## Files created
- `package.json` — private ESM package `@magi/opencode-adapter`, scripts
  `typecheck` (explicit local tsc path) and `test` (`node --test tests/*.test.ts`).
- `tsconfig.json` — strict NodeNext, `erasableSyntaxOnly`, `exactOptionalPropertyTypes`,
  `noUncheckedIndexedAccess`, type roots pointed at `app/node_modules/@types`.
- `src/types.ts` — `SessionMode = "plan" | "build"`, `PermissionDecision =
  "once" | "always" | "reject"`, `ClientOptions`, `SessionOptions`, and the
  `AdapterEvent` union (text/reasoning deltas, retry, execution, permission,
  reconciled, stream.closed, adapter.error).
- `src/http-client.ts` — `OpenCodeHttpClient` + `OpenCodeApiError`.
- `src/sse.ts` — pure SSE frame parser and event decoder.
- `src/adapter.ts` — `OpenCodeAdapter` event fan-out, permission gate, reconnect.
- `src/index.ts` — public exports.
- `tests/helpers.ts`, `tests/http-client.test.ts`, `tests/stream.test.ts`.

## Requirements coverage

### 1. HTTP / Basic-auth client
- Basic auth uses an empty username: `Basic base64(":password")` (`http-client.ts:19`),
  matching `opencode serve`.
- `openSession` POSTs `/api/session` with `agent: "plan" | "build"` — the real
  API's field for the built-in plan/build agents — plus `title`, `model`, and
  `location: { directory }`. Passing `id` resumes an existing session (the server
  returns it unchanged). `createSession` / `resumeSession` are thin wrappers.
- `sendPrompt` POSTs `/api/session/{id}/prompt` with `{ text, id? }`.
- `interrupt` POSTs `/api/session/{id}/interrupt?resume=false` and returns the
  server's `interrupted` flag.
- `getUsageLimits` polls `GET /api/experimental/usage/limits` with
  `location[directory]`; `getSession` and `listMessages` provide the REST
  reconciliation reads. `openEventStream` opens the authenticated SSE endpoint.
- Non-2xx responses throw `OpenCodeApiError` carrying the HTTP status, with the
  detail truncated to 500 chars. No auth header is ever echoed into errors.

### 2. SSE parser + REST reconciliation
- `parseSse` normalizes CRLF, ignores comments/`retry`, joins multi-line `data`,
  tracks `event`/`id`, and returns unparsed remainder across chunk boundaries.
- `decodeEvent` maps exactly the required types: `session.text.delta`,
  `session.reasoning.delta`, `session.retry.scheduled`,
  `session.execution.started|succeeded|failed|interrupted`, `permission.asked`.
  Unknown types are ignored; malformed JSON becomes `adapter.error`.
- `OpenCodeAdapter.connect` consumes the stream with a `TextDecoder` and an
  `AbortController`, filters to the connected session, and emits
  `stream.closed` on a clean EOF.
- `reconnect` = `reconcile` (GET `/api/session/{id}` + GET
  `/api/session/{id}/message`, emitting collected text parts as a `reconciled`
  event) then a fresh SSE connection.
- Known limit (code comment): reconciliation replays the full message list, so
  text already delivered over SSE can be emitted twice. Ordinal-based dedup is
  deferred until a non-idempotent sink requires it.

### 3. Permission Gate — no auto-approve
- `permission.asked` only records a pending `(sessionId, requestId)` and emits
  an event to MAGI.
- `replyPermission` is reached **only** through `resolvePermission(requestId,
  decision)`, which requires a pending ID (throws `Unknown or resolved
  permission` otherwise) and validates `decision` against
  `once | always | reject` before POSTing
  `/api/session/{id}/permission/{requestId}/reply`.
- The stream test asserts zero reply requests before the explicit decision.

### 4. Tests (all against a local `node:http` server on 127.0.0.1)
- Basic auth on every request; wrong password → `OpenCodeApiError(401)`.
- `plan` vs `build` body field and resume ID.
- Prompt body, `interrupt?resume=false`, usage-limits location query, and
  permission reply decision.
- SSE parser with split frames/comments/multi-line data; streamed event mapping;
  permission gate; and `reconnect` hitting both REST endpoints and reopening
  `/api/event`.

## Verification
```
node .../typescript/bin/tsc --noEmit -p tsconfig.json   PASS (no output)
node --test tests/*.test.ts                             PASS 5/5 (0 fail, ~0.29s)
```
Run from `D:\rohit1\MAGI\packages\opencode-adapter`.

## Skip list / risks
- Did not run against a real `opencode serve` process (mock server only); the
  request/response shapes were taken from the published `openapi.json` on
  2026-12-14, so a server-version drift would surface first in integration.
- No retry/backoff loop around `connect`: the caller invokes `reconnect`
  explicitly after `stream.closed`. Auto-reconnect was not requested.
