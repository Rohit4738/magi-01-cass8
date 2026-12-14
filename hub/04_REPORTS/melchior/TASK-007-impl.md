# TASK-007 — magi-hub MCP implementation report

Status: Implemented within packages/magi-hub-mcp/. No app/native-helper code, task index, or live hub feed was changed.

## Delivered

- Strict TypeScript package using built-in node:http and node:sqlite; no runtime dependencies added. Node engine is set to >=22.18 for built-in TypeScript stripping in the test runner and node:sqlite.
- Local HTTP Streamable MCP JSON-RPC endpoint at /mcp, bound only to 127.0.0.1; port defaults to ephemeral 0.
- Per-agent bearer tokens are injected at construction, must be unique and at least 24 characters, and are compared in constant time. Tool identity is derived from the token; cross-agent sender/agent/as overrides are rejected.
- Implements hub_get_brief, caller-only/task-filtered hub_read_inbox, schema-validated hub_post_message, caller-folder-only hub_submit_report, and bounded/allow-listed hub_get_context_slice.
- SQLite enables WAL, busy_timeout=5000, and wal_autocheckpoint=1000. Message insertion uses BEGIN IMMEDIATE for serialized monotonic IDs. Message contents are redacted before database/export writes. Write-once outbox/report files use exclusive create; feed.jsonl is atomically replaced from existing lines plus canonical database messages. Existing feed messages are imported on first initialization when the database is empty.
- Path checks reject traversal, absolute paths, reserved Windows components, and symlinks. Report filenames must start with the supplied task ID and end in .md.

## Verification

- Strict typecheck passed: node app\node_modules\typescript\bin\tsc --noEmit -p packages\magi-hub-mcp\tsconfig.json.
- Node tests passed: node --test packages\magi-hub-mcp\tests\*.test.ts — 4 passed, 0 failed.
- Tests use a temporary hub and SQLite file; they cover auth, cross-agent spoof rejection, secret redaction, traversal rejection, all five tool registrations/reads, monotonic message IDs, and feed/outbox/report writes.
- No live server was started against the project hub. Windows firewall/network behavior and integration with Codex/OpenCode MCP clients remain to be verified by MAGI Core.
