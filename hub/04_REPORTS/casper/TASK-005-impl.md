# TASK-005 — Win32 Job Object + Telemetry Helper Implementation Report

**Agent:** CASPER (OpenCode 2.5.1) · **Mode:** build (TASK-005 worktree)
**Date:** 2026-12-14T12:30:56Z · **Task:** TASK-005 · **Status:** **SOURCE COMPLETE / GNU RELEASE BUILD PASS / ALL TESTS PASS**
**Target:** `x86_64-pc-windows-gnu` (user-directed). MSVC remains unavailable on this machine; see §2.

---

## 1. Outcome

Standalone, dependency-free Rust Win32 helper implemented at
`D:\rohit1\MAGI\native-helper\`. It implements the TASK-002 NDJSON protocol:
process supervision inside per-child Job Objects, graceful stop vs hard kill,
and 1–2 s CPU/RAM/GPU/VRAM telemetry.

**Release binary:**

```
D:\rohit1\MAGI\native-helper\target\x86_64-pc-windows-gnu\release\magi-win32-helper.exe
size: 465,920 bytes
```

**Commands verified this session:**

| Command | Result |
|---|---|
| `cargo build --release --target x86_64-pc-windows-gnu` | **PASS** (~8 s) |
| `cargo test --target x86_64-pc-windows-gnu -- --test-threads=1` | **PASS** — 4 unit + 7 integration tests |
| Smoke test of release binary (`ready` → `status` → EOF) | **PASS** — `arch:"x86_64-pc-windows-gnu"`, clean shutdown |
| `cargo check --lib --tests --target x86_64-pc-windows-msvc` | PASS clean (no warnings) |
| `cargo build --release --target x86_64-pc-windows-msvc` | Blocked: `linker link.exe not found` (no MSVC Build Tools/SDK; not installed per user) |

The binary is named `magi-win32-helper` to match BALTHASAR's detector path
(`target\x86_64-pc-windows-gnu\release\magi-win32-helper.exe`).

---

## 2. Build toolchain and configuration

The machine has no MSVC linker/Windows SDK, and `C:\MinGW\bin\gcc.exe` is
32-bit only (`gcc -dumpmachine` → `mingw32`; its `ld.exe` rejects
`--high-entropy-va` and cannot produce x64). To honor the user's
`x86_64-pc-windows-gnu` direction without installing to `C:`, a portable
LLVM-MinGW toolchain was placed under `target\toolchains\` (on `D:`):

- Asset: `llvm-mingw-20261202-ucrt-x86_64.zip` (190,692,164 bytes) from
  `github.com/mstorsjo/llvm-mingw/releases/download/20261202/`.
- Extracted: `target\toolchains\llvm-mingw-20261202-ucrt-x86_64\`.
- Linker wrapper: `bin\x86_64-w64-mingw32-clang.exe` (clang 23.1.7).
- Import libs present: `libpdh.a`, `libdxgi.a`, `libkernel32.a`,
  `libuser32.a`, `libpsapi.a`.
- MSVC target checks still run clean; only the final link is unavailable.

`.cargo/config.toml`:

```toml
[build]
target-dir = "target"

[target.x86_64-pc-windows-gnu]
linker = "target/toolchains/llvm-mingw-20261202-ucrt-x86_64/bin/x86_64-w64-mingw32-clang.exe"
rustflags = ["-L", "native=target/toolchains/gcc-shim"]
```

Why the shim: LLVM-MinGW does not ship `libgcc.a`/`libgcc_eh.a` under those
names, but rustc's GNU target asks for them. `target\toolchains\gcc-shim\`
contains:

- `libgcc.a` — copy of LLVM-MinGW's
  `lib\clang\23\lib\windows\libclang_rt.builtins-x86_64.a`
- `libgcc_eh.a` — copy of
  `x86_64-w64-mingw32\lib\libunwind.a`

`Cargo.toml` release profile: `opt-level="s"`, `lto=true`,
`codegen-units=1`, `panic="abort"`, `strip=true`. Rust: 1.99.1
(58cf8f9c3 2026-10-13), cargo 1.99.1 (5f94df478 2026-08-27).

---

## 3. Files

| File | Lines | Purpose |
|---|---:|---|
| `Cargo.toml` | 22 | package `magi-helper` 1.0.0; lib `magi_helper`; bin `magi-win32-helper`; release profile |
| `.cargo/config.toml` | 6 | target-dir, GNU linker, gcc-shim `-L` |
| `src/main.rs` | 5 | GUI subsystem entry (`#![windows_subsystem = "windows"]`) |
| `src/lib.rs` | 14 | public modules + `run()` |
| `src/json.rs` | 440 | dependency-free JSON parser/serializer + `jobj!`; unit tests |
| `src/win.rs` | 1057 | raw Win32 FFI: Job Objects, pipes, process/env/argv, PDH/DXGI support types |
| `src/helper.rs` | 983 | NDJSON loop, output queue, spawn/write/stop/kill/status/telemetry/shutdown |
| `src/telemetry.rs` | 680 | CPU/RAM, PDH GPU counters, DXGI adapters, per-process metrics; unit tests |
| `tests/protocol.rs` | 376 | real-binary integration tests over stdin/stdout NDJSON |

