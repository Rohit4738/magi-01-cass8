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

### 3. Real Telemetry & Visual Signals (Zero Fake Activity)
* **Whole-Box Amber Blink:** Only triggers when real activity is observed (live `OpenCode` turn in flight or real file writes inside the unit's workspace directory within 12 seconds).
* **Flashing Red (`QUOTA_WARNING`):** Triggers on OpenCode Console quota ≥ 80% (with 75% hysteresis) or active `429` retry pressure.
* **Solid Crimson (`DEPLETED`):** Locks routing when quota is exhausted or HTTP `402` occurs; shows `N/A` honestly for unmetered/free models.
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
  * **Antigravity:** Desktop app (`Handoff Mode` works out of the box with no API key required)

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

### 4. Using MAGI Day-to-Day
1. **Boot & Attach Project:** Watch (or skip via `Space`/`Esc`/click) the NERV boot sequence, then click **`+ Attach Project`** (or keep the default bootstrapped workspace).
2. **Submit an Objective:** Type your natural-language prompt in the bottom **`question:`** bar and press **`Enter`** (`Shift+Enter` for a new line). Your original prompt is stored verbatim in SQLite.
3. **Plan or Execute:**
   * Click **`Plan Handoff`** → **`Copy Packet`** or **`Open Antigravity`** to plan with Antigravity (`BALTHASAR`), then paste back BALTHASAR's JSON plan to validate dependencies & non-overlapping `requiredFiles` and publish tasks to `hub\02_TASKS\items\`.
   * Click **`Run CASPER`** (auto-starts `opencode serve` if stopped), **`Run MELCHIOR`** (`codex.exe exec --json`), or **`Start MCP Hub`** (`127.0.0.1` single-writer MCP server) to run live prompts or approved hub tasks and inspect saved reports inline.
4. **Inspect, Approve & Recover:**
   * Click any task in **HUB TASK QUEUE** to inspect acceptance criteria, generate a token-budgeted **`Context Slice`**, reassign agents/status, or queue an isolated Git worktree.
   * Resolve queued items in **PENDING APPROVAL GATE** (`Approve` / `Decline`), read agent reports inline with **`Read`**, run **`Verify System`**, save online snapshots with **`Backup DB`** (`VACUUM INTO`), or hit **`STOP ALL`** at any time.
   * Open **`Settings & Guide`** in the top bar for live settings and the built-in operator guide.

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
# Desktop App (9 tests)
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
* Latest tagged milestone: **`v0.1.1`** (`https://github.com/Rohit4738/magi-01-cass8/releases`)
* To publish a release from source: tag (`git tag -a v0.1.1 -m "MAGI v0.1.1"`), push tag (`git push origin v0.1.1`), and publish via GitHub Releases.
* Contributors: [CONTRIBUTORS.md](CONTRIBUTORS.md)
