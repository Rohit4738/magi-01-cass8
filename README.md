# PROJECT MAGI (`magi-01-cass8`)

**Multi-Agent Generative Intelligence System** — a Windows 11 desktop orchestration platform inspired by the MAGI supercomputer from *Neon Genesis Evangelion*, coordinating **BALTHASAR-2 (Google Antigravity)**, **CASPER-3 (OpenCode)**, and **MELCHIOR-1 (OpenAI Codex)**.

## Repository Layout
- `app/` — Electron + React + TypeScript + `node:sqlite` (WAL) desktop command center
- `hub/` — Single-writer partitioned multi-agent coordination hub (charter, ADRs, tasks, write-once messages, reports)
- `packages/codex-adapter/` — TypeScript `CodexAdapter` (`app-server` JSON-RPC + `exec --json` fallback + Store discovery)
- `packages/magi-hub-mcp/` — Localhost HTTP `magi-hub` MCP server *(in progress)*
- `native-helper/` — Zero-dependency Rust Win32 Job Object & PDH/DXGI telemetry helper *(in progress)*

## Quick Start (`app/`)
```powershell
cd D:\rohit1\MAGI\app
pnpm install
pnpm run build
.\node_modules\.bin\electron.cmd .
```

## Contributors
See [CONTRIBUTORS.md](CONTRIBUTORS.md).