No external crates. No edits outside `native-helper\` and `hub\04_REPORTS\casper\`.

---

## 4. Protocol coverage (TASK-002 contract)

Implemented commands: `spawn`, `write`, `stop`, `kill`, `status`,
`telemetry.start`, `telemetry.stop`, `shutdown`.
Events: `ready`, `proc.stdout`, `proc.stderr`, `proc.exited`, `telemetry`,
`helper.warning`.

- UTF-8 NDJSON over stdin/stdout; diagnostics never on stdout.
- Request `{v,id,cmd,...}` → reply `{v,id,ok,...}` or
  `{v,id,ok:false,error:{code,message,win32?}}`; events carry `v,evt,seq,ts`.
- `ready` reports `helperVersion`, `protocol:1`, runtime `arch`
  (`x86_64-pc-windows-gnu` on this build), and capabilities
  (`jobObjects:true`, `telemetry.pdh/dxgi:true`, `nvml:false`).
- Input lines capped at 1 MiB; invalid UTF-8/JSON and oversize lines produce
  `helper.warning` (`INVALID_UTF8`, `INVALID_JSON`, `LINE_TOO_LONG`).
- `spawn` validates `procId`/`exe`/`cwd`/`args`/`env`, supports `envMode`
  `inherit|replace`, `stdin/stdout/stderr`, `noWindow`, `graceful.method`
  `auto|stdin_eof|wm_close|none`, `graceful.timeoutMs` (0–30000, default 3000),
  `killTreeOnRootExit`. Reply includes `pid`, `createdAt`,
  `createdAtFiletime`, `isolated`.
- Child stdout/stderr are read in 64 KiB chunks and emitted base64-encoded.
- Output uses a bounded 256-item queue and one writer thread; `status` reports
  `queueDepth`. Telemetry and child output are droppable when full; replies and
  `proc.exited` use blocking sends. Dropped child bytes are counted in
  `proc.exited.droppedBytes`.
- `write` supports `utf8` and `base64`; writes to a closed/missing stdin return
  `STDIN_CLOSED` / `PROC_NOT_FOUND`.
- `stop` closes stdin (`stdin_eof`), posts `WM_CLOSE`, or does nothing (`none`),
  then waits the grace period and returns `exited:false` on timeout (not an
  error).
- `kill` calls `TerminateJobObject` (falling back to `TerminateProcess`), waits
  up to 2 s, and returns `exitCode`/`forced:true`. `kill {all:true}` kills every
  live process, emits each `proc.exited`, then replies.
- `shutdown` gracefully stops all, kills survivors after `graceMs`, flushes and
  acks the reply before `process::exit(0)`.
- `proc.exited` is emitted after the job is empty and pipe readers have drained
  (up to 500 ms); it carries `procId`, `pid`, `createdAtFiletime`, `exitCode`,
  `reason`, `forced`, `uptimeMs`, `droppedBytes`.

---

## 5. Job Object implementation

- `CreateProcessW` with `CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
  CREATE_NEW_PROCESS_GROUP`, plus `CREATE_NO_WINDOW` when requested, using a
  `STARTUPINFOEXW` handle list so only child stdio handles are inherited.
- `CreateJobObjectW` + `SetInformationJobObject(JobObjectExtendedLimitInformation,
  JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)` before assignment.
- `AssignProcessToJobObject` runs before `ResumeThread`; any failure terminates
  the suspended child and returns `ASSIGN_JOB_FAILED` (fail-closed).
- Errors after `CreateProcessW` (job creation, `SetInformationJobObject`,
  assign, resume) terminate the suspended child before returning.
- If the helper itself is already in a job, `CREATE_BREAKAWAY_FROM_JOB` is tried
  first; on `ERROR_ACCESS_DENIED` creation retries without breakaway so the
  child can be placed in a nested job. Assignment failure still fails closed.
- `killTreeOnRootExit` (default true): after the root exits, the job is
  terminated and drained; with false, the helper waits up to 10 s for children
  and then terminates the job with a `JOB_NOT_EMPTY` warning.
- `KILL_ON_JOB_CLOSE` reaps children if the helper dies. No `taskkill` path.
- PID reuse is guarded by `createdAtFiletime` in `proc.exited` and `status`.
- `WM_CLOSE` is delivered to a top-level window found by PID; stdin EOF works
  for JSON-RPC/ACP-style children.

---

## 6. Telemetry implementation

- **CPU:** `GetSystemTimes` deltas; `busy = (kernel + user - idle) / total * 100`.
- **RAM:** `GlobalMemoryStatusEx` total/available/used/percent.
- **Per-process:** `GetProcessTimes` normalized by wall time and logical CPUs;
  `K32GetProcessMemoryInfo` working set. Present only when
  `includeProcesses:true`.
- **GPU adapters:** DXGI `CreateDXGIFactory1` → `EnumAdapters1` → `GetDesc1`
  for `Description`, `Luid`, `DedicatedVideoMemory`, `SharedSystemMemory`.
- **GPU utilization:** PDH `\GPU Engine(*)\Utilization Percentage` via
  `PdhAddEnglishCounterW`; per-LUID maximum across engines, clamped 0–100.
- **VRAM usage:** PDH `\GPU Adapter Memory(*)\Dedicated Usage` and
  `Shared Usage`; totals from DXGI (PDH has no dedicated-limit counter).
- Adapter `kind`: `dgpu`/`igpu`/`unknown`; per-LUID labels
  `0xHIGH:0xLOW`; hybrid adapters are listed separately, never summed.
- Missing counters are `null`, never 0; failures go in `sample.errors[]` with
  `{source,code,message}`. PDH/DXGI failures do not abort the tick.
- `telemetry.start` clamps `intervalMs` to 1000–2000 (default 1500), defaults
  `includeGpu/includeProcesses` to true, and replies before the first tick.
  `telemetry.stop` flips the generation flag; stale loops exit.
- PDH first sample is primed with a 100 ms collection before telemetry starts.

---

## 7. Verification performed

**GNU release build (user-directed target):**

```
cd D:\rohit1\MAGI\native-helper
cargo build --release --target x86_64-pc-windows-gnu
```

Result: PASS. Binary `target\x86_64-pc-windows-gnu\release\magi-win32-helper.exe`,
465,920 bytes.

**Test run:**

```
cargo test --target x86_64-pc-windows-gnu -- --test-threads=1
```

Result: **PASS** — 4 unit tests + 7 integration tests, 0 failed, no warnings.

- Unit (`src/json.rs`): JSON round-trip; invalid JSON rejection.
- Unit (`src/telemetry.rs`): LUID instance parsing; adapter classification.
- Integration (`tests/protocol.rs`, real `magi-win32-helper.exe` over pipes):
  1. `ready_and_spawn_echo` — `ready`, `spawn`, stdout event, exit.
  2. `write_reaches_child_stdin` — `write` to a child that reads stdin.
  3. `stop_times_out_then_kill_succeeds` — `ping` ignores stdin EOF; `stop`
     returns `exited:false`, `kill` returns `forced:true` and `proc.exited`.
  4. `kill_all_stops_every_child` — two live children; `kill {all:true}` reaps
     both and emits both exits.
  5. `telemetry_tick_has_real_containers` — CPU, memory, `gpus[]`, `errors[]`
     present in a real tick.
  6. `spawn_failure_is_fail_closed` — missing executable returns
     `EXE_NOT_FOUND` with no process left behind.
  7. `status_and_shutdown_are_clean` — `status` lists live process and
     `queueDepth`; `shutdown` acks cleanly.
- First test run exposed a test-harness `RefCell` double-borrow in `wait_for`
  (not a helper bug); fixed in `tests/protocol.rs`. Tests are run serial
  (`--test-threads=1`) because they spawn real children.

**Smoke test of the release binary:** piped `status` request → `ready` event
with `arch:"x86_64-pc-windows-gnu"`, then
`{"ok":true,"procs":[],"queueDepth":0,...}`; stdin EOF shut the helper down
cleanly.

**MSVC:** `cargo check` (debug/release, lib/tests) passes clean, but
`cargo build --release --target x86_64-pc-windows-msvc` fails with
`error: linker link.exe not found`. Per user direction, no MSVC/SDK or C:
toolchain was installed; the GNU build is the delivered artifact.

---

## 8. Known limitations and caveats

1. **Portable toolchain dependency:** the release build relies on the
   LLVM-MinGW tree and gcc-shim under `native-helper\target\toolchains\`
   (190 MB zip + extracted files). `cargo clean` or deleting `target` removes
   the toolchain; re-extract it and recreate the shim before rebuilding.
   `.cargo/config.toml` references it by a path relative to the package root.
2. **GNU-only artifact on this machine:** MSVC release build remains blocked;
   the binary uses the GNU/MinGW runtime/import libs, not the MSVC CRT.
   BALTHASAR's detector path already expects the GNU release path.
3. **`WM_CLOSE` is untested** in the automated suite; `CREATE_NO_WINDOW`
   console children have no top-level window, so graceful shutdown relies on
   stdin EOF or protocol-level interrupt (e.g. OpenCode API/JSON-RPC), then
   `kill`.
4. **Output backpressure:** child stdout/stderr is dropped when the 256-item
   queue is full (counted in `droppedBytes`); telemetry is also dropped and
   superseded by the next tick. Replies and `proc.exited` are never dropped.
   A dropped tail can precede `proc.exited`; `droppedBytes` makes that visible.
5. **`kill {all:true}` waits sequentially** up to 2 s per process (plus 1 s
   fallback), so a large set of stubborn processes can delay the reply.
6. **PDH does not auto-reopen** after a persistent sampler failure; errors are
   reported in `sample.errors[]` and `nvidia-smi`/NVML is not used (NVML
   capability is `false`). Restart telemetry to re-enumerate counters.
7. **First telemetry start costs ~100 ms** extra for PDH priming, even when
   `includeGpu:false` (the sampler is initialized before the flag is applied).
8. **Unsigned binary and no single-instance mutex:** SmartScreen may warn;
   two helper instances are not coordinated.
9. **The portable toolchain is not on `PATH`;** only Cargo's configured linker
   uses it. Standalone `rustc`/`cargo` invocations without this package's
   `.cargo/config.toml` will not find it.
10. **Test execution is serial:** `cargo test --target x86_64-pc-windows-gnu -- --test-threads=1`.
    Parallel runs spawn overlapping real processes and may be less stable.

---

## 9. Reproducing the GNU build and tests

Prerequisite: the extracted LLVM-MinGW tree and gcc-shim described in §2 exist
under `native-helper\target\toolchains\`. Then:

```powershell
cd D:\rohit1\MAGI\native-helper
cargo build --release --target x86_64-pc-windows-gnu
cargo test  --target x86_64-pc-windows-gnu -- --test-threads=1
```

Expected artifacts:

- `target\x86_64-pc-windows-gnu\release\magi-win32-helper.exe`
- 4 unit tests + 7 integration tests passing.

To rebuild the toolchain from scratch (on D:, not C:):

1. Download
   `https://github.com/mstorsjo/llvm-mingw/releases/download/20261202/llvm-mingw-20261202-ucrt-x86_64.zip`
   into `target\toolchains\llvm-mingw.zip` and extract it.
