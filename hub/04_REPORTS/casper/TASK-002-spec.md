# TASK-002 — Win32 Helper IPC + OpenCode 2.5.1 Quota-Signal Spec

**Agent:** CASPER (OpenCode 2.5.1) · **Mode:** plan → build only for hub writes
**Date:** 2026-12-12T16:18:05Z · **Task:** TASK-002 · **Status:** Delivered for review
**Scope:** Spec only. No app source, dependencies, or settings were changed.

**Verdict:** One long-lived native helper should own every child process and the
telemetry timer. Talk to it in newline-delimited JSON over stdin/stdout, one Job
Object per child, and keep "graceful stop" separate from "hard kill". For quota,
OpenCode exposes exactly one authoritative source —
`GET /api/experimental/usage/limits` — and it is nullable and Console/Go-only.
Everything else is spend, retry pressure, or inference; label it accordingly.

---

## A. Minimal helper IPC contract (v1)

### A.1 Transport and envelope

- UTF-8 NDJSON, one JSON object per line, LF only, no BOM. `stdout` carries
  protocol only; diagnostics go to `stderr`.
- Request: `{"v":1,"id":"<ulid>","cmd":"spawn", ...}`
- Reply: `{"v":1,"id":"<ulid>","ok":true, ...}` or
  `{"v":1,"id":"<ulid>","ok":false,"error":{"code":"...","message":"...","win32":123}}`
- Event: `{"v":1,"evt":"proc.exited","seq":42,"ts":1765555200123, ...}`
- `seq` is monotonic per helper; `ts` is Unix epoch ms. Replies and events share
  the same output writer, so lines never interleave.
- Commands execute in order. `spawn` replies only after the child is assigned
  and resumed. `kill` replies only after the job is terminated and reaped.
- Unknown fields are ignored. Unknown `cmd` or `v != 1` returns
  `PROTOCOL_VERSION` / `UNKNOWN_COMMAND`. Never reuse a request `id`.
- Max line 1 MiB. Child output is chunked to 64 KiB before base64 encoding.

**Commands (8):** `spawn`, `write`, `stop`, `kill`, `status`,
`telemetry.start`, `telemetry.stop`, `shutdown`.

**Events (6):** `ready`, `proc.stdout`, `proc.stderr`, `proc.exited`,
`telemetry`, `helper.warning`.

`ready` is emitted once at startup:

```json
{"v":1,"evt":"ready","seq":1,"ts":1765555200000,
 "helperVersion":"1.0.0","protocol":1,"arch":"x86_64-pc-windows-msvc",
 "capabilities":{"jobObjects":true,"breakawayFromJob":false,
                 "telemetry":{"pdh":true,"dxgi":true,"nvml":false}}}
```

### A.2 `spawn`

```json
{"v":1,"id":"01J...","cmd":"spawn","procId":"melchior-1",
 "exe":"C:\\...\\codex.exe","args":["app-server"],
 "cwd":"D:\\rohit1\\MAGI\\.worktrees\\melchior\\TASK-004",
 "env":{"OPENCODE_DISABLE_AUTOUPDATE":"1"},"envMode":"inherit",
 "stdin":true,"stdout":true,"stderr":true,
 "noWindow":true,
 "graceful":{"method":"auto","timeoutMs":3000},
 "killTreeOnRootExit":true}
```

| Field | Required | Notes |
|---|---|---|
| `procId` | yes | MAGI-owned stable id; unique until exited |
| `exe` | yes | absolute path, no shell, no PATH lookup |
| `args` | no | string array; no command-line string parsing |
| `cwd` | yes | absolute, existing directory |
| `env` | no | string map; values never logged |
| `envMode` | no | `inherit` (default) or `replace` |
| `stdin`/`stdout`/`stderr` | no | default `true`; pipes created only when true |
| `noWindow` | no | default `true`; `CREATE_NO_WINDOW` for console children |
| `graceful.method` | no | `auto` (default), `stdin_eof`, `wm_close`, `none` |
| `graceful.timeoutMs` | no | 3000 default, 0–30000 |
| `killTreeOnRootExit` | no | default `true`; see A.3 |

Reply includes the identity needed to reconcile PID reuse:

