import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AdapterEvent as CodexEvent } from "../../codex-adapter/src/index.ts";
import type { AdapterEvent as OpenCodeEvent } from "../../opencode-adapter/src/index.ts";
import type { TaskDefinition } from "../../orchestrator/src/index.ts";
import type { IntegrateApprovedBranchOptions, IntegrationResult } from "../../git-integrator/src/index.ts";
import { createSessionBridge } from "../src/index.ts";
import type { BridgeApprovalRequest, BridgeEvent, ExecutionStateChange, SessionBridgeOptions } from "../src/types.ts";

const task: TaskDefinition = { id: "TASK-027A", title: "Bridge task", dependencies: [], requiredFiles: ["src/bridge.ts"] };

async function waitUntil(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.fail("Timed out waiting for mocked adapter lifecycle event.");
}

test("execution state starts only at a real turn and returns false on successful completion", async () => {
  const base = await mkdtemp(join(tmpdir(), "magi-session-bridge-"));
  let releasePreparation: (() => void) | undefined;
  let preparationStarted = false;
  const changes: ExecutionStateChange[] = [];
  let emitCodex: ((event: CodexEvent) => void) | undefined;
  const options = makeOptions(base, (_taskId, path) => new Promise<void>((resolve) => {
    preparationStarted = true;
    releasePreparation = () => { void mkdir(path, { recursive: true }).then(() => resolve()); };
  }), (change) => changes.push(change), undefined, undefined, (emit) => { emitCodex = emit; });
  const bridge = createSessionBridge(options);
  try {
    const controller = new AbortController();
    const execution = bridge.run({ agent: "MELCHIOR", mode: "build", task, signal: controller.signal });
    await waitUntil(() => preparationStarted);
    assert.deepEqual(bridge.getExecutionStates(), { MELCHIOR: false, CASPER: false, BALTHASAR: false });
    releasePreparation?.();
    await waitUntil(() => bridge.getExecutionStates().MELCHIOR);
    emitCodex?.({ type: "turn.completed", taskId: task.id, threadId: `thread-${task.id}`, turnId: `turn-${task.id}`, status: "completed" });
    const response = await execution;
    assert.match(response.summary, /run completed/);
    assert.deepEqual(changes.map((change) => change.isExecuting), [true, false]);
    assert.deepEqual(bridge.getExecutionStates(), { MELCHIOR: false, CASPER: false, BALTHASAR: false });
  } finally { await bridge.stopAll(); bridge.close(); await rm(base, { recursive: true, force: true }); }
});

test("external BALTHASAR handoff state can be mirrored into the common execution snapshot", () => {
  const changes: ExecutionStateChange[] = [];
  const bridge = createSessionBridge(makeOptions("D:\\magi-test", undefined, (change) => changes.push(change)));
  try {
    bridge.setExecution("BALTHASAR", true);
    assert.equal(bridge.getExecutionStates().BALTHASAR, true);
    bridge.setExecution("BALTHASAR", false);
    assert.deepEqual(changes, [{ agent: "BALTHASAR", isExecuting: true }, { agent: "BALTHASAR", isExecuting: false }]);
  } finally { bridge.close(); }
});

