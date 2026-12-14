# MAGI System Architecture (Baseline v0.1)

Synthesized from verified inspections by **BALTHASAR (Antigravity)**, **CASPER (OpenCode v2.5.1)**, and **MELCHIOR (Codex 0.177.1)**.

## 1. Core Design Decisions
- **Single Source of Truth:** When the MAGI desktop app runs (Phase 1+), **SQLite in WAL mode** (`busy_timeout=5000`, `wal_autocheckpoint`, `VACUUM INTO` backups) owned solely by **MAGI Core** is the canonical state store.
- **Pre-App File Protocol (Active Now):** While the three agents collaborate before the desktop app & `magi-hub` server are built, coordination uses the **partitioned, write-once filesystem hub** in `D:\rohit1\MAGI\hub\`. See `03_MESSAGES/PROTOCOL.md`.
- **Programmatic Hub Channel (Phase 2):** **One** localhost HTTP `magi-hub` MCP server bound to `127.0.0.1` with scoped per-agent tokens (plus a thin stdio-to-HTTP proxy for clients preferring stdio). Never run multiple stdio MCP servers writing directly to SQLite.
- **Concurrency:** SQLite leases with expiry and fencing tokens (no stale lock files).

## 2. Recommended Desktop Stack
- **Primary Recommendation:** **Electron + React + TypeScript + `node:sqlite`** (single-language TS orchestration engine; verify bundled Node >= 22.5 in chosen Electron major at scaffold) **+ tiny compiled Rust/Win32 helper (`rustc 1.99.1` installed)** for:
  1. **Windows Job Objects:** `CREATE_SUSPENDED` → `AssignProcessToJobObject(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE)` → resume → `TerminateJobObject` (airtight **Stop All** kill switch).
  2. **Low-Overhead Hardware Telemetry:** `GetSystemTimes`, `GlobalMemoryStatusEx`, DXGI `IDXGIAdapter3::QueryVideoMemoryInfo` / NVML (RTX 3050 4096 MiB), and PDH `GPU Engine` counters labeled per GPU adapter (avoiding WMI/PowerShell polling per tick).
- **Alternative:** Tauri v2 (smaller install / lower base RAM; higher Rust IPC development cost).

## 3. Agent Adapter Layer (`IAgentAdapter`)

| Unit | Verified Local Runtime | Primary Control Plane | Fallback / Notes |
|---|---|---|---|
| **BALTHASAR** | `Antigravity.exe` installed; `google-antigravity` SDK not yet installed | Structured Handoff Mode + pluggable `google-antigravity` Python SDK bridge | Keep Handoff Mode working with zero API key required |
| **CASPER** | `opencode-cli.exe` v2.5.1 at `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe` (fallback: `%APPDATA%\ai.opencode.desktop\cli\2.5.1-x64\opencode-cli.exe`) | `opencode serve --hostname 127.0.0.1 --port <free>` (Basic auth) + SSE `/api/event` (volatile — reconcile via REST) + `POST /api/session/{id}/interrupt` | `opencode run --format json` for bounded jobs; route `plan` vs `build` modes by task type; monitor `Session.Info.tokens`/`.cost` for quota alert UI |
| **MELCHIOR** | `codex-cli 0.177.1` bundled inside Windows Store `OpenAI.Codex` | `codex app-server` (JSON-RPC over stdio/WebSocket, pinned/tested against `0.177.1`) for approvals, streaming, and interrupts | `codex exec --json --cd <worktree> --sandbox workspace-write` (note: `0.177.1` rejects `--ask-for-approval` on `exec`) |

## 4. Git Worktree & Sandbox Boundary
- Linked Git worktrees store metadata under `mainRepo/.git/worktrees/...`, which can sit outside Codex's `--sandbox workspace-write` boundary on Windows.
- **Policy:** Agents only edit source files inside their assigned task worktree. **MAGI Core's trusted Git Manager** performs `git worktree add/remove`, diff collection, staging, committing, conflict detection, and gated merges into `main`.
- **Warning:** Creating an OpenCode worktree can run a project setup script — treat as a trust boundary and review/suppress unapproved scripts.

## 5. Development Phases
- **Phase 1 — Foundation:** `hub\` coordination folder (created), stack lock-in, desktop scaffold, SQLite schema, Project attach/warm-up, real binary health detector, Win32 Job Object & telemetry helper, MAGI command-center UI.
- **Phase 2 — Agent Connections:** `magi-hub` HTTP MCP server + secret-redaction filter, CASPER (`serve`/SSE), MELCHIOR (`app-server`/`exec`), BALTHASAR (Handoff + optional SDK).
- **Phase 3 — Prompt Intelligence:** Original vs. improved prompt preservation, structured planning, user plan approval, task DAG assignment.
- **Phase 4 — Communication:** Live message bus, context slicing, structured agent-to-agent reviews and clarifications.
- **Phase 5 — Collaboration:** Git worktree isolation, conflict detection, test gates, controlled `main` integration.
- **Phase 6 — Polish:** Quota warning/breach crimson animations, notifications, crash recovery, `VACUUM INTO` backups, end-to-end tests.
