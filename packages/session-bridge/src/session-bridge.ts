import { execFile as execFileCallback } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ApprovalDecision, AdapterEvent as CodexAdapterEvent } from "../../codex-adapter/src/index.ts";
import type { AdapterEvent as OpenCodeAdapterEvent, PermissionDecision } from "../../opencode-adapter/src/index.ts";
import type { AgentExecutor, AgentResponse } from "../../orchestrator/src/index.ts";
import type { IntegrateApprovedBranchOptions, IntegrationResult } from "../../git-integrator/src/index.ts";
import type {
  BridgeAgent,
  BridgeApprovalRequest,
  BridgeDecision,
  BridgeEvent,
  ExecutionStateChange,
  IntegrateApprovedInput,
  ResponseContext,
  RunAgent,
  SessionBridge,
  SessionBridgeOptions,
} from "./types.ts";

const execFile = promisify(execFileCallback);
const TASK_ID = /^TASK-[A-Z0-9][A-Z0-9-]{0,39}$/;
const CODEX_DECISIONS = new Set<string>(["accept", "decline", "cancel"]);
const OPENCODE_DECISIONS = new Set<string>(["once", "always", "reject"]);

type RunOutcome = { status: "ok" } | { status: "error" | "cancelled"; error: string };

interface ActiveRun {
  agent: RunAgent;
  taskId: string;
  sessionId: string | undefined;
  worktreePath: string | undefined;
  controller: AbortController;
  transcript: string[];
  outcome: RunOutcome | undefined;
  settle: ((outcome: RunOutcome) => void) | undefined;
  wait: Promise<RunOutcome>;
  abortListener: () => void;
  executing: boolean;
  cancelRequested: boolean;
  cancelPromise?: Promise<void>;
}

interface PendingApproval extends BridgeApprovalRequest {
  rawId: string | number;
}

function assertTaskId(taskId: string): void {
  if (!TASK_ID.test(taskId)) throw new Error(`Invalid task id: ${taskId}`);
}

function throwIfSettled(active: ActiveRun): void {
  const outcome = active.outcome;
  if (outcome !== undefined && outcome.status !== "ok") throw new Error(outcome.error);
}

function promptFor(input: Parameters<AgentExecutor["run"]>[0]): string {
  const base = input.task.description?.trim() || input.task.title;
  if (input.reviewFindings && input.reviewFindings.length > 0) {
    const action = input.mode === "plan" ? "Review" : "Fix";
    return `${action} ${input.task.id}: ${base}\nOutstanding findings:\n${input.reviewFindings.map((finding) => `- ${finding.id} [${finding.severity}] ${finding.summary}`).join("\n")}`;
  }
  if (input.mode === "plan") return `Review ${input.task.id}: ${base}\nReturn structured JSON with summary, approved, findings, and evidence. Only set approved=true when review is complete and no blocking findings remain.`;
  return `Implement ${input.task.id}: ${base}`;
}

function defaultResponse(context: ResponseContext): AgentResponse {
  const output = context.transcript.join("\n").trim();
  const summary = output || `${context.task.id} ${context.agent} ${context.mode} run completed`;
  if (context.mode === "plan") {
    const candidate = output.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const value = parsed as Record<string, unknown>;
        if (typeof value.summary === "string" && typeof value.approved === "boolean" && isReviewFindings(value.findings) && isEvidence(value.evidence)) {
          return value as unknown as AgentResponse;
        }
      }
    } catch { /* Unstructured peer review is deliberately not treated as approval. */ }
    return { summary, approved: false };
  }
  return {
    summary,
    evidence: [{ kind: "file_diff", ref: context.worktreePath ?? context.task.id, summary: "Implementation worktree" }],
  };
}

function isReviewFindings(value: unknown): boolean {
  return Array.isArray(value) && value.every((item) => !!item && typeof item === "object" && typeof item.id === "string" && typeof item.summary === "string" && (item.severity === "blocker" || item.severity === "non_blocker") && (item.resolved === undefined || typeof item.resolved === "boolean"));
}

function isEvidence(value: unknown): boolean {
  const kinds = new Set(["test_pass", "command_exit", "file_diff", "review_finding"]);
  return Array.isArray(value) && value.every((item) => !!item && typeof item === "object" && kinds.has(item.kind) && typeof item.ref === "string" && typeof item.summary === "string" && (item.exitCode === undefined || typeof item.exitCode === "number") && (item.open === undefined || typeof item.open === "boolean"));
}

class LiveSessionBridge implements SessionBridge {
  private readonly options: SessionBridgeOptions;
  private readonly busy = new Map<BridgeAgent, number>();
  private readonly runs = new Map<string, ActiveRun>();
  private readonly sessions = new Map<string, string>();
  private readonly pending = new Map<string, PendingApproval>();
  private readonly integrationApprovals = new Map<string, Set<string>>();
  private readonly offCodex: () => void;
  private readonly offOpenCode: () => void;
  private closed = false;