2. Create `target\toolchains\gcc-shim\` and copy
   `lib\clang\23\lib\windows\libclang_rt.builtins-x86_64.a` → `libgcc.a`, and
   `x86_64-w64-mingw32\lib\libunwind.a` → `libgcc_eh.a`.
3. Keep `.cargo/config.toml` as shown in §2.

---

## 10. Acceptance status

| Criterion | Status |
|---|---|
| All source under `native-helper\` | **PASS** |
| `cargo build --release` succeeds | **PASS on user-directed `x86_64-pc-windows-gnu`**; MSVC target blocked by missing `link.exe`/Build Tools on this machine |
| Automated tests verify spawn/stop/kill/telemetry NDJSON | **PASS** — 4 unit + 7 integration |
| Binary at detector path `target\x86_64-pc-windows-gnu\release\magi-win32-helper.exe` | **PASS** |
| Report and write-once outbox message | **PASS** — this report + outbox `impl_report` to BALTHASAR |
| No edits to `app\`, `packages\`, `feed.jsonl`, `INDEX.md` | **PASS** |

**Bottom line:** the helper is built, runnable, and test-verified on GNU. The
only open acceptance caveat is the target change from MSVC to GNU, which was
explicitly directed by the user; the MSVC linker is still absent and was not
installed.
