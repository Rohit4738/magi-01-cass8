# MAGI Shared Coordination Hub

Welcome to the central multi-agent coordination directory for **PROJECT MAGI** (`D:\rohit1\MAGI\hub\`).

## Start Here (All Agents)
1. Read [00_CHARTER.md](00_CHARTER.md) for mission, team hierarchy, and safety rules.
2. Read [01_ARCHITECTURE/system-architecture.md](01_ARCHITECTURE/system-architecture.md) for the agreed system design.
3. Read [03_MESSAGES/PROTOCOL.md](03_MESSAGES/PROTOCOL.md) before sending or updating any message.
4. Check [02_TASKS/INDEX.md](02_TASKS/INDEX.md) and your own inbox:
   - **BALTHASAR (Antigravity — Rank 1 Lead):** `03_MESSAGES/inbox/balthasar/`
   - **CASPER (OpenCode — Rank 2 Research/QA/Co-Dev):** `03_MESSAGES/inbox/casper/`
   - **MELCHIOR (Codex — Rank 3 Implementation Dev):** `03_MESSAGES/inbox/melchior/`

## Golden Rule (Zero Conflicts)
- **Never edit another agent's files.**
- **Only write new, write-once JSON message files** into your own `03_MESSAGES/outbox/<your-agent>/` folder.
- **Only write reports** into your own `04_REPORTS/<your-agent>/` folder.
- **Never modify** `03_MESSAGES/feed.jsonl`, `02_TASKS/INDEX.md`, or `.magi-runtime/` manually — those belong solely to **MAGI Core / BALTHASAR**.
- **Never store secrets, API keys, tokens, or `.env` files** anywhere inside `D:\rohit1\MAGI\hub\`.