  constructor(options: SessionBridgeOptions) {
    this.options = options;
    this.offCodex = options.codex.onEvent((event) => this.handleCodexEvent(event));
    this.offOpenCode = options.opencode.adapter.onEvent((event) => this.handleOpenCodeEvent(event));
  }

  getExecutionStates(): Record<BridgeAgent, boolean> {
    return {
      MELCHIOR: (this.busy.get("MELCHIOR") ?? 0) > 0,
      CASPER: (this.busy.get("CASPER") ?? 0) > 0,
      BALTHASAR: (this.busy.get("BALTHASAR") ?? 0) > 0,
    };
  }

  setExecution(agent: "BALTHASAR", isExecuting: boolean): void {
    const before = (this.busy.get(agent) ?? 0) > 0;
    if (before === isExecuting) return;
    this.busy.set(agent, isExecuting ? 1 : 0);
    this.emitChange({ agent, isExecuting });
  }

  private begin(active: ActiveRun): void {
    if (active.executing || active.outcome !== undefined) return;
    active.executing = true;
    const agent = active.agent;
    const next = (this.busy.get(agent) ?? 0) + 1;
    this.busy.set(agent, next);
    if (next === 1) this.emitChange({ agent, isExecuting: true });
  }

  private end(active: ActiveRun): void {
    if (!active.executing) return;
    active.executing = false;
    const agent = active.agent;
    const next = Math.max(0, (this.busy.get(agent) ?? 0) - 1);
    this.busy.set(agent, next);
    if (next === 0) this.emitChange({ agent, isExecuting: false });
  }

  private emitChange(change: ExecutionStateChange): void {
    try { this.options.onExecutionStateChange?.(change); }
    catch (error) { this.emit({ type: "bridge.error", message: error instanceof Error ? error.message : "onExecutionStateChange failed" }); }
  }

  private emit(event: BridgeEvent): void {
    try { this.options.onEvent?.(event); }
    catch { /* UI event listeners must not interrupt agent lifecycle handling. */ }
  }

  async run(input: Parameters<AgentExecutor["run"]>[0]): Promise<AgentResponse> {
    if (this.closed) throw new Error("Session bridge is closed.");
    if (input.agent !== "MELCHIOR" && input.agent !== "CASPER") throw new Error(`Unsupported agent: ${input.agent}`);
    assertTaskId(input.task.id);
    if (input.signal.aborted) throw input.signal.reason ?? new Error("Task signal already aborted.");
    if (this.runs.has(input.task.id)) throw new Error(`Task ${input.task.id} is already executing.`);

    const controller = new AbortController();
    const abortListener = () => { controller.abort(input.signal.reason); void this.cancelTask(input.task.id); };

    let settle: ((outcome: RunOutcome) => void) | undefined;
    const wait = new Promise<RunOutcome>((resolve) => { settle = resolve; });
    const active: ActiveRun = {
      agent: input.agent, taskId: input.task.id, sessionId: undefined, worktreePath: undefined,
      controller, transcript: [], outcome: undefined, settle, wait, abortListener,
      executing: false, cancelRequested: false,
    };
    this.runs.set(input.task.id, active);
    input.signal.addEventListener("abort", abortListener, { once: true });
    if (input.signal.aborted) void this.cancelTask(input.task.id);

    try {
      if (input.agent === "MELCHIOR") {
        const worktreePath = join(this.options.worktreeRoot, input.task.id);
        active.worktreePath = worktreePath;
        await this.prepareWorktree(input.task.id, worktreePath);
        if (controller.signal.aborted) throw controller.signal.reason;
        await this.options.codex.startTask({ taskId: input.task.id, worktreePath });
        if (controller.signal.aborted) {
          await this.options.codex.interruptTask(input.task.id).catch(() => undefined);
          throw controller.signal.reason;
        }
        throwIfSettled(active);
        await this.options.codex.sendTurn(input.task.id, promptFor(input));
        if (controller.signal.aborted) {
          await this.options.codex.interruptTask(input.task.id).catch(() => undefined);
          throw controller.signal.reason;
        }
        throwIfSettled(active);
        this.begin(active);
      } else {
        const worktreePath = join(this.options.worktreeRoot, input.task.id);
        active.worktreePath = worktreePath;
        const sessionId = await this.options.opencode.client.openSession({ mode: input.mode, title: `${input.task.id}:${input.agent}`, directory: worktreePath });
        active.sessionId = sessionId;
        this.sessions.set(sessionId, input.task.id);
        if (controller.signal.aborted) {
          await this.options.opencode.adapter.interrupt(sessionId).catch(() => false);
          throw controller.signal.reason;
        }
        throwIfSettled(active);
        await this.options.opencode.adapter.connect(sessionId);
        if (controller.signal.aborted) {
          await this.options.opencode.adapter.interrupt(sessionId).catch(() => false);
          throw controller.signal.reason;
        }
        throwIfSettled(active);
        await this.options.opencode.adapter.sendPrompt(sessionId, promptFor(input));
        this.begin(active);
      }

      const outcome = active.outcome ?? await active.wait;
      if (outcome.status !== "ok") throw new Error(outcome.error);
      return (this.options.toResponse ?? defaultResponse)({
        agent: active.agent,
        task: input.task,
        mode: input.mode,
        transcript: [...active.transcript],
        worktreePath: active.worktreePath,
        sessionId: active.sessionId,
      });
    } finally {
      this.runs.delete(input.task.id);
      if (active.sessionId !== undefined) this.sessions.delete(active.sessionId);
      input.signal.removeEventListener("abort", abortListener);
      this.end(active);
    }
  }

