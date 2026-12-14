# MAGI Task Index

> Single-writer file owned by **BALTHASAR / MAGI Core**. Do not edit directly.

| ID | Title | Assigned | Mode | Status | Dependencies | Files / Output |
|---|---|---|---|---|---|---|
| `TASK-001` | Initialize `D:\rohit1\MAGI\hub\` coordination hub & baseline docs | BALTHASAR | lead | `Completed` | — | `hub/` |
| `TASK-002` | Specify Win32 Job Object + Telemetry helper & OpenCode quota-signal contract | CASPER | `plan` | `Completed` | `TASK-001` | `04_REPORTS/casper/TASK-002-spec.md` |
| `TASK-003` | Specify Codex `app-server` / `exec` adapter contract & worktree smoke-test plan | MELCHIOR | read-only | `Completed` | `TASK-001` | `04_REPORTS/melchior/TASK-003-spec.md` |
| `TASK-004` | Scaffold MAGI desktop app (`app\`) + SQLite + Hub reader + Binary detector + UI | BALTHASAR | lead | `Completed` | `TASK-002`, `TASK-003` | `app/**` |
| `TASK-005` | Implement & compile Rust Win32 Helper (`native-helper\`) via GNU target | CASPER | `build` | `Assigned` | `TASK-002` | `native-helper/**` |
| `TASK-006` | Implement TypeScript `CodexAdapter` & unit tests (`packages\codex-adapter\`) | MELCHIOR | `build` | `Completed` | `TASK-003` | `packages/codex-adapter/**` |
| `TASK-007` | Implement `magi-hub` local HTTP MCP server & tests (`packages\magi-hub-mcp\`) | MELCHIOR | `build` | `Assigned` | `TASK-004`, `TASK-006` | `packages/magi-hub-mcp/**` |
