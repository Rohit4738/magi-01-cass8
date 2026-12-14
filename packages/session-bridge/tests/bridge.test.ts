import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type { AgentTask, AdapterEvent as CodexEvent, ApprovalDecision, TaskStarted, TurnStarted } from "../../codex-adapter/src/index.ts";
import type { AdapterEvent as OpenCodeEvent, PermissionDecision, SessionOptions } from "../../opencode-adapter/src/index.ts";
import type { TaskDefinition } from "../../orchestrator/src/index.ts";
import type { IntegrateApprovedBranchOptions, IntegrationResult } from "../../git-integrator/src/index.ts";
import { createSessionBridge } from "../src/index.ts";
import type { BridgeApprovalRequest, BridgeEvent, ExecutionStateChange, SessionBridgeOptions } from "../src/index.ts";

const task = (id: string): TaskDefinition => ({ id, title: id, dependencies: [], requiredFiles: [`src/${id.toLowerCase()}.ts`] });

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

class FakeCodex {
  readonly listeners = new Set<(event: CodexEvent) => void>();
  readonly calls: Array<Record<string, unknown>> = [];
  readonly replies: Array<{ taskId: string; approvalId: string | number; decision: ApprovalDecision }> = [];
  readonly interrupts: string[] = [];
  autoEvent: "complete" | "fail" | null = null;