```json
{"v":1,"id":"01J...","ok":true,"procId":"melchior-1","pid":12345,
 "createdAt":"2026-12-12T16:14:00.123Z","createdAtFiletime":"133...","isolated":true}
```

Failure codes: `EXE_NOT_FOUND`, `CWD_NOT_FOUND`, `ENV_INVALID`,
`PIPE_FAILED`, `CREATE_FAILED`, `ASSIGN_JOB_FAILED`, `RESUME_FAILED`,
`PROC_EXISTS`, `PROTOCOL_VERSION`, `WIN32_ERROR`.

### A.3 Job Object lifecycle (the load-bearing part)

1. `CreateJobObjectW(NULL, NULL)`.
2. `SetInformationJobObject(JobObjectExtendedLimitInformation,
   LimitFlags |= JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)`.
3. `CreateProcessW` with `CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
   CREATE_NEW_PROCESS_GROUP`, plus `CREATE_NO_WINDOW` when requested.
   Use `STARTUPINFOEXW` and `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` so only the
   three stdio handles are inherited. Parent-side pipe ends are non-inheritable.
4. `AssignProcessToJobObject(job, pi.hProcess)` **before** `ResumeThread`.
5. On assign failure: `TerminateProcess(pi.hProcess, 1)`, wait, close, reply
   `ASSIGN_JOB_FAILED`. **Never resume an unassigned child.**
6. `ResumeThread`; on failure terminate and reply `RESUME_FAILED`.

Parent-job caveat: Electron/Chromium may run inside a job. Try
`CREATE_BREAKAWAY_FROM_JOB` first when `IsProcessInJob(GetCurrentProcess(), ...)`
is true; if creation fails with `ERROR_ACCESS_DENIED`, retry without breakaway
(Windows 8+ nested jobs). If assignment still fails, fail closed — do not start
the process and show the helper as degraded. A degraded "kill via `taskkill`"
mode is not acceptable for **Stop All**.

Root exit: if `killTreeOnRootExit` is true, call `TerminateJobObject(job, 1)`
after the root exits and before emitting `proc.exited`. If false, poll
`QueryInformationJobObject(JobObjectBasicAccountingInformation)` until
`ActiveProcesses == 0` (100 ms interval, 10 s cap, then terminate and warn).
Default true prevents daemonized/orphaned agent children.

PID reuse: the job handle is authoritative. `proc.exited` carries `pid`,
`createdAtFiletime`, and `exitCode`; MAGI must match all three before acting on
a PID from an external source. No `taskkill /T /F` in the normal path.

### A.4 `stop` vs `kill`

`stop` is graceful only. It never escalates:

```json
{"v":1,"id":"...","cmd":"stop","procId":"melchior-1","graceMs":3000}
```

`auto` resolution: if a stdin pipe is open, close it (`stdin_eof`); else if the
child has a top-level window, `PostMessageW(hwnd, WM_CLOSE, 0, 0)` (`wm_close`);
else `none`. `GenerateConsoleCtrlEvent` is intentionally not used: the helper
is a GUI-subsystem process without a shared console, so Ctrl+Break is
unreliable. For OpenCode, MAGI calls
`POST /api/session/{id}/interrupt` first; for ACP/JSON-RPC children, MAGI sends
the protocol's interrupt/cancel message over `write` first. The helper's `stop`
is the fallback that closes stdin.

Reply: `{"ok":true,"procId":"...","exited":false,"method":"stdin_eof"}` when
still alive after `graceMs`. A timeout is **not** a protocol error; MAGI then
calls `kill`.

`kill` is the hard path:

```json
{"v":1,"id":"...","cmd":"kill","procId":"melchior-1","all":false}
```

Calls `TerminateJobObject(job, 1)`, waits 2 s for the job to empty, then
`TerminateProcess` as a last resort if the handle is still alive. Reply:
`{"ok":true,"procId":"...","exited":true,"exitCode":1,"forced":true}`.
`all:true` applies to every live `procId` and is the **Stop All** primitive;
emit one `proc.exited` per affected process before replying.

`shutdown` = stop all (grace), wait up to `graceMs` (default 3000), kill what
remains, flush the reply, then exit. `KILL_ON_JOB_CLOSE` is the final backstop
if the helper itself dies.

