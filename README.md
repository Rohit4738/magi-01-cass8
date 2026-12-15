# PROJECT MAGI (`magi-01-cass8`)

**Multi-Agent Generative Intelligence System** — a standalone Windows 11 desktop orchestration platform inspired by the MAGI supercomputer from *Neon Genesis Evangelion*, coordinating **BALTHASAR-2 (Google Antigravity)**, **CASPER-3 (OpenCode)**, and **MELCHIOR-1 (OpenAI Codex)** under one tactical interface.

> Not three disconnected chat tabs: MAGI manages prompt preservation, structured task decomposition, single-writer shared coordination, Git worktree isolation, peer code review, evidence-gated consensus, and Windows process safety.

---

## How MAGI Works

### 1. The Three MAGI Units
| Unit | AI Agent | Rank | Role |
|---|---|---|---|
| **BALTHASAR • 2** | Google Antigravity | Rank 1 (Lead) | Analyzes & expands user prompts (preserving original intent verbatim), designs architecture, prevents file-edit collisions, and breaks ties. |
| **CASPER • 3** | OpenCode (`opencode-cli.exe` v2.5.1) | Rank 2 (Research & QA) | Researches solutions, reviews implementations in read-only `plan` mode, writes/runs tests in `build` mode, and surfaces quota/rate-limit telemetry. |
| **MELCHIOR • 1** | OpenAI Codex (`codex-cli 0.177.1`) | Rank 3 (Developer) | Implements assigned features and fixes inside isolated `.worktrees/melchior/<taskId>` branches via `codex app-server` / `exec --json`. |

### 2. Core Architecture
```text
User Prompt (bottom `question:` dock)
   │
   ▼  Preserved verbatim in SQLite WAL (hub/.magi-runtime/magi.db)
BALTHASAR Planning (Handoff Packet or SDK) + DAG / File-Overlap Validation
   │
   ▼  Structured Task Queue + Isolated Git Worktrees (.worktrees/<agent>/<task>)
MELCHIOR (Impl)  ◄──►  MAGI Hub (SQLite WAL + 127.0.0.1 HTTP MCP + Outbox/Inbox)  ◄──►  CASPER (Review/QA)
   │
   ▼
DecisionEngine (requires verification evidence — blocks self-certification)
   │
   ▼
User Approval Gate (Approve / Decline) + Git Integration & Rollback
```

### 3. Real Telemetry, Low-RAM Mode & Visual Signals (Zero Fake Activity)
* **Accurate Task Ownership & Blink:** Unit cards only blink and display a task ID when that specific unit is actively executing that task in the pipeline (`BALTHASAR`, `CASPER`, or `MELCHIOR`), with color-coded owner badges on the queue.
* **Flashing Red (`QUOTA_WARNING`):** Triggers on OpenCode Console quota ≥ 80% (with 75% hysteresis) or active `429` retry pressure.
* **Solid Crimson (`DEPLETED`):** Locks routing when quota is exhausted or HTTP `402` occurs; shows `N/A` honestly for unmetered/free models.
* **Requests, Feedback & Executed Commands Ledger:** Inspect every real command, file edit, and tool event across agents in **`COMMANDS`** / **`Requests & Commands`**, and steer agents inline with **`✓ Accept`**, **`✕ Reject`**, or **`✎ Say Something Else`**.
* **Low-RAM Optimization:** Caps Electron renderer heap & disk caches, throttles snapshots, automatically unloads idle `opencode serve` processes between stages when **Low-RAM Mode** is enabled, and exposes a one-click **`Free RAM`** header action.
* **Win32 Helper (`magi-win32-helper.exe`):** Zero-dependency Rust binary providing live **CPU, RAM, per-GPU adapter utilization & VRAM** (PDH + DXGI) and **Windows Job Object `STOP ALL`** (`TerminateJobObject`).

---

## How to Set Up & Use MAGI Yourself