  private async prepareWorktree(taskId: string, worktreePath: string): Promise<void> {
    if (this.options.prepareWorktree) {
      await this.options.prepareWorktree(taskId, worktreePath);
      return;
    }
    try {
      await access(worktreePath);
    } catch {
      // shortcut: assumes a fresh branch; retrying a previously failed task needs branch reuse.
      await mkdir(this.options.worktreeRoot, { recursive: true });
      await execFile("git", ["-C", this.options.repoRoot, "worktree", "add", "-b", `melchior/${taskId}`, worktreePath]);
    }
  }

  private complete(active: ActiveRun, outcome: RunOutcome): void {
    if (active.outcome !== undefined) return;
    if (active.cancelRequested) outcome = { status: "cancelled", error: `Task ${active.taskId} cancelled.` };
    active.outcome = outcome;
    active.settle?.(outcome);
  }

  private activeFor(taskId: string, agent: RunAgent): ActiveRun | undefined {
    const active = this.runs.get(taskId);
    return active?.agent === agent && active.outcome === undefined ? active : undefined;
  }

  private handleCodexEvent(event: CodexAdapterEvent): void {
    this.emit({ type: "adapter", agent: "MELCHIOR", event });
    if (event.type === "approval.required") {
      const request = event.request;
      if (!this.activeFor(request.taskId, "MELCHIOR")) return;
      this.surfaceApproval({
        source: "codex", agent: "MELCHIOR", taskId: request.taskId, rawId: request.approvalId,
        kind: request.kind, summary: request.summary, detail: request.detail,
      });
      return;
    }
    const active = "taskId" in event && typeof event.taskId === "string" ? this.runs.get(event.taskId) : undefined;
    if (!active || active.agent !== "MELCHIOR") return;
    if (event.type === "message.delta") active.transcript.push(event.text);
    else if (event.type === "turn.started") this.begin(active);
    else if (event.type === "turn.completed") {
      if (event.status === "completed") this.complete(active, { status: "ok" });
      else if (event.status === "interrupted") this.complete(active, { status: "cancelled", error: event.error ?? "Codex turn interrupted." });
      else this.complete(active, { status: "error", error: event.error ?? "Codex turn failed." });
    } else if (event.type === "task.interrupted") this.complete(active, { status: "cancelled", error: "Codex task interrupted." });
    else if (event.type === "adapter.error" && event.taskId === active.taskId) this.complete(active, { status: "error", error: event.message });
  }

  private handleOpenCodeEvent(event: OpenCodeAdapterEvent): void {
    this.emit({ type: "adapter", agent: "CASPER", event });
    if (event.type === "permission.asked") {
      const taskId = this.sessions.get(event.sessionId);
      if (taskId === undefined || !this.activeFor(taskId, "CASPER")) return;
      this.surfaceApproval({
        source: "opencode", agent: "CASPER", taskId, rawId: event.requestId,
        kind: event.action, summary: event.message ?? `Permission requested: ${event.action}`, detail: event.resources,
      });
      return;
    }
    if (event.type === "adapter.error") {
      for (const active of this.runs.values()) {
        if (active.agent === "CASPER") this.complete(active, { status: "error", error: event.message });
      }
      return;
    }
    const taskId = "sessionId" in event ? this.sessions.get(event.sessionId) : undefined;
    if (taskId === undefined) return;
    const active = this.runs.get(taskId);
    if (!active || active.agent !== "CASPER") return;
    if (event.type === "text.delta" || event.type === "reasoning.delta") active.transcript.push(event.text);
    else if (event.type === "execution") {
      if (event.status === "started") this.begin(active);
      else if (event.status === "succeeded") this.complete(active, { status: "ok" });
      else if (event.status === "failed") this.complete(active, { status: "error", error: event.error ?? "opencode execution failed." });
      else if (event.status === "interrupted") this.complete(active, { status: "cancelled", error: event.reason ?? "opencode execution interrupted." });
    }
  }