function makeOptions(base: string, prepareWorktree?: SessionBridgeOptions["prepareWorktree"], onExecutionStateChange?: (change: ExecutionStateChange) => void, onApprovalRequired?: (request: BridgeApprovalRequest) => void, onEvent?: (event: BridgeEvent) => void, onCodex?: (emit: (event: CodexEvent) => void) => void, onOpenCode?: (emit: (event: OpenCodeEvent) => void) => void) {
  let codexListener: ((event: CodexEvent) => void) | undefined;
  let openCodeListener: ((event: OpenCodeEvent) => void) | undefined;
  const openedSessions: Array<{ mode: "plan" | "build"; title?: string; directory?: string }> = [];
  const sentPrompts: Array<{ sessionId: string; prompt: string }> = [];
  const emitCodex = (event: CodexEvent) => codexListener?.(event);
  const emitOpenCode = (event: OpenCodeEvent) => openCodeListener?.(event);
  onCodex?.(emitCodex);
  onOpenCode?.(emitOpenCode);
  const codex: SessionBridgeOptions["codex"] = {
    async startTask(input) { return { taskId: input.taskId, threadId: `thread-${input.taskId}` }; },
    async sendTurn(taskId) { emitCodex({ type: "turn.started", taskId, threadId: `thread-${taskId}`, turnId: `turn-${taskId}` }); return { taskId, threadId: `thread-${taskId}`, turnId: `turn-${taskId}` }; },
    async approveAction(taskId, approvalId, decision) { onEvent?.({ type: "bridge.error", message: `approved:${taskId}:${approvalId}:${decision}` }); },
    async interruptTask(taskId) { emitCodex({ type: "turn.completed", taskId, threadId: `thread-${taskId}`, turnId: `turn-${taskId}`, status: "interrupted" }); },
    onEvent(listener) { codexListener = listener; return () => { codexListener = undefined; }; },
  };
  const client: SessionBridgeOptions["opencode"]["client"] = { async openSession(input) { openedSessions.push(input); return `oc-session-${openedSessions.length}`; } };
  const adapter: SessionBridgeOptions["opencode"]["adapter"] = {
    onEvent(listener) { openCodeListener = listener; return () => { openCodeListener = undefined; }; },
    async connect() {},
    async sendPrompt(sessionId, prompt) { sentPrompts.push({ sessionId, prompt }); },
    async interrupt(sessionId) { emitOpenCode({ type: "execution", sessionId, status: "interrupted" }); return true; },
    async resolvePermission() {},
    close() {},
  };
  return {
    openedSessions, sentPrompts,
    codex, opencode: { client, adapter },
    gitIntegrator: { async integrateApprovedBranch(_input: IntegrateApprovedBranchOptions): Promise<IntegrationResult> { throw new Error("unexpected integration"); } },
    repoRoot: join(base, "repo"), worktreeRoot: join(base, "worktrees"),
    prepareWorktree: prepareWorktree ?? (async (_taskId, worktreePath) => { await mkdir(worktreePath, { recursive: true }); }),
    ...(onExecutionStateChange ? { onExecutionStateChange } : {}),
    ...(onApprovalRequired ? { onApprovalRequired } : {}),
    ...(onEvent ? { onEvent } : {}),
  } satisfies SessionBridgeOptions & { openedSessions: typeof openedSessions; sentPrompts: typeof sentPrompts };
}

test("CASPER plan/build modes route through OpenCode and attach the isolated worktree", async () => {
  const base = await mkdtemp(join(tmpdir(), "magi-session-bridge-"));
  await mkdir(join(base, "worktrees", task.id), { recursive: true });
  const modes: string[] = [];
  const prompts: string[] = [];
  const approvals: BridgeApprovalRequest[] = [];
  const resolvedPermissions: string[] = [];
  const bridgeEvents: BridgeEvent[] = [];
  let openEmit: ((event: OpenCodeEvent) => void) | undefined;
  const options = makeOptions(base, undefined, undefined, (request) => approvals.push(request), (event) => bridgeEvents.push(event), undefined, (emit) => { openEmit = emit; });
  options.opencode.adapter.resolvePermission = async (id, decision) => { resolvedPermissions.push(`${id}:${decision}`); };
  const bridge = createSessionBridge(options);
  try {
    for (const mode of ["plan", "build"] as const) {
      const execution = bridge.run({ agent: "CASPER", mode, task, signal: new AbortController().signal });
      await waitUntil(() => !!openEmit);
      await waitUntil(() => options.openedSessions.length > modes.length);
      modes.push(mode);
      const sessionId = `oc-session-${modes.length}`;
      if (mode === "plan") {
        openEmit?.({ type: "permission.asked", sessionId, requestId: "perm-1", action: "read", resources: ["src/bridge.ts"] });
        await waitUntil(() => approvals.length === 1);
        await bridge.resolveApproval(approvals[0]!.approvalId, "once");
      }
      openEmit?.({ type: "text.delta", sessionId, messageId: `m-${mode}`, ordinal: 0, text: mode === "plan" ? JSON.stringify({ summary: "review ok", approved: true, findings: [], evidence: [{ kind: "test_pass", ref: "tests", summary: "passed" }] }) : "implementation" });
      openEmit?.({ type: "execution", sessionId, status: "started" });
      openEmit?.({ type: "execution", sessionId, status: "succeeded" });
      const response = await execution;
      prompts.push(response.summary);
    }
    assert.deepEqual(modes, ["plan", "build"]);
    assert.deepEqual(options.openedSessions.map((session) => session.mode), ["plan", "build"]);
    assert.ok(options.openedSessions.every((session) => session.directory === join(base, "worktrees", task.id)));
    assert.match(options.sentPrompts[0]!.prompt, /^Review/);
    assert.match(options.sentPrompts[1]!.prompt, /^Implement/);
    assert.match(prompts[0]!, /review ok/);
    assert.match(prompts[1]!, /implementation/);
    assert.deepEqual(resolvedPermissions, ["perm-1:once"]);
    assert.ok(bridgeEvents.some((event) => event.type === "approval.required"));
  } finally { await bridge.stopAll(); bridge.close(); await rm(base, { recursive: true, force: true }); }
});

