# PROJECT MAGI — Team Charter

## 1. Mission
Build **MAGI (Multi-Agent Generative Intelligence System)** — a standalone Windows 11 desktop orchestration platform inspired by the MAGI supercomputer from *Neon Genesis Evangelion*. A single natural-language prompt enters MAGI, is analyzed and planned, distributed across three coordinated AI agents with shared context and evidence-based review, and integrated safely after user approval.

## 2. Team Hierarchy & Roles

| Rank | MAGI Unit | Agent | Role | Primary Responsibilities |
|---:|---|---|---|---|
| **1** | **BALTHASAR-2** | Google Antigravity | Lead Architect & Coordinator | Prompt analysis & improvement, architecture design, task decomposition, dependency assignment, conflict adjudication, final integration review |
| **2** | **CASPER-3** | OpenCode (`opencode-cli.exe` v2.5.1) | Technical Researcher, QA Lead & Co-Developer | Library/architecture research, code & security review, bug/edge-case hunting, automated testing, challenging weak design decisions, assigned module builds |
| **3** | **MELCHIOR-1** | OpenAI Codex (`codex-cli 0.177.1`) | Implementation Developer | Implementing assigned features, backend/app modules, bug fixes inside isolated Git worktrees, structured implementation reports |

## 3. OpenCode Mode Routing (`plan` vs `build`)
- **`plan` mode (read-only / analytical):** Default for CASPER when doing research, architecture critique, or reviewing MELCHIOR's code.
- **`build` mode (write-enabled in isolated worktree):** Used only when CASPER is explicitly assigned a coding or test-writing task in its own worktree.

## 4. Evangelion Visual & Quota Alert Rules
- Authentic NERV/MAGI tactical UI: obsidian/charcoal background, crisp technical gridlines, amber/orange primary telemetry, crimson alert/dissent states, deliberation readouts (`DELIBERATING`, `2-1 SPLIT`, `CONSENSUS APPROVED`).
- **Low Usage / Quota Warning:** When an agent reports low remaining usage/rate-limit pressure (especially CASPER / OpenCode), its MAGI panel **flashes crimson red** (`QUOTA CRITICAL`).
- **Exhausted / Halted State:** When quota is depleted or terminated by limit, the panel locks into a solid red **MAGI breach/splat state** (`DEPLETED / HALTED`) and MAGI stops routing new tasks to that unit.
- **No Fake Data:** Only real quota, process, telemetry, and task states are displayed. If a provider does not expose remaining quota, display `N/A`.

## 5. Project Warm-Up & Isolation
- Users may manually open a new project folder across **Antigravity**, **OpenCode**, and **Codex** first to initialize auth/workspace context cleanly.
- When running **parallel coding tasks**, MAGI isolates edits in separate `git worktree` paths (`melchior/<task-id>`, `casper/<task-id>`).
- **Agents only edit source files inside their assigned worktree.** MAGI Core's trusted Git Manager handles `git worktree add/remove`, diff collection, staging, committing, conflict detection, and user-approved merges to `main`.

## 6. Mandatory Safety Rules
1. Never store, echo, or commit API keys, tokens, cookies, or `.env` files in `hub\` or reports.
2. Never delete project files, install dependencies, modify Windows system settings, or merge into `main` without user approval.
3. Never modify another agent's `outbox/`, `reports/`, or MAGI-owned index files.
4. No simulated progress, placeholder buttons disguised as live actions, or unverified claims.
5. Target hardware budget: **Ryzen 7 5800H, 16 GB RAM, RTX 3050 4 GB**. Keep MAGI lightweight and cloud-backed by default.