  private surfaceApproval(input: Omit<BridgeApprovalRequest, "approvalId" | "rawApprovalId"> & { rawId: string | number }): void {
    const approvalId = `${input.source}:${input.taskId}:${String(input.rawId)}`;
    const request: PendingApproval = { ...input, approvalId, rawApprovalId: input.rawId };
    this.pending.set(approvalId, request);
    this.emit({ type: "approval.required", request });
    try {
      this.options.onApprovalRequired?.(request);
    } catch (error) {
      this.emit({ type: "bridge.error", message: error instanceof Error ? error.message : "onApprovalRequired failed" });
    }
  }

  listPendingApprovals(): BridgeApprovalRequest[] {
    return [...this.pending.values()].map(({ rawId: _rawId, ...request }) => request);
  }

  async resolveApproval(approvalId: string, decision: BridgeDecision): Promise<void> {
    const request = this.pending.get(approvalId);
    if (!request) throw new Error(`Unknown or resolved approval ${approvalId}`);
    if (request.source === "codex") {
      if (!CODEX_DECISIONS.has(decision)) throw new Error(`Invalid Codex approval decision: ${decision}`);
      await this.options.codex.approveAction(request.taskId, request.rawId, decision as ApprovalDecision);
    } else {
      if (!OPENCODE_DECISIONS.has(decision)) throw new Error(`Invalid opencode permission decision: ${decision}`);
      await this.options.opencode.adapter.resolvePermission(String(request.rawId), decision as PermissionDecision);
    }
    this.pending.delete(approvalId);
    this.emit({ type: "approval.resolved", approvalId, decision });
  }

  approveIntegration(taskId: string, approvalId: string): void {
    assertTaskId(taskId);
    if (!approvalId.trim()) throw new Error("A non-empty approvalId is required.");
    const ids = this.integrationApprovals.get(taskId) ?? new Set<string>();
    ids.add(approvalId);
    this.integrationApprovals.set(taskId, ids);
  }

  async integrateApproved(input: IntegrateApprovedInput): Promise<IntegrationResult> {
    assertTaskId(input.taskId);
    if (!input.approvalId.trim()) throw new Error("A non-empty approvalId is required; integration is fail-closed.");
    const approvals = this.integrationApprovals.get(input.taskId);
    if (!approvals?.has(input.approvalId)) {
      throw new Error(`Approval ${input.approvalId} for ${input.taskId} was not explicitly approved.`);
    }
    approvals.delete(input.approvalId);
    const options: IntegrateApprovedBranchOptions = {
      repoRoot: this.options.repoRoot,
      sourceBranch: input.sourceBranch ?? `melchior/${input.taskId}`,
      targetBranch: input.targetBranch ?? this.options.targetBranch ?? "main",
      approvalId: input.approvalId,
      ...(input.testCommand ? { testCommand: input.testCommand } : {}),
    };
    const result = await this.options.gitIntegrator.integrateApprovedBranch(options);
    this.emit({ type: "integration", result });
    return result;
  }

  async cancelTask(taskId: string): Promise<void> {
    const active = this.runs.get(taskId);
    if (!active) return;
    active.cancelRequested = true;
    if (!active.cancelPromise) {
      active.cancelPromise = Promise.resolve().then(async () => {
        active.controller.abort(new Error(`Task ${taskId} cancelled.`));
        if (active.agent === "MELCHIOR") await this.options.codex.interruptTask(taskId).catch(() => undefined);
        else if (active.sessionId !== undefined) await this.options.opencode.adapter.interrupt(active.sessionId).catch(() => undefined);
        for (const [approvalId, request] of this.pending) {
          if (request.taskId !== taskId) continue;
          await this.resolveApproval(approvalId, request.source === "codex" ? "cancel" : "reject").catch(() => undefined);
        }
        this.complete(active, { status: "cancelled", error: `Task ${taskId} cancelled.` });
      });
    }
    await active.cancelPromise;
  }

  async stopAll(): Promise<void> {
    for (const taskId of [...this.runs.keys()]) await this.cancelTask(taskId);
    for (const approvalId of [...this.pending.keys()]) {
      const request = this.pending.get(approvalId);
      if (!request) continue;
      const decision: BridgeDecision = request.source === "codex" ? "cancel" : "reject";
      await this.resolveApproval(approvalId, decision).catch(() => undefined);
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.offCodex();
    this.offOpenCode();
    void this.stopAll().finally(() => this.options.opencode.adapter.close());
  }
}

export function createSessionBridge(options: SessionBridgeOptions): SessionBridge {
  return new LiveSessionBridge(options);
}