MAGI ordered sequence: **API interrupt → `stop` (3 s) → `kill`**. Never skip to
`kill` while a graceful signal is still in flight.

### A.5 Child I/O

`write`:

```json
{"v":1,"id":"...","cmd":"write","procId":"melchior-1",
 "data":"eyJpZCI6MX0=","encoding":"base64"}
```

`encoding` is `utf8` or `base64`; base64 is canonical so JSON-RPC/ACP framing
survives. Child output events:

```json
{"v":1,"evt":"proc.stdout","seq":7,"ts":1765555200123,
 "procId":"melchior-1","data":"...","encoding":"base64","truncated":false}
```

`proc.exited`:

```json
{"v":1,"evt":"proc.exited","seq":9,"ts":1765555201123,
 "procId":"melchior-1","pid":12345,"exitCode":0,
 "reason":"exited","forced":false,"uptimeMs":1123}
```

`reason` is `exited | killed | jobClosed | spawnFailed`. Emit only after all
queued stdout/stderr for that `procId` has been written (or explicitly dropped
and reported), so MAGI never loses the tail before seeing exit.

### A.6 Telemetry

One timer, default **1500 ms** (allowed 1000–2000). Start:

```json
{"v":1,"id":"...","cmd":"telemetry.start","intervalMs":1500,
 "includeGpu":true,"includeProcesses":true}
```

Tick (values below are illustrative, not live claims):

```json
{"v":1,"evt":"telemetry","seq":42,"ts":1765555200123,
 "sample":{
   "cpu":{"percent":23.4,"logicalCpus":16},
   "memory":{"totalBytes":17179869184,"availableBytes":8589934592,
             "usedBytes":8589934592,"percent":50.0},
   "gpus":[
     {"luid":"0x00000000:0x0000fc64","name":"NVIDIA GeForce RTX 3050 Laptop GPU",
      "kind":"dgpu","utilPercent":7.0,
      "vram":{"totalBytes":4294967296,"usedBytes":402653184,
              "sharedUsedBytes":0},
      "source":"pdh+dxgi"},
     {"luid":"0x00000000:0x000109cf","name":"AMD Radeon(TM) Graphics",
      "kind":"igpu","utilPercent":2.0,
      "vram":{"totalBytes":8589934592,"usedBytes":0,
              "sharedUsedBytes":1807097856},
      "source":"pdh+dxgi"}
   ],
   "processes":[
     {"procId":"melchior-1","pid":12345,"cpuPercent":12.5,
      "workingSetBytes":524288000}
   ],
   "errors":[]
 }}
```

- **CPU:** `GetSystemTimes` deltas.
  `busy = (kernel + user - idle) / total * 100`, clamped 0–100. One decimal.
- **RAM:** `GlobalMemoryStatusEx`; `used = total - available`,
  `percent = used / total * 100`.
- **Per-process:** `GetProcessTimes` delta normalized by wall time and logical
  CPU count (0–100 all cores), `K32GetProcessMemoryInfo` /
  `PROCESS_MEMORY_COUNTERS_EX.WorkingSetSize`. Optional; omit entries when the
  process is gone.
- **GPU adapters:** enumerate `IDXGIFactory1` → `IDXGIAdapter1::GetDesc1`.
  Total VRAM from `DedicatedVideoMemory` for `dgpu`; for `igpu` use
  `SharedSystemMemory` and label it shared. `Luid` is the join key to PDH.
  Runtime name is `Description`; append ` [luid]` only on duplicate names.
- **GPU utilization:** PDH `\GPU Engine(*)\Utilization Percentage`; parse
  `luid_0xHIGH_0xLOW` from the instance name, aggregate per LUID, and take the
  **maximum** engine (not the sum; matches Task Manager overall). Skip
  malformed/unknown instances.
- **VRAM used:** PDH `\GPU Adapter Memory(*)\Dedicated Usage` and
  `Shared Usage`; `Total Committed` is diagnostic only. PDH has no
  dedicated-limit counter, so totals **must** come from DXGI.
- Use `PdhAddEnglishCounterW` (locale-independent) and
  `PdhGetFormattedCounterArrayW`. On `PDH_CSTATUS_NO_INSTANCE`,
  `PDH_CSTATUS_NO_COUNTER`, or invalid data, re-enumerate and continue.
  Instance churn and driver resets are normal.