### Prerequisites (Windows 11)
* **Git for Windows** (`git --version`)
* **Node.js `>= 22.18`** (built-in `node:sqlite` + native TypeScript test stripping) & **pnpm**
* **Rust + Cargo** with `x86_64-pc-windows-gnu` target *(only needed if rebuilding `native-helper/`)*
* **Agent Runtimes (install what you plan to connect):**
  * **OpenCode:** Desktop app / `opencode-cli.exe` (auto-detected under `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe` or `%APPDATA%\ai.opencode.desktop\cli\`)
  * **Codex:** Windows Store `OpenAI.Codex` bundle or `codex` on `PATH` (auto-detected via `where.exe` / `Get-AppxPackage`)
  * **Antigravity:** Official `agy` CLI (`winget install Google.AntigravityCLI` or portable `D:\rohit1\tools\agy\agy.exe`) for headless BALTHASAR control + live quota, plus `Antigravity.exe` Desktop app (with automatic CASPER/MELCHIOR architect fallback if `agy` is not installed).

### 1. Clone & Install
```powershell
git clone https://github.com/Rohit4738/magi-01-cass8.git
cd magi-01-cass8\app
pnpm install
```
*(Note: If pnpm blocks build scripts on first install, allow `electron` and `esbuild` via `app/pnpm-workspace.yaml` or `pnpm approve-builds`.)*

### 2. Build the Rust Win32 Helper (Optional — Required for GPU/VRAM & Job Objects)
```powershell
cd ..\native-helper
cargo build --release --target x86_64-pc-windows-gnu
```
*(See [docs/INSTALLATION-AND-RECOVERY.md](docs/INSTALLATION-AND-RECOVERY.md) for linker and recovery details.)*

### 3. Build & Launch MAGI Desktop App
```powershell
cd ..\app
pnpm run typecheck
pnpm run build
.\node_modules\.bin\electron.cmd .
```

### 4. Using MAGI Day-to-Day (Autonomous Pipeline)
1. **Boot & Attach Project:** Watch (or skip via `Space`/`Esc`/click) the NERV boot sequence, then click **`+ Attach Project`** (or keep the default workspace). MAGI automatically initializes `hub\` folders and file watchers.
2. **Submit an Objective:** Type your natural-language prompt in the bottom **`question:`** bar and press **`Enter`** (`Shift+Enter` for a new line). Your original prompt is stored verbatim in SQLite and **BALTHASAR-2** automatically inspects the project and builds a validated task plan.
3. **Approve, Steer & Auto-Finish (Zero Copy-Paste):**
   * Review the generated **Improved Prompt**, **Task Queue**, and **Requests** (`✓ Accept` / `✕ Reject` / `✎ Say Something Else` to adjust requirements or task plans mid-run).
   * MAGI injects a shared `06_CONTEXT/PROJECT-STATE.md` summary and `OPENCODE-GUIDE.md` Field Guide so **CASPER-3** never restarts from scratch or loses context, dispatches **MELCHIOR-1** (Codex) & **CASPER-3** (OpenCode), runs independent peer-review & auto-fix cycles, and presents the **Final Completion Report**.
4. **Inspect, Free RAM & Recover:**
   * Switch top tabs between **`Command`**, **`Requests & Commands`**, and **`Settings & Guide`**; switch the right inspector between **`COMMANDS`**, **`SYS`**, **`REPORTS`**, and **`TOOLS`**; toggle **`TRIANGLE`** vs **`ANIME`** layout anytime.
   * Click **`Free RAM`** to unload idle agent servers immediately, save online snapshots with **`Backup DB`** (`VACUUM INTO`), or hit **`Stop All`** anytime to halt the pipeline and terminate child process trees cleanly.

---

## Repository Layout
* `app/` — Electron 35 + React 19 + TypeScript + `node:sqlite` desktop command center
* `hub/` — Single-writer partitioned coordination hub (`00_CHARTER.md`, `01_ARCHITECTURE/`, `02_TASKS/`, `03_MESSAGES/`, `04_REPORTS/`, `05_DECISIONS/`, `06_CONTEXT/`, `07_INTEGRATION/`)
* `native-helper/` — Zero-dependency Rust Win32 Job Object & PDH/DXGI telemetry helper
* `packages/codex-adapter/` — TypeScript `CodexAdapter` (`app-server` JSON-RPC + `exec --json` fallback + Store discovery)
* `packages/opencode-adapter/` — TypeScript `OpenCodeAdapter` (`serve` HTTP/SSE + REST reconciliation + Permission Gate)
* `packages/magi-hub-mcp/` — Localhost HTTP `magi-hub` MCP server (`127.0.0.1`, scoped bearer auth, secret redaction)
* `packages/planner/` — BALTHASAR handoff packet generator, DAG/overlap validator, and selective context slicer
* `packages/decision-engine/` — Evidence-based consensus & tie-breaking engine (prevents self-certification)
* `packages/orchestrator/` — Task DAG execution & peer-review collaboration loop
* `packages/git-integrator/` — Worktree diff, `merge-tree` conflict detection, approval-gated merge & rollback
* `packages/session-bridge/` — Live `AgentExecutor` bridge linking orchestrator to adapters with real `isExecuting` telemetry
* `packages/integration-tests/` — Disposable-repo & live loopback E2E verification suite
* `docs/INSTALLATION-AND-RECOVERY.md` — Detailed installation, backup, rollback & troubleshooting manual

---

## Running All Tests
```powershell
# Desktop App (14 tests)
cd D:\rohit1\MAGI\app
.\node_modules\.bin\tsc.cmd --noEmit
.\node_modules\.bin\tsc.cmd -p tsconfig.electron.json
node --test dist-electron/tests/*.test.js

# All 9 Core Packages (60 tests)
cd D:\rohit1\MAGI
foreach ($p in @('codex-adapter','magi-hub-mcp','planner','decision-engine','orchestrator','git-integrator','opencode-adapter','session-bridge','integration-tests')) {
  node app\node_modules\typescript\bin\tsc --noEmit -p packages\$p\tsconfig.json
  node --test packages\$p\tests\*.test.ts
}

# Rust Win32 Helper (11 tests)
cd D:\rohit1\MAGI\native-helper
cargo test --target x86_64-pc-windows-gnu -- --test-threads=1
```

## Releases & Contributors
* Latest tagged milestone: **`v0.3.0`** (`https://github.com/Rohit4738/magi-01-cass8/releases`)
* To publish a release from source: tag (`git tag -a v0.3.0 -m "MAGI v0.3.0"`), push tag (`git push origin v0.3.0`), and publish via GitHub Releases.
* Contributors: [CONTRIBUTORS.md](CONTRIBUTORS.md)