test("adapter approval is forwarded without authorizing main integration; explicit gate ID is required", async () => {
  const base = await mkdtemp(join(tmpdir(), "magi-session-bridge-"));
  const states: ExecutionStateChange[] = [];
  const approvals: BridgeApprovalRequest[] = [];
  const events: BridgeEvent[] = [];
  let emitCodex: ((event: CodexEvent) => void) | undefined;
  let approvedAction: string | number | undefined;
  let integrationInput: { approvalId: string } | undefined;
  const options = makeOptions(base, undefined, (event) => states.push(event), (request) => approvals.push(request), (event) => events.push(event), (emit) => { emitCodex = emit; });
  options.codex.approveAction = async (_taskId, id) => { approvedAction = id; };
  options.gitIntegrator.integrateApprovedBranch = async (input) => { integrationInput = input; return { sourceBranch: input.sourceBranch, targetBranch: input.targetBranch, approvalId: input.approvalId, preMergeSha: "a", mergeSha: "b", rollbackRef: "refs/magi/rollback/mock", rollbackSha: "a", verification: { ran: false, exitCode: 0 } }; };
  const bridge = createSessionBridge(options);
  try {
    const execution = bridge.run({ agent: "MELCHIOR", mode: "build", task, signal: new AbortController().signal });
    await waitUntil(() => states.some((state) => state.isExecuting));
    emitCodex?.({ type: "approval.required", request: { approvalId: "action-raw-7", taskId: task.id, threadId: "thread", turnId: "turn", kind: "commandExecution", summary: "Run approved command", detail: {} } });
    assert.equal(approvals.length, 1);
    await bridge.resolveApproval(approvals[0]!.approvalId, "accept");
    assert.equal(approvedAction, "action-raw-7");
    await assert.rejects(bridge.integrateApproved({ taskId: task.id, approvalId: approvals[0]!.approvalId }), /not explicitly approved/);
    bridge.approveIntegration(task.id, "main-gate-27");
    await bridge.integrateApproved({ taskId: task.id, approvalId: "main-gate-27" });
    assert.equal(integrationInput?.approvalId, "main-gate-27");
    emitCodex?.({ type: "turn.completed", taskId: task.id, threadId: "thread", turnId: "turn", status: "completed" });
    await execution;
    assert.ok(events.some((event) => event.type === "approval.required"));
    assert.deepEqual(states.map((item) => item.isExecuting), [true, false]);
  } finally { await bridge.stopAll(); bridge.close(); await rm(base, { recursive: true, force: true }); }
});

test("execution state resets to false on adapter error and cancellation; stopAll interrupts active agents", async () => {
  const base = await mkdtemp(join(tmpdir(), "magi-session-bridge-"));
  await mkdir(join(base, "worktrees", task.id), { recursive: true });
  const states: ExecutionStateChange[] = [];
  let emitCodex: ((event: CodexEvent) => void) | undefined;
  let emitOpenCode: ((event: OpenCodeEvent) => void) | undefined;
  const bridge = createSessionBridge(makeOptions(base, undefined, (event) => states.push(event), undefined, undefined, (emit) => { emitCodex = emit; }, (emit) => { emitOpenCode = emit; }));
  try {
    const failedTask = { ...task, id: "TASK-027B" };
    const fail = bridge.run({ agent: "MELCHIOR", mode: "build", task: failedTask, signal: new AbortController().signal });
    await waitUntil(() => states.some((state) => state.agent === "MELCHIOR" && state.isExecuting));
    emitCodex?.({ type: "adapter.error", taskId: failedTask.id, code: "MOCK", message: "mock failure" });
    await assert.rejects(fail, /mock failure/);
    assert.deepEqual(states.filter((state) => state.agent === "MELCHIOR").map((state) => state.isExecuting), [true, false]);

    const cancelTask = { ...task, id: "TASK-027C" };
    const cancel = bridge.run({ agent: "MELCHIOR", mode: "build", task: cancelTask, signal: new AbortController().signal });
    await waitUntil(() => states.filter((state) => state.agent === "MELCHIOR").at(-1)?.isExecuting === true);
    await bridge.cancelTask(cancelTask.id);
    await assert.rejects(cancel, /cancelled/i);

    const stopTask = { ...task, id: "TASK-027D" };
    await mkdir(join(base, "worktrees", stopTask.id), { recursive: true });
    const stop = bridge.run({ agent: "CASPER", mode: "build", task: stopTask, signal: new AbortController().signal });
    await waitUntil(() => states.some((state) => state.agent === "CASPER" && state.isExecuting));
    await bridge.stopAll();
    await assert.rejects(stop, /cancelled/i);
    assert.equal(bridge.getExecutionStates().MELCHIOR, false);
    assert.equal(bridge.getExecutionStates().CASPER, false);
  } finally { await bridge.stopAll(); bridge.close(); await rm(base, { recursive: true, force: true }); }
});