- **Missing data is `null`, never `0`.** Add an `errors` entry with
  `source` (`pdh|dxgi|nvml|process`), `code`
  (`COUNTER_MISSING|ACCESS_DENIED|INSTANCE_CHURN|NO_ADAPTER|SAMPLE_FAILED`),
  and a short message. `N/A` in the UI means the field is null.
- **Hybrid graphics:** show both adapters, label `dgpu`/`igpu`/`unknown`, never
  merge their memory. A powered-down dGPU can legitimately show 0% and low
  memory; that is not an error. The RTX 3050 Laptop has 4096 MiB; do not imply
  local inference is viable.
- `nvidia-smi` is a diagnostic tool, not a 1.5 s sampler. NVML is optional
  later; v1 works with PDH+DXGI alone.

### A.7 Backpressure, limits, failure behavior

- One writer thread fed by a bounded queue (256 events). If full: drop
  `telemetry` first, then oldest `proc.stdout` chunks, and emit
  `helper.warning{code:"OUTPUT_DROPPED",procId,count}`. **Never drop replies,
  `proc.exited`, or `helper.warning`.**
- If MAGI stops reading stdin, the helper blocks on write rather than closing
  the protocol. A closed stdin means shutdown; finish `shutdown`, flush, exit.
- `status` returns live `procId`s, pid/creation time, isolated flag, telemetry
  running/interval, and queue depth. Use it after reconnect instead of trusting
  a possibly-missed event stream.
- `helper.warning` is non-fatal: `{code,message,procId?}`. Fatal helper errors
  close stdout after a final reply; MAGI restarts the helper and reaps children
  via the old job handle closing.
- No secrets in logs. Do not echo `env`, command lines containing tokens, or
  child stderr verbatim into helper diagnostics. Redact at MAGI's boundary too.
- Build target: `x86_64-pc-windows-msvc`, static CRT, LTO, strip, GUI subsystem
  (`#![windows_subsystem = "windows"]`), no console flash, target < 2 MB.
  Code-sign in release; unsigned helpers trigger SmartScreen.

---

## B. OpenCode 2.5.1 quota / usage signals

### B.1 The only authoritative source

```http
GET /api/experimental/usage/limits?location[directory]=<absolute-path>
```

Response: `{"location": {...}, "data": UsageLimits.Info | null}`.
`data:null` means the location is not signed in to an OpenCode Console
workspace (or no Console allowance applies) — show `N/A`, not 0%.

Exact shape (OpenAPI, verified):

```
UsageLimits.Info {
  workspace: { id, name?, usageURL }
  go: {
    rolling: Meter, weekly: Meter, monthly: Meter
  }
  budgets: Budget[]
}
Meter { percent: number /* 0..100 */, limited: boolean, resetsAt: epochMs }
Budget {
  id, limit: USD, spent: USD,
  scope: "each" | "combined",
  per: "set" | "model",
  coverage: "all" | "models",
  models: BudgetModel[], vendors: string[],
  picked: boolean, shared: boolean, resetsAt: epochMs
}
BudgetModel { providerID, modelID, name?, spent? }
```

This endpoint is **experimental**: poll it, tolerate extra fields, and
feature-detect 404 as `N/A`. There is no SSE quota event.

Documented semantics (opencode.ai/docs/console/go and `/console/budgets`):

- Go rolling = 5-hour window, 20% of the monthly allowance; weekly = 50%,
  resets Monday 00:00 UTC; monthly resets each billing month.
- `Meter.limited` mirrors the provider's rate-limited status. Reaching a Go
  limit still permits free models and optionally "Use balance".
- Console budgets cap monthly spend; a reached budget makes new requests fail
  with HTTP 429 `Policy budget exceeded`. Budgets reset on the 1st at 00:00 UTC.
  `$0` blocks. Free models and Go usage within plan do not count toward budgets;
  Go overage paid from credits does. A request must fit **every** applicable
  budget; a larger allowance never overrides a smaller one.
- Budgets are checked at request start; in-flight requests may finish, so
  `spent` can slightly exceed `limit`.

