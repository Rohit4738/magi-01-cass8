# TASK-005 — Native Win32 Helper Implementation Report

**Agent:** CASPER (OpenCode 2.5.1) · **Mode:** build
**Date:** 2026-12-14T12:14:29Z · **Task:** TASK-005
**Status:** **SOURCE COMPLETE / TYPE-CHECKED / BUILD BLOCKED ON MISSING MSVC LINKER**
**Scope:** Only `D:\rohit1\MAGI\native-helper\`. No `app\`, packages, feed, or index files touched.

---

## 1. Outcome

The Rust helper is implemented with zero external crates: hand-written JSON,
raw Win32/DXGI/PDH FFI, Job Object supervision, NDJSON protocol, and telemetry.
All source type-checks cleanly in debug and release. Integration tests are
written but **not executed**, because this machine has no MSVC linker and
TASK-005 requires the `x86_64-pc-windows-msvc` target. The exact blocker is:

```
error: linker `link.exe` not found
note: the msvc targets depend on the msvc linker but `link.exe` was not found
note: please ensure that Visual Studio 2017 or later, or Build Tools for Visual
      Studio were installed with the Visual C++ option
```

No system change was made: per the user's decision, this report documents the
blocker instead of installing VS Build Tools or substituting a different
toolchain.

---

## 2. Files

| File | Lines | Purpose |
|---|---:|---|
| `native-helper\Cargo.toml` | 22 | package, lib/bin, release profile |
| `native-helper\.cargo\config.toml` | 2 | `target-dir = "target"` |
| `native-helper\src\main.rs` | 5 | `windows_subsystem = "windows"` entry point |
| `native-helper\src\lib.rs` | 14 | public modules + `run()` |
| `native-helper\src\json.rs` | 440 | dependency-free JSON value/parser/serializer + `jobj!` |
| `native-helper\src\win.rs` | 1057 | raw kernel32/user32 FFI, spawn, Job Object, pipes, processes |
| `native-helper\src\helper.rs` | 983 | NDJSON loop, supervision, stop/kill, telemetry control |
| `native-helper\src\telemetry.rs` | 680 | CPU/RAM, PDH GPU counters, DXGI adapter enumeration |
| `native-helper\tests\protocol.rs` | 376 | end-to-end NDJSON tests (authored, not run) |

No `Cargo.lock` dependency tree: zero external crates. `target/` stays under
`native-helper\target\`.

---

## 3. Protocol coverage

### Commands implemented

| Command | Behavior |
|---|---|
| `spawn` | validates `procId`/`exe`/`cwd`, parses args/env/flags, creates suspended child, assigns Job Object, resumes, replies with pid/creation identity |
| `write` | writes UTF-8 or base64 bytes to the child's stdin; `STDIN_CLOSED` after stop |
| `stop` | graceful only: `stdin_eof`, `wm_close`, `auto`, or `none`; waits `graceMs` (or the spawn's `graceful.timeoutMs`), returns `exited:false` on timeout |
| `kill` | `TerminateJobObject` for one `procId` or `all:true`; waits for exit; marks forced |
| `status` | live procs, pid/creation time, readers, dropped bytes, queue depth, telemetry state |
| `telemetry.start` | clamps interval to 1000–2000 ms, honors `includeGpu`/`includeProcesses`, starts one sampler thread |
| `telemetry.stop` | stops the sampler via the generation counter |
| `shutdown` | graceful stop all, wait `graceMs`, hard-kill survivors, ack-flush the reply, exit |

### Events implemented

`ready`, `proc.stdout`, `proc.stderr`, `proc.exited`, `telemetry`,
`helper.warning`.

`proc.exited` includes `procId`, `pid`, `createdAtFiletime` (string, avoids
JS 2^53 loss), `exitCode`, `reason`, `forced`, `uptimeMs`, `droppedBytes`.
`ready` includes helper version, protocol 1, arch, and telemetry capabilities.

### Framing and safety

- UTF-8 NDJSON, LF, no BOM; 1 MiB request limit.
- stdout is protocol-only; child output is base64 in `proc.stdout`/`proc.stderr`.
- One writer thread + bounded queue (256). Telemetry/child output can be
  dropped under backpressure; replies and `proc.exited` use blocking sends.
- Unknown fields ignored; unknown command / wrong `v` get structured errors.
- Invalid JSON/UTF-8 and long lines produce `helper.warning`, never a crash.

---

## 4. Job Object implementation

- `CreateProcessW` with `CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT |
  CREATE_NEW_PROCESS_GROUP` (+ `CREATE_NO_WINDOW` when requested).
- `STARTUPINFOEXW` with `PROC_THREAD_ATTRIBUTE_HANDLE_LIST`; only the three stdio
  handles are inherited. Parent pipe ends are non-inheritable.
- One Job Object per child, created before assignment, with
  `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`.
- `AssignProcessToJobObject` runs **before** `ResumeThread`. Assignment failure
  terminates the suspended child and replies `ASSIGN_JOB_FAILED`; the child is
  never resumed outside a job.
- Errors after `CreateProcessW` but before resume (job creation/configuration)
  explicitly `TerminateProcess` + wait, so no suspended orphan remains.
- Parent-in-job case: try `CREATE_BREAKAWAY_FROM_JOB`; on
  `ERROR_ACCESS_DENIED`, retry without breakaway (Win8+ nested job). If
  assignment still fails, fail closed.
- Root exit: with `killTreeOnRootExit` (default true), `TerminateJobObject` and
  wait for the job to empty before emitting `proc.exited`. False waits up to
  10 s, then terminates and warns.
- PID reuse is handled by the job handle plus pid + creation FILETIME; no
  `taskkill` path exists.

`stop` deliberately does not use `GenerateConsoleCtrlEvent`: a GUI-subsystem
helper has no shared console, so Ctrl+Break is unreliable. It closes stdin,
posts `WM_CLOSE` to a top-level window, or does nothing; MAGI must call the
OpenCode/ACP protocol interrupt first and then `kill` on timeout.

---

## 5. Telemetry implementation

- **CPU:** `GetSystemTimes` deltas; busy = `(kernel + user - idle) / total`,
  clamped 0–100, one decimal.
- **RAM:** `GlobalMemoryStatusEx`; total/available/used/percent.
- **GPU adapters:** DXGI `CreateDXGIFactory1` → `EnumAdapters1` → `GetDesc1`;
  `Description`, `Luid`, `DedicatedVideoMemory`, `SharedSystemMemory`.
- **GPU util:** PDH `\GPU Engine(*)\Utilization Percentage`; parse LUID from
  instance names; aggregate per LUID and take the **max** engine, not the sum.
- **VRAM used:** PDH `\GPU Adapter Memory(*)\Dedicated Usage` and `Shared Usage`.
  Totals come from DXGI because PDH has no dedicated-limit counter.
- **Per-process:** `GetProcessTimes` deltas (normalized by logical CPUs) and
  `K32GetProcessMemoryInfo` working set.
- `PdhAddEnglishCounterW` avoids localized counter names; the query is primed
  for 100 ms so the first utilization sample is meaningful.
- Missing values are `null`; an `errors[]` entry carries
  `source`/`code`/`message`. No fake zeros.
- Adapter `kind` is `dgpu`/`igpu`/`unknown` by name/dedicated-memory heuristic;
  LUID is included in the output so the UI can label each adapter.

`telemetry.start` supports `includeGpu` and `includeProcesses`; CPU/RAM are
always present. The sampler thread is generation-guarded, so a second start
supersedes the old thread without overlap.

---

## 6. Verification performed

All commands run from `D:\rohit1\MAGI\native-helper`:

| Command | Result |
|---|---|
| `cargo check --lib --target x86_64-pc-windows-msvc` | **PASS**, no warnings |
| `cargo check --tests --target x86_64-pc-windows-msvc` | **PASS**, no warnings |
| `cargo check --release --lib --target x86_64-pc-windows-msvc` | **PASS** |
| `cargo check --release --tests --target x86_64-pc-windows-msvc` | **PASS** |
| `cargo build --release --target x86_64-pc-windows-msvc` | **FAIL: linker `link.exe` not found** |
| `cargo test --target x86_64-pc-windows-msvc` | **NOT RUN** (test harness also needs the linker) |

Type-checking proves the Rust/FFI code compiles, but it does **not** prove the
linker inputs, PE layout, static CRT, or runtime behavior. The binary has never
been produced on this machine.

### Authored tests (`tests/protocol.rs`)

The tests spawn the real helper binary and drive it over pipes:

1. `ready` handshake + spawn echo child; verify pid/createdAt/isolated.
2. `write` to a child (`more`) and read its stdout.
3. `stop` on `ping -n 60` returns `exited:false`; `kill` then exits.
4. `kill all:true` on two children and verifies both exit.
5. `telemetry.start` receives a sample with CPU/memory/GPU containers.
6. Spawn failure (`EXE_NOT_FOUND`) returns a structured error.
7. `status` reports live procs, then `shutdown` exits cleanly.

No Windows GUI child is tested (`WM_CLOSE` path unverified).

---

## 7. Known limitations / deviations

1. **Build/test unverified.** This is the acceptance blocker, not a code claim.
2. `WM_CLOSE` graceful stop has no automated test; console children normally use
   stdin EOF.
3. Child output chunks can split UTF-8; consumers must concatenate bytes before
   decoding text.
4. Backpressure drops child output first; `droppedBytes` is surfaced in
   `status` and `proc.exited`, but individual dropped chunks are not recoverable.
5. `kill all` waits sequentially (up to ~2 s per process); MAGI's Stop All
   remains bounded but not instantaneous.
6. `telemetry.start` with `includeGpu:false` still constructs the DXGI/PDH
   sampler once (startup cost), then omits GPU fields from samples.
7. The helper is unsigned and has no single-instance mutex; both belong to the
   app packaging phase, not this task.
8. `graceful.timeoutMs` is now stored per process and used when `stop` omits
   `graceMs`; explicit `graceMs` wins.

---

## 8. How to unblock acceptance

Preferred (matches TASK-005 target):

1. Install **Visual Studio Build Tools 2022** with **Desktop development with
   C++** (MSVC v143 + Windows 11 SDK). This requires admin and a system change.
2. Re-run:
   ```
   cargo build --release --target x86_64-pc-windows-msvc
   cargo test --target x86_64-pc-windows-msvc
   ```
3. Confirm the release binary exists at
   `native-helper\target\x86_64-pc-windows-msvc\release\magi-helper.exe`.

Alternatives, only with explicit approval:

- Install a portable x86_64 MSVC toolchain + Windows SDK import libraries and
  point `.cargo/config.toml` at its `link.exe`.
- Switch the build target to `x86_64-pc-windows-gnu` with a portable
  x86_64-w64-mingw32 toolchain (changes the accepted target).

Current machine evidence: no `link.exe`/`cl.exe`, VS 18 and `Shared` are empty
installer stubs, Windows Kits has no `Lib`/`bin`, no LLVM, and MinGW is 32-bit
only. The Rust GNU/gnullvm targets are installed but lack a 64-bit linker and
import libraries.

---

## 9. Acceptance status

| Criterion | Status |
|---|---|
| All source under `native-helper\` | **PASS** |
| `cargo build --release` on `x86_64-pc-windows-msvc` | **BLOCKED — no MSVC linker** |
| Automated tests verify spawn/stop/kill/telemetry NDJSON | **AUTHORED, NOT EXECUTED** |
| Report + write-once outbox message | **PASS** (this report + JSON) |
| No edits outside `native-helper\` and hub report/outbox | **PASS** |

The helper should not be treated as integrated until the release binary and
test suite have run on a machine with the MSVC toolchain.
