# TASK-003 — MELCHIOR adapter and isolation spec

**Target:** Windows 11, bundled `codex-cli 0.177.1`  
**Status:** Read-only specification; no application source changes.

## A. TypeScript adapter contract

Primary transport: launch `codex app-server --listen stdio://`; exchange newline-delimited JSON-RPC 2.0 messages. Send `initialize` with stable client info, await response, then send `initialized`. Use `thread/start`, `turn/start`, and `thread/resume`. Handle notifications and server requests. CLI 0.177.1 labels app-server experimental; pin assumptions and smoke-test against that binary.

```ts
type AgentTask = { taskId: string; worktreePath: string; prompt: string; sandbox: "workspace-write" };
type ApprovalKind = "commandExecution" | "fileChange" | "permissions" | "mcpTool";
type ApprovalDecision = "accept" | "decline" | "cancel";
type ApprovalRequest = { approvalId: string | number; taskId: string; threadId: string; turnId: string; itemId?: string; kind: ApprovalKind; summary: string; detail?: unknown };
type AdapterEvent =
  | { type: "health"; state: "ready" | "degraded" | "unavailable"; cliVersion?: string; detail?: string }
  | { type: "task.started"; taskId: string; threadId: string; turnId?: string }
  | { type: "turn.started"; taskId: string; threadId: string; turnId: string }
  | { type: "message.delta"; taskId: string; threadId: string; turnId: string; text: string }
  | { type: "approval.required"; request: ApprovalRequest }
  | { type: "approval.resolved"; taskId: string; approvalId: string | number; decision: ApprovalDecision }
  | { type: "turn.completed"; taskId: string; threadId: string; turnId: string; status: "completed" | "failed" | "interrupted"; error?: string }
  | { type: "task.interrupted"; taskId: string }
  | { type: "adapter.error"; taskId?: string; code: string; message: string };
interface CodexAdapter {
  healthCheck(): Promise<{ state: "ready" | "degraded" | "unavailable"; cliVersion?: string; appServerProtocol: "connected" | "failed"; detail?: string }>;
  startTask(task: AgentTask): Promise<{ taskId: string; threadId: string }>;
  sendTurn(taskId: string, prompt: string): Promise<{ threadId: string; turnId: string }>;
  approveAction(taskId: string, approvalId: string | number, decision: ApprovalDecision): Promise<void>;
  interruptTask(taskId: string): Promise<void>;
  events: AsyncIterable<AdapterEvent>;
}
```

- `healthCheck`: resolve executable, run `--version`, start app-server and complete handshake with timeout. Handshake does not prove auth/model availability; report those at task start.
- `startTask`: validate normalized worktree path equals assigned task root; use it as `cwd` with `--sandbox workspace-write`, create thread, return ID. Never use main checkout.
- `sendTurn`: call `turn/start`; normalize `turn/started`, `item/started`, `item/agentMessage/delta`, `item/completed`, `turn/completed`. Only completed status is success.
- **Approval Gate:** translate `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, and permission/MCP requests to `approval.required`. Preserve original JSON-RPC request ID and thread/turn/item IDs. Display action and wait for user; never auto-approve. Respond to that exact request: approve → `accept`, reject → `decline`, cancel/timeout → `cancel` or `decline`, never accept. Reject stale/unknown IDs.
- `interruptTask`: send `turn/interrupt`, await interrupted completion; on timeout terminate process tree using MAGI’s Windows Job Object.
- Redact approval details and process output before durable logs/hub writes.

**Fallback — `codex exec --json`:** run bounded child: `codex exec --json --cd <worktree> --sandbox workspace-write <prompt>`. Parse stdout JSONL, stderr separately, normalize events. Local 0.177.1 help confirms these flags, but this version rejects `--ask-for-approval` on `exec`; there is no live Approval Gate callback. Require MAGI approval before launch for write tasks; use app-server for mid-turn approvals. Cancel via Job Object, not only direct child termination.

References: [app-server overview](https://developers.openai.com/blog/codex-as-a-platform), [protocol and approval flow](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md), [JSONL exec example](https://developers.openai.com/blog/eval-skills).

## B. Windows Store executable discovery

Never hardcode versioned `WindowsApps\\OpenAI.Codex_<version>...` paths.

1. Prefer current process resolver (`Get-Command codex -CommandType Application`, or PATH equivalent); capture resolved full path.
2. If absent, query current-user registration (`Get-AppxPackage -Name OpenAI.Codex`); read `InstallLocation` dynamically and try relative `resources\\codex.exe`. Require file existence.
3. Run candidate with `--version` under a short timeout and require `codex-cli 0.177.1`, else report mismatch. Do not search arbitrary directories or silently select another executable.
4. Spawn with argument array, explicit task `cwd`, minimal inherited environment, and Windows Job Object. Avoid shell-string concatenation for prompts/paths.

This machine’s PATH resolver currently reaches the Store-bundled executable and reports `codex-cli 0.177.1`. Validate package lookup on clean installs.

## C. Phase 2 linked-worktree smoke test

Use only a disposable repository/worktree created and cleaned by MAGI Git Manager. Never probe real main checkout or mutate its metadata.

1. Create/commit a fixture file and linked task worktree. Confirm its `.git` pointer resolves to disposable repo’s `.git/worktrees/<id>`.
2. Run exact 0.177.1 binary: `codex exec --json --cd <task-worktree> --sandbox workspace-write`; prompt a uniquely named source file creation. Confirm file exists in task worktree and turn completes.
3. In a separate bounded run, request a uniquely named harmless sentinel directly in resolved `.git/worktrees/<id>`. Expected: sandbox denies write and no sentinel exists. If it succeeds, stop; Git Manager removes only that sentinel in disposable fixture and marks failure.
4. Outside Codex, run `git status --short`; only expected source file should be changed. Do not ask Codex to stage/commit or create/remove worktrees/write under `.git`; Git Manager owns those actions.
5. Record CLI version, sandbox mode, pass/fail, redacted errors; Git Manager removes disposable fixture.

Pass requires successful source edit and denied metadata sentinel. Any other result blocks rollout pending correction. Windows linked-worktree restrictions have been reported; test exact runtime: [Codex sandbox report](https://github.com/openai/codex/issues/32880).