**Direction caveat:** the local OpenAPI schema does not say whether
`Meter.percent` is *used* or *remaining*. The Console dashboard is the source of
truth. This spec assumes **used percent** (0 = fresh, 100 = exhausted) because
that matches `limited` and budget `spent/limit`. BALTHASAR must verify this
against a signed-in Console before wiring colors; if it is inverted, the alert
logic inverts. This is a P0 gap (C.1).

### B.2 What each signal actually is

| Signal | Real meaning | Quota use |
|---|---|---|
| `usage/limits.data.go.*.percent` | Go window consumption | **Authoritative** |
| `usage/limits.data.go.*.limited` | Provider says rate-limited | **Authoritative** |
| `usage/limits.data.budgets[].spent/limit` | Console budget consumption | **Authoritative** |
| `Session.Info.cost` / `tokens` | This session's spend/usage | Display only; **not remaining** |
| `session.usage.updated` `{cost,tokens}` | Live session spend | Display only |
| `session.usage.recorded` `{source,cost,tokens}` | Title/compaction/generate spend | Display only |
| `session.retry.scheduled` `{attempt,at,error}` | Transient retry pressure | **Warning** |
| `session.execution.failed` `{error}` | Turn failed | Warning/depleted via `error.status` |
| `Session.StructuredError.status` / `retryAfterMs` | HTTP-like failure detail | Warning/depleted |
| Assistant message `error` / `retry` | Durable per-message failure | Reconcile warnings |
| `session/context/usage.window` | Context-window pressure | Separate **CONTEXT** alert, not quota |
| `SessionStats.Info.cost` / `opencode stats` | Local historical spend | Display only; not quota |
| `Model.Info.cost` | List price per Mtok | Estimate only; not balance |
| `Provider.Info` | Metadata only | No auth/balance/quota fields |

`ProviderRequestErrorEncoded` (`_tag:"ProviderRequestError"`, `reason:
"authentication"|"rate_limit"|"content_filter"|"invalid_request"|"overloaded"|
"provider"`) is used **only** by `/api/experimental/generate/*` 502 responses.
Do not expect it from session prompts; those use `Session.StructuredError`.

### B.3 State machine (MAGI policy)

Compute per agent and per routed model. Keep the raw evidence, not just a color.

**NORMAL** — all of:
- `data` is non-null and `go`/`budgets` parsed;
- every Go meter has `limited:false` and `percent < 80`;
- every **applicable** budget has `spent < 0.8 * limit`;
- no current `session.retry.scheduled` and no 429/402 on the last turn.

**QUOTA_WARNING** (panel flashes crimson) — any of:
- a Go meter `percent >= 80` and `limited:false` (MAGI policy: 20% remaining);
- an applicable budget ratio `>= 0.8` and `< 1.0`;
- `session.retry.scheduled` exists, or the last success is older than the last
  retry, with `error.status` 429/503 or `retryAfterMs != null`;
- a prompt/turn failed with status 429, or an assistant message carries
  `retry`/`error.status:429`, and no newer success;
- `limited:true` or `spent >= limit` **scoped to a model that has an approved
  fallback** — show "depleted for this route, fallback active" (see C.2).

**DEPLETED** (panel locks solid red; stop routing to that unit/model) — any of:
- any `Meter.limited === true`;
- any applicable `Budget.spent >= Budget.limit` (including `limit == 0`);
- `error.status === 402` (Payment Required);
- **inferred only**, clearly labelled: 3+ consecutive 429/`retryAfterMs >= 60s`
  failures with no success between, and no authoritative data available.
  Recommended: render this as `RATE LIMITED (inferred)`, not solid red, until
  BALTHASAR approves auto-latching. Do not present inference as provider truth.

**N/A / UNMETERED** — `data:null`, 404, not signed in, or a free model.
**STALE** — last fetch failed but has not crossed its freshness budget; keep the
last state, add `observedAt` and a `STALE` badge; do not turn a stale NORMAL
into a warning or vice versa. **AUTH** — 401/403 from OpenCode itself is a
connection/config failure, not quota; use a separate red connection state.

**Precedence:** AUTH > DEPLETED > WARNING > STALE > NORMAL > N/A. An
authoritative `limited:false` never clears a warning caused by a current 429;
clear only after a success or the retry window passes.

**Hysteresis / latch:**
- Warning clears below 75% (5-point hysteresis), or after a successful turn with
  no retry for 2 minutes.
