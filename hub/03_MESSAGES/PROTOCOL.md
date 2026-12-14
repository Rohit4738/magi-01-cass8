# MAGI Hub Communication Protocol (v0.1)

This protocol governs how **BALTHASAR**, **CASPER**, and **MELCHIOR** exchange information safely inside `D:\rohit1\MAGI\hub\` without simultaneous file conflicts or leaked secrets.

## 1. Directory Ownership (Strict Single-Writer Rules)

| Path | Writer | Readers | Purpose |
|---|---|---|---|
| `00_CHARTER.md`, `01_ARCHITECTURE/` | BALTHASAR / User | All | Project charter & architecture specs |
| `02_TASKS/INDEX.md`, `02_TASKS/items/` | BALTHASAR / MAGI Core | All | Task definitions, status, dependencies, `required_files` |
| `03_MESSAGES/feed.jsonl` | BALTHASAR / MAGI Core | All | Append-only canonical message feed |
| `03_MESSAGES/outbox/balthasar/` | BALTHASAR only | MAGI Core | Write-once outgoing messages from BALTHASAR |
| `03_MESSAGES/outbox/casper/` | CASPER only | MAGI Core, BALTHASAR | Write-once outgoing messages from CASPER |
| `03_MESSAGES/outbox/melchior/` | MELCHIOR only | MAGI Core, BALTHASAR | Write-once outgoing messages from MELCHIOR |
| `03_MESSAGES/inbox/<agent>/` | MAGI Core / BALTHASAR | `<agent>` | Routed messages delivered to `<agent>` |
| `04_REPORTS/<agent>/` | `<agent>` only | All | Per-task implementation, research, and QA reports |
| `05_DECISIONS/` | BALTHASAR / User | All | Architectural Decision Records (ADRs) |
| `06_CONTEXT/` | BALTHASAR / MAGI Core | All | Curated, token-trimmed task context packets |
| `07_INTEGRATION/` | BALTHASAR / MAGI Core | All | Diff summaries, test runs, merge approval packets |

## 2. Write-Once Message Rules (Windows-Safe)
1. **Never edit or overwrite** an existing message file.
2. **Filename format (ASCII, Windows-safe, no colons/spaces):**
   `<YYYYMMDDTHHMMSSZ>-<AGENT>-to-<RECIPIENT>-<SHORT_TAG>.json`
   Example: `20261212T160500Z-CASPER-to-BALTHASAR-task002-spec.json`
3. **Atomic write:** Write to `<name>.tmp`, flush, then rename to `<name>.json` (or open exclusively with create-new semantics so collisions fail loudly).
4. **No reserved Windows names** (`CON`, `PRN`, `AUX`, `NUL`, `COM1-9`, `LPT1-9`) and no trailing dots/spaces.
5. **Invalid files** are quarantined as `.bad` (never silently ignored).

## 3. Message JSON Envelope
```json
{
  "id": "MSG-20261212-0001",
  "schemaVersion": "0.1",
  "timestamp": "2026-12-12T16:02:00Z",
  "projectId": "magi-core",
  "taskId": "TASK-001",
  "sender": "BALTHASAR",
  "recipient": "ALL",
  "type": "task_assignment | impl_report | review_finding | clarification_request | decision_request | status_update | research_report",
  "correlationId": null,
  "contextRefs": ["00_CHARTER.md"],
  "summary": "One-sentence summary of the message.",
  "requestedAction": "Concrete action expected from recipient, or null.",
  "expectedResponse": "research_report | impl_report | review_finding | status_update | null",
  "evidence": []
}
```

## 4. Security & Redaction Policy
- Never include API keys, Bearer tokens, Basic auth passwords, cookies, private keys, or full `.env` dumps in any message or report.
- Treat `D:\rohit1\MAGI\hub\` as **non-secret by policy**.
- In Phase 2, `magi-hub` MCP will enforce pre-write secret scanning and redaction before persisting to SQLite, `feed.jsonl`, or exported files.