  onEvent(listener: (event: CodexEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(event: CodexEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  async startTask(input: AgentTask): Promise<TaskStarted> {
    this.calls.push({ kind: "start", ...input });
    return { taskId: input.taskId, threadId: "thread" };
  }

  async sendTurn(taskId: string, prompt: string): Promise<TurnStarted> {
    this.calls.push({ kind: "turn", taskId, prompt });
    if (this.autoEvent !== null) {
      const status = this.autoEvent === "complete" ? "completed" : "failed";
      setImmediate(() => this.emit({ type: "turn.completed", taskId, threadId: "thread", turnId: "turn", status }));
    }
    return { taskId, threadId: "thread", turnId: "turn" };
  }

  async approveAction(taskId: string, approvalId: string | number, decision: ApprovalDecision): Promise<void> {
    this.replies.push({ taskId, approvalId, decision });
  }

  async interruptTask(taskId: string): Promise<void> {
    this.interrupts.push(taskId);
    this.emit({ type: "task.interrupted", taskId });
  }
}

class FakeOpenCodeClient {
  readonly sessions: Array<{ mode: string; title: string | undefined }> = [];

  async openSession(options: SessionOptions): Promise<string> {
    this.sessions.push({ mode: options.mode, title: options.title });
    return `ses-${this.sessions.length}`;
  }
}

class FakeOpenCodeAdapter {
  readonly listeners = new Set<(event: OpenCodeEvent) => void>();
  readonly calls: Array<{ kind: string; sessionId: string }> = [];
  readonly prompts: Array<{ sessionId: string; text: string }> = [];
  readonly replies: Array<{ requestId: string; decision: PermissionDecision }> = [];
  readonly interrupts: string[] = [];
  autoEvent: "succeeded" | "failed" | null = null;

  onEvent(listener: (event: OpenCodeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  emit(event: OpenCodeEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  async connect(sessionId: string): Promise<void> {
    this.calls.push({ kind: "connect", sessionId });
  }

  async sendPrompt(sessionId: string, text: string): Promise<void> {
    this.prompts.push({ sessionId, text });
    if (this.autoEvent !== null) {
      const status = this.autoEvent;
      setImmediate(() => this.emit({ type: "execution", sessionId, status }));
    }
  }

  async interrupt(sessionId: string): Promise<boolean> {
    this.interrupts.push(sessionId);
    this.emit({ type: "execution", sessionId, status: "interrupted", reason: "stopped" });
    return true;
  }

  async resolvePermission(requestId: string, decision: PermissionDecision): Promise<void> {
    this.replies.push({ requestId, decision });
  }

  close(): void {}
}

class FakeIntegrator {
  readonly calls: IntegrateApprovedBranchOptions[] = [];

  async integrateApprovedBranch(options: IntegrateApprovedBranchOptions): Promise<IntegrationResult> {
    this.calls.push(options);
    return {
      sourceBranch: options.sourceBranch, targetBranch: options.targetBranch, approvalId: options.approvalId,
      preMergeSha: "aaa", mergeSha: "bbb", rollbackRef: "refs/magi/rollback/test", rollbackSha: "aaa",
      verification: { ran: false, exitCode: 0 },
    };
  }
}

function setup(overrides: Partial<SessionBridgeOptions> = {}) {
  const codex = new FakeCodex();
  const client = new FakeOpenCodeClient();
  const opencodeAdapter = new FakeOpenCodeAdapter();
  const integrator = new FakeIntegrator();
  const states: ExecutionStateChange[] = [];
  const approvals: BridgeApprovalRequest[] = [];
  const events: BridgeEvent[] = [];
  const bridge = createSessionBridge({
    codex, opencode: { client, adapter: opencodeAdapter }, gitIntegrator: integrator,
    repoRoot: "D:\\repo", worktreeRoot: "D:\\repo\\.worktrees", prepareWorktree: () => {},
    onExecutionStateChange: (change) => { states.push(change); },
    onApprovalRequired: (request) => { approvals.push(request); },
    onEvent: (event) => { events.push(event); },
    ...overrides,
  });
  return { codex, client, opencodeAdapter, integrator, states, approvals, events, bridge };
}

test("isExecuting is true only while a real Codex turn is in flight", async () => {
  const ctx = setup();
  ctx.codex.autoEvent = "complete";
  assert.deepEqual(ctx.bridge.getExecutionStates(), { MELCHIOR: false, CASPER: false, BALTHASAR: false });

  const result = await ctx.bridge.run({ agent: "MELCHIOR", mode: "build", task: task("TASK-A"), signal: new AbortController().signal });

  assert.deepEqual(ctx.states, [
    { agent: "MELCHIOR", isExecuting: true },
    { agent: "MELCHIOR", isExecuting: false },
  ]);
  assert.deepEqual(ctx.bridge.getExecutionStates(), { MELCHIOR: false, CASPER: false, BALTHASAR: false });
  assert.match(result.summary, /TASK-A MELCHIOR build run completed/);
  assert.equal(ctx.events.some((event) => event.type === "adapter" && event.agent === "MELCHIOR"), true);
});

test("failed execution and explicit cancellation both clear isExecuting", async () => {
  const failed = setup();
  failed.opencodeAdapter.autoEvent = "failed";
  await assert.rejects(
    failed.bridge.run({ agent: "CASPER", mode: "plan", task: task("TASK-B"), signal: new AbortController().signal }),
    /execution failed/,
  );
  assert.deepEqual(failed.states, [
    { agent: "CASPER", isExecuting: true },
    { agent: "CASPER", isExecuting: false },
  ]);

  const cancelled = setup();
  const running = cancelled.bridge.run({ agent: "MELCHIOR", mode: "build", task: task("TASK-C"), signal: new AbortController().signal });
  await waitFor(() => cancelled.bridge.getExecutionStates().MELCHIOR);
  await cancelled.bridge.cancelTask("TASK-C");
  await assert.rejects(running, /cancelled/);
  assert.equal(cancelled.bridge.getExecutionStates().MELCHIOR, false);
  assert.deepEqual(cancelled.codex.interrupts, ["TASK-C"]);
});

test("MELCHIOR uses an isolated worktree; CASPER uses plan/build opencode sessions", async () => {
  const ctx = setup();
  const runs = [
    ctx.bridge.run({ agent: "MELCHIOR", mode: "build", task: task("TASK-A"), signal: new AbortController().signal }),
    ctx.bridge.run({
      agent: "CASPER", mode: "plan", task: task("TASK-B"), signal: new AbortController().signal,
      reviewFindings: [{ id: "F-1", summary: "Null check missing", severity: "blocker" }],
    }),
    ctx.bridge.run({ agent: "CASPER", mode: "build", task: task("TASK-C"), signal: new AbortController().signal }),
  ];
  await waitFor(() => ctx.codex.calls.some((call) => call.kind === "start") && ctx.client.sessions.length === 2);
  ctx.codex.emit({ type: "turn.completed", taskId: "TASK-A", threadId: "thread", turnId: "turn", status: "completed" });
  ctx.opencodeAdapter.emit({ type: "execution", sessionId: "ses-1", status: "succeeded" });
  ctx.opencodeAdapter.emit({ type: "execution", sessionId: "ses-2", status: "succeeded" });
  await Promise.all(runs);

  assert.equal(ctx.codex.calls.filter((call) => call.kind === "start").length, 1);
  assert.equal(ctx.codex.calls.find((call) => call.kind === "start")?.worktreePath, join("D:\\repo\\.worktrees", "TASK-A"));
  assert.deepEqual(ctx.client.sessions.map((session) => session.mode), ["plan", "build"]);
  assert.match(String(ctx.opencodeAdapter.prompts[0]?.text), /F-1/);
  assert.equal(ctx.bridge.getExecutionStates().CASPER, false);
});

test("approvals are surfaced and only explicit decisions reply or permit integration", async () => {
  const ctx = setup();
  const running = ctx.bridge.run({ agent: "MELCHIOR", mode: "build", task: task("TASK-A"), signal: new AbortController().signal });
  await waitFor(() => ctx.codex.calls.some((call) => call.kind === "turn"));
  ctx.codex.emit({
    type: "approval.required",
    request: { approvalId: 77, taskId: "TASK-A", threadId: "thread", turnId: "turn", kind: "commandExecution", summary: "Run tests" },
  });

  assert.equal(ctx.approvals.length, 1);
  assert.equal(ctx.approvals[0]?.rawApprovalId, 77);
  assert.equal(ctx.codex.replies.length, 0);
  const approvalId = ctx.approvals[0]?.approvalId ?? "";
  await assert.rejects(ctx.bridge.resolveApproval("missing", "accept"), /Unknown or resolved/);
  await ctx.bridge.resolveApproval(approvalId, "accept");
  assert.deepEqual(ctx.codex.replies, [{ taskId: "TASK-A", approvalId: 77, decision: "accept" }]);
  ctx.codex.emit({ type: "turn.completed", taskId: "TASK-A", threadId: "thread", turnId: "turn", status: "completed" });
  await running;

  await assert.rejects(ctx.bridge.integrateApproved({ taskId: "TASK-A", approvalId: "user-approval" }), /not explicitly approved/);
  ctx.bridge.approveIntegration("TASK-A", "user-approval");
  const result = await ctx.bridge.integrateApproved({ taskId: "TASK-A", approvalId: "user-approval" });
  assert.equal(result.approvalId, "user-approval");
  assert.equal(ctx.integrator.calls[0]?.sourceBranch, "melchior/TASK-A");

  const permission = setup();
  const review = permission.bridge.run({ agent: "CASPER", mode: "plan", task: task("TASK-B"), signal: new AbortController().signal });
  await waitFor(() => permission.client.sessions.length === 1);
  permission.opencodeAdapter.emit({ type: "permission.asked", sessionId: "ses-1", requestId: "perm-1", action: "bash", resources: ["cmd"] });
  assert.equal(permission.opencodeAdapter.replies.length, 0);
  await permission.bridge.resolveApproval(permission.approvals[0]?.approvalId ?? "", "once");
  assert.deepEqual(permission.opencodeAdapter.replies, [{ requestId: "perm-1", decision: "once" }]);
  permission.opencodeAdapter.emit({ type: "execution", sessionId: "ses-1", status: "succeeded" });
  await review;
});

test("stopAll cancels in-flight runs, interrupts adapters, and rejects pending approvals", async () => {
  const ctx = setup();
  const melchior = ctx.bridge.run({ agent: "MELCHIOR", mode: "build", task: task("TASK-A"), signal: new AbortController().signal });
  const casper = ctx.bridge.run({ agent: "CASPER", mode: "plan", task: task("TASK-B"), signal: new AbortController().signal });
  await waitFor(() => ctx.codex.calls.some((call) => call.kind === "turn") && ctx.client.sessions.length === 1);
  ctx.codex.emit({
    type: "approval.required",
    request: { approvalId: 1, taskId: "TASK-A", threadId: "thread", turnId: "turn", kind: "fileChange", summary: "Edit files" },
  });
  ctx.opencodeAdapter.emit({ type: "permission.asked", sessionId: "ses-1", requestId: "perm-1", action: "edit", resources: [] });
  await waitFor(() => ctx.approvals.length === 2);
  assert.deepEqual(ctx.bridge.getExecutionStates(), { MELCHIOR: true, CASPER: true, BALTHASAR: false });

  await ctx.bridge.stopAll();
  await assert.rejects(melchior, /cancelled/);
  await assert.rejects(casper, /cancelled/);
  assert.deepEqual(ctx.bridge.getExecutionStates(), { MELCHIOR: false, CASPER: false, BALTHASAR: false });
  assert.deepEqual(ctx.codex.interrupts, ["TASK-A"]);
  assert.deepEqual(ctx.opencodeAdapter.interrupts, ["ses-1"]);
  assert.deepEqual(ctx.codex.replies.map((reply) => reply.decision), ["cancel"]);
  assert.deepEqual(ctx.opencodeAdapter.replies.map((reply) => reply.decision), ["reject"]);
  assert.equal(ctx.bridge.listPendingApprovals().length, 0);
});