- Depleted latches with `{scope, source, since, resetsAt}` in SQLite. Clear only
  on a fresh authoritative fetch showing `limited:false` **and**
  `spent < limit`, or after `resetsAt + 60 s`, or an explicit user "Resume".
  A single success does **not** clear it — rate limits can be per-minute.
- Clock skew: if `resetsAt` is in the past but the provider still says
  `limited:true`, trust the provider and show "reset pending".

**Budget applicability:** apply a budget only when the current route matches:
`coverage:"all"`, or the current `providerID/modelID` is in `models`, or the
provider is in `vendors`. `scope:"each"` limits a member; `scope:"combined"`
limits the shared set. If several apply, the most restrictive governs. The
meaning of `picked` and `shared` is not documented in the local schema — do not
use them for routing until verified (C.1).

**Free vs Go:** `opencode/*` free models are unmetered; their session `cost` is
0, and `opencode stats` cost is 0. Do not show 0% as "quota". `opencode-go/*`
uses the Go meters. Third-party API-key providers (Anthropic/OpenAI/Google/etc.)
have no remaining-quota endpoint; show `N/A` and rely on retry/429 pressure.

### B.4 Event → UI mapping

| Source | UI |
|---|---|
| `usage/limits` normal | `NORMAL`, amber, percentage used + reset time |
| `usage/limits` >= 80% | `QUOTA_WARNING`, flashing crimson |
| `usage/limits.limited:true` | `DEPLETED`, solid crimson, pause route |
| budget `spent/limit >= 0.8` | `QUOTA_WARNING` |
| budget `spent >= limit` | `DEPLETED` (scoped) |
| `session.retry.scheduled` | `QUOTA_WARNING` + attempt/next retry |
| `execution.failed` 429/402 | warning / depleted per status |
| free model or `data:null` | `N/A` / `UNMETERED`, neutral gray |
| `context/usage` window high | `CONTEXT` badge, **not** quota color |
| `session.usage.*` | spend/tokens readout only |

### B.5 Explicit N/A list

Display `N/A` (with a tooltip naming the reason) for:

1. Remaining tokens or dollars for third-party API-key providers.
2. Account balance/credit, unless it appears as a Console budget.
3. Provider rate-limit headers/remaining requests — OpenCode only surfaces a
   failure's `status`/`retryAfterMs`, not a live remaining count.
4. Go plan name, price, or term.
5. Budget period/audience (local schema exposes only `resetsAt`; no
   daily/weekly/monthly label).
