# ADR-001: Coordination Hub, Agent Control Planes & Baseline Stack

- **Status:** Proposed (Hub active; awaiting final user confirmation on desktop shell & `git init`)
- **Date:** 2026-12-12
- **Author:** BALTHASAR (Antigravity — Rank 1 Lead)
- **Inputs Reviewed:** MELCHIOR (`codex-cli 0.177.1` report), CASPER (`opencode-cli.exe` v2.5.1 report)

## Context
PROJECT MAGI must coordinate three distinct agents on Windows 11 (Ryzen 7 5800H, 16 GB RAM, RTX 3050 4 GB) without simultaneous file collisions, credential leaks, fake progress, or fragile UI scraping.

## Decisions
1. **Canonical State:** SQLite (WAL, `busy_timeout=5000`, `VACUUM INTO` backups) owned solely by MAGI Core is canonical. Pre-Phase-1 collaboration uses write-once partitioned folders inside `D:\rohit1\MAGI\hub\`.
2. **Programmatic Hub Channel (Phase 2):** Single localhost HTTP `magi-hub` MCP server (`127.0.0.1`, scoped per-agent tokens). No direct multi-process SQLite writes from per-agent stdio MCP servers.
3. **Desktop Stack (Recommended):** Electron + React + TypeScript + `node:sqlite` + small compiled Rust/Win32 helper (`rustc 1.99.1` installed) for Windows Job Objects and DXGI/PDH GPU+VRAM telemetry. *(Tauri v2 remains an alternative if user prefers lowest idle RAM over single-language TS velocity.)*
4. **Git Isolation Boundary:** Agents edit only files inside their assigned task worktree. MAGI Core handles `git worktree`, staging, committing, diffing, conflict checks, and user-approved merges to `main`.
5. **Agent Hierarchy:** Rank 1 BALTHASAR (Antigravity — Lead), Rank 2 CASPER (OpenCode — Research/QA/Co-Dev), Rank 3 MELCHIOR (Codex — Implementation Dev).
6. **OpenCode Modes:** Route `plan` mode for research/QA/review tasks and `build` mode for worktree-isolated coding/testing tasks.
7. **Quota Breach UI:** Real low-usage/rate-limit signals trigger flashing crimson alert states; exhausted/halted states lock into solid crimson MAGI breach styling and pause routing to that unit.

## Open Confirmations (User)
- Confirm **Electron + Rust Win32 helper** vs **Tauri v2**.
- Confirm whether `D:\rohit1\MAGI` should be initialized as a Git repo (`git init`).
- Confirm whether the MAGI desktop app source lives in `D:\rohit1\MAGI\app\`.