6. Per-agent quota for BALTHASAR or MELCHIOR from OpenCode (that is their
   providers' business, not this API).
7. Historical quota series — only the current snapshot is exposed.
8. Exact time-to-exhaustion — no burn-rate source; any estimate must be labelled
   "estimated".
9. Whether "Use balance" fallback is enabled.
10. Whether a given 429 was Go, Console budget, or upstream provider — all are
    429; only the message body may distinguish them.
11. `Meter.percent` direction until verified (B.1). Do not ship inverted colors.

### B.6 Polling and reconciliation

- One poller in the Electron main process; renderer receives state via IPC. No
  Basic-auth password in the renderer.
- Poll on startup, on model/provider switch, after each execution (debounced
  2 s), every 60 s when NORMAL, every 30 s when WARNING/DEPLETED, and back off
  5 min on 503. Coalesce concurrent requests; keep one in-flight fetch.
- `data:null` → `N/A`; 404 → endpoint absent (`N/A`); 401 → AUTH; 400 → invalid
  location; 503 → STALE + backoff.
- After reconnect, reconcile from `GET /api/session/{id}` plus
  `GET /api/session/{id}/message?order=desc&type=assistant` rather than trusting
  a missed SSE window. SSE is documented as lossy for slow/disconnected
  consumers.
- Never persist `error.response.body` verbatim; it may contain provider text or
  keys. Store status, type, retryAfterMs, and a redacted message.
- `cost` is spend, not remaining. `tokens` is usage, not a quota. Do not derive
  a percentage from either unless a real limit is known.

---

## C. QA edge cases and schema gaps for BALTHASAR

**P0 — resolve before TASK-004 scaffold**

1. **`Meter.percent` direction and budget metadata.** The local schema does not
   define percent direction, budget period, or audience. Verify against a
   signed-in Console workspace; record the result in an ADR. Also define what
   `picked` and `shared` mean before they influence routing.
2. **DEPLETED scope vs fallback.** A Go limit blocks `opencode-go/*`, not free
   models. Decide: solid-red panel + pause all CASPER routing, or solid-red
   scoped badge with free-model fallback still allowed. Do not silently stop a
   unit that can still work.
3. **Job assignment inside Electron.** Chromium may already be in a job.
   Decide fail-closed (refuse to start, show degraded) vs any fallback. Test
   `CREATE_BREAKAWAY_FROM_JOB` + nested assignment on the scaffold before
   trusting **Stop All**.
4. **Stop ordering and timeouts.** Lock the sequence API interrupt → `stop`
   (3 s) → `kill`, per-process and **Stop All**, and define the user-visible
   forced-kill confirmation. A hung graceful stop must never block the UI.
5. **No authoritative quota outside Console/Go.** Decide the N/A vs inferred
   rate-limit UI for API-key providers. Never fake a percentage from `cost`.

**P1 — before agent connections / Phase 2**

6. **Telemetry source-of-truth rules.** Missing PDH/DXGI data must be `null`,
   not 0; adapter naming must be stable by LUID; decide whether a missing dGPU
   instance is `N/A` or 0% (recommended: `N/A` for util, keep adapter listed).
7. **Helper I/O backpressure.** Define the output-drop policy and ensure
   `proc.exited` is emitted only after the tail is flushed or explicitly
   dropped. Large ACP/JSON-RPC frames need the 64 KiB chunk rule.
8. **Quota latch persistence/reset.** Store `{state, scope, source, since,
   resetsAt}` in SQLite; define who clears it (fresh fetch, reset time, user
   Resume) and the 75/80% hysteresis.
9. **Protocol/schema versioning.** `v:1`, `protocol:1`, envelope
   `schemaVersion:0.1`, unknown-field tolerance, and a migration note for
   OpenCode 2.5.2+ breaking the experimental endpoint.
10. **Single poller and cache.** One main-process poller per location; no
    renderer fetches; no duplicate requests from three panels.
11. **Redaction at the boundary.** `Session.StructuredError.response.body`,
    child stderr, and env values must be redacted before SQLite/logs/hub.
12. **Cost/token semantics.** Label `cost` as spend, free models as $0, cache
    read/write separately, and keep context-window pressure out of quota.

**P2 — polish / release**

13. Code signing, static CRT, helper size, SmartScreen; single-instance mutex so
    two MAGI instances cannot kill each other's jobs.
14. Hybrid GPU display: label RTX 3050 Laptop (4096 MiB) vs iGPU, show shared
    memory for iGPU, and do not imply local inference.
15. `resetsAt` clock skew and timezone display; show "reset pending" when the
    provider still reports limited.
16. Context-usage alert is a separate UI state; do not reuse the crimson quota
    animation.
17. Observability: log helper error codes and win32 codes without secrets;
    expose `helper.warning` counts in diagnostics.

---

## Evidence collected (no secrets)

- Live `GET /api/experimental/usage/limits?location[directory]=...` returned
  `{"data":null}` for both the default user directory and `D:\rohit1\MAGI`
  (no Console sign-in / free model).
- Current CASPER session uses `opencode/big-pickle`, session `cost:0`;
  `opencode stats --json` reports cost 0 for free models.
- PDH `GPU Adapter Memory` exposes `Shared Usage`, `Dedicated Usage`,
  `Total Committed`; sample LUIDs included `0x0000fc64` (382,492,672 B) and
  `0x000109cf` (1,807,097,856 B). No dedicated-limit counter exists.
- PDH `GPU Engine` instance format includes
  `pid_<n>_luid_0xHIGH_0xLOW_phys_<n>_eng_<n>_engtype_<type>`; per-engine
  utilization samples were observed.
- Job Object `KILL_ON_JOB_CLOSE` + assign + `TerminateJobObject` was verified
  earlier on this machine with a spawned child.
- `Session.StructuredError`, `session.retry.scheduled`, `usage.updated`,
  `usage.recorded`, `ProviderRequestErrorEncoded` (generate-only), and
  `SessionContextUsage.Info` shapes were read from the live OpenAPI document.
