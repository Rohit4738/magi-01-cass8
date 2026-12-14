import { DecisionCase } from "../../decision-engine/src/index.ts";
import type { AgentResponse, MainApprovalRequest, Orchestrator, OrchestratorEvent, OrchestratorOptions, ReviewFinding, TaskDefinition, TaskSnapshot, TaskStatus } from "./types.ts";

interface MutableTask {
  task: TaskDefinition;
  status: TaskStatus;
  reviewCycles: number;
  findings: ReviewFinding[];
  controller?: AbortController;
  decision?: MainApprovalRequest["decision"];
  error?: string;
}

function normalizedPattern(value: string): string {
  return value.normalize("NFKC").replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

/** Conservative static-prefix check: ambiguous wildcard intersections are treated as conflicts. */
function patternsMayOverlap(left: string, right: string): boolean {
  const a = normalizedPattern(left);
  const b = normalizedPattern(right);
  if (a === b) return true;
  if (!/[?*]/.test(a) && !/[?*]/.test(b)) return false;
  const aPrefix = a.slice(0, a.search(/[?*]/) < 0 ? a.length : a.search(/[?*]/));
  const bPrefix = b.slice(0, b.search(/[?*]/) < 0 ? b.length : b.search(/[?*]/));
  return aPrefix.startsWith(bPrefix) || bPrefix.startsWith(aPrefix);
}

function validateTasks(tasks: readonly TaskDefinition[]): void {
  const byId = new Map<string, TaskDefinition>();
  for (const task of tasks) {
    if (!task.id.trim() || byId.has(task.id)) throw new Error(`Invalid or duplicate task id: ${task.id}`);
    byId.set(task.id, task);
    if (!Array.isArray(task.dependencies) || !Array.isArray(task.requiredFiles)) throw new Error(`Task ${task.id} must provide dependencies and requiredFiles arrays.`);
    if (new Set(task.dependencies).size !== task.dependencies.length) throw new Error(`Task ${task.id} has duplicate dependencies.`);
    for (const path of task.requiredFiles) {
      if (typeof path !== "string" || !path.trim() || /[\u0000-\u001F\u007F]/.test(path) || path.startsWith("/") || /^[A-Za-z]:/.test(path) || path.replaceAll("\\", "/").split("/").includes("..")) {
        throw new Error(`Task ${task.id} has an invalid requiredFiles path.`);
      }
    }
  }
  for (const task of tasks) {
    for (const dep of task.dependencies) if (!byId.has(dep)) throw new Error(`Task ${task.id} has unknown dependency ${dep}.`);
    if (task.dependencies.includes(task.id)) throw new Error(`Task ${task.id} depends on itself.`);
  }
  const indegree = new Map(tasks.map((task) => [task.id, task.dependencies.length]));
  const queue = tasks.filter((task) => task.dependencies.length === 0).map((task) => task.id);
  let visited = 0;
  while (queue.length) {
    const done = queue.shift()!;
    visited++;
    for (const task of tasks) {
      if (task.dependencies.includes(done)) {
        const next = (indegree.get(task.id) ?? 1) - 1;
        indegree.set(task.id, next);
        if (next === 0) queue.push(task.id);
      }
    }
  }
  if (visited !== tasks.length) throw new Error("Task dependency graph contains a cycle.");
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      for (const left of tasks[i]!.requiredFiles) for (const right of tasks[j]!.requiredFiles) {
        if (patternsMayOverlap(left, right)) throw new Error(`Tasks ${tasks[i]!.id} and ${tasks[j]!.id} have overlapping requiredFiles: ${left} / ${right}`);
      }
    }
  }
}

export class TaskOrchestrator implements Orchestrator {
  private readonly tasks = new Map<string, MutableTask>();
  private readonly listeners = new Set<(event: OrchestratorEvent) => void>();
  private readonly active = new Map<string, Promise<void>>();
  private readonly executor: OrchestratorOptions["executor"];
  private readonly maxConcurrent: number;
  private readonly maxReviewCycles: number;
  private started = false;
  private paused = false;
  private stopped = false;
  private pumping = false;

  constructor(options: OrchestratorOptions) {
    validateTasks(options.tasks);
    this.executor = options.executor;
    this.maxConcurrent = options.maxConcurrent ?? 1;
    this.maxReviewCycles = options.maxReviewCycles ?? 3;
    if (!Number.isInteger(this.maxConcurrent) || this.maxConcurrent < 1) throw new Error("maxConcurrent must be a positive integer.");
    if (!Number.isInteger(this.maxReviewCycles) || this.maxReviewCycles < 1) throw new Error("maxReviewCycles must be a positive integer.");
    for (const original of options.tasks) {
      const task = structuredClone(original);
      this.tasks.set(task.id, { task, status: task.dependencies.length === 0 ? "Ready" : "Pending", reviewCycles: 0, findings: [] });
    }
  }

  onEvent(listener: (event: OrchestratorEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getTask(id: string): TaskSnapshot {
    const state = this.requireTask(id);
    return this.snapshot(state);
  }

  getTasks(): TaskSnapshot[] { return [...this.tasks.values()].map((task) => this.snapshot(task)); }

  async start(): Promise<void> {
    if (this.stopped) throw new Error("Orchestrator has been stopped.");
    this.started = true;
    await this.pump();
  }

  pause(): void {
    if (this.stopped || this.paused) return;
    this.paused = true;
    this.emit({ type: "orchestrator.paused" });
  }

  async resume(): Promise<void> {
    if (this.stopped) throw new Error("Orchestrator has been stopped.");
    if (!this.paused) return;
    this.paused = false;
    this.emit({ type: "orchestrator.resumed" });
    await this.pump();
  }

  async cancelTask(id: string): Promise<void> {
    const state = this.requireTask(id);
    if (isTerminal(state.status)) return;
    state.error = "Cancelled by user.";
    this.setStatus(state, "Cancelled");
    state.controller?.abort(new Error("Task cancelled."));
    try { await this.executor.cancelTask?.(id); }
    finally {
      this.refreshReadiness();
      await this.pump();
    }
  }

  async stopAll(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.paused = true;
    const active = [...this.active.entries()];
    for (const [id, run] of active) {
      const state = this.tasks.get(id);
      if (state && !isTerminal(state.status)) {
        state.error = "Stopped by Stop All.";
        this.setStatus(state, "Cancelled");
      }
      state?.controller?.abort(new Error("Stop All requested."));
      void run;
    }
    for (const state of this.tasks.values()) {
      if (!isTerminal(state.status)) {
        state.error = "Stopped by Stop All.";
        this.setStatus(state, "Cancelled");
      }
    }
    await Promise.allSettled(active.map(([id]) => Promise.resolve().then(() => this.executor.cancelTask?.(id))));
    await Promise.allSettled(active.map(([, run]) => run));
    this.emit({ type: "orchestrator.stopped" });
  }

  async resolveApproval(id: string, approved: boolean): Promise<void> {
    const state = this.requireTask(id);
    if (state.status !== "NeedsUserApproval") throw new Error(`Task ${id} is not waiting for user approval.`);
    this.emit({ type: "approval.resolved", taskId: id, approved });
    if (approved) this.setStatus(state, "Completed");
    else {
      state.error = "User rejected integration to main.";
      this.setStatus(state, "Failed");
    }
    this.refreshReadiness();
    await this.pump();
  }

  private requireTask(id: string): MutableTask {
    const state = this.tasks.get(id);
    if (!state) throw new Error(`Unknown task: ${id}`);
    return state;
  }

  private snapshot(state: MutableTask): TaskSnapshot {
    return {
      task: structuredClone(state.task), status: state.status, reviewCycles: state.reviewCycles,
      findings: structuredClone(state.findings),
      ...(state.status === "Assigned" || state.status === "Running" ? { assignedAgent: "MELCHIOR" as const } : {}),
      ...(state.decision ? { decision: structuredClone(state.decision) } : {}),
      ...(state.error ? { error: state.error } : {}),
    };
  }

  private setStatus(state: MutableTask, status: TaskStatus): void {
    state.status = status;
    this.emit({ type: "task.status", taskId: state.task.id, status, snapshot: this.snapshot(state) });
  }

  private emit(event: OrchestratorEvent): void { for (const listener of this.listeners) listener(event); }

  private refreshReadiness(): void {
    for (const state of this.tasks.values()) {
      if (state.status !== "Pending") continue;
      const dependencies = state.task.dependencies.map((id) => this.requireTask(id));
      const failed = dependencies.find((dependency) => dependency.status === "Failed" || dependency.status === "Cancelled");
      if (failed) {
        state.error = `Blocked by unsuccessful dependency ${failed.task.id}.`;
        this.setStatus(state, "Failed");
      } else if (dependencies.every((dependency) => dependency.status === "Completed")) this.setStatus(state, "Ready");
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping || !this.started || this.paused || this.stopped) return;
    this.pumping = true;
    try {
      while (this.active.size < this.maxConcurrent && !this.paused && !this.stopped) {
        const state = [...this.tasks.values()].find((candidate) => candidate.status === "Ready");
        if (!state) break;
        const controller = new AbortController();
        state.controller = controller;
        this.setStatus(state, "Assigned");
        this.emit({ type: "task.assigned", taskId: state.task.id, agent: "MELCHIOR", mode: "build" });
        this.setStatus(state, "Running");
        const run = this.executeTask(state, controller).catch((error: unknown) => {
          if (!isTerminal(state.status)) {
            state.error = error instanceof Error ? error.message : "Task execution failed.";
            this.setStatus(state, "Failed");
            this.refreshReadiness();
          }
        }).finally(() => {
          this.active.delete(state.task.id);
          delete state.controller;
          void this.pump();
        });
        this.active.set(state.task.id, run);
      }
    } finally { this.pumping = false; }
  }

  private async executeTask(state: MutableTask, controller: AbortController): Promise<void> {
    let implementation = await this.executor.run({ agent: "MELCHIOR", mode: "build", task: state.task, signal: controller.signal });
    if (controller.signal.aborted || this.stopped || isTerminal(state.status)) return;
    while (true) {
      state.reviewCycles++;
      this.setStatus(state, "ReviewRequired");
      this.emit({ type: "task.assigned", taskId: state.task.id, agent: "CASPER", mode: "plan" });
      const review = await this.executor.run({ agent: "CASPER", mode: "plan", task: state.task, reviewFindings: state.findings, signal: controller.signal });
      if (controller.signal.aborted || this.stopped || isTerminal(state.status)) return;
      const findings = review.findings ?? [];
      state.findings = structuredClone(findings);
      const blockers = findings.filter((finding) => finding.severity === "blocker" && !finding.resolved);
      const approved = review.approved === true && blockers.length === 0;
      this.emit({ type: "review.findings", taskId: state.task.id, findings: structuredClone(findings), approved });
      if (blockers.length) {
        if (state.reviewCycles >= this.maxReviewCycles) throw new Error(`Review blockers remain after ${state.reviewCycles} review cycles.`);
        this.setStatus(state, "Assigned");
        this.emit({ type: "task.assigned", taskId: state.task.id, agent: "MELCHIOR", mode: "build" });
        this.setStatus(state, "Running");
        implementation = await this.executor.run({ agent: "MELCHIOR", mode: "build", task: state.task, reviewFindings: blockers, signal: controller.signal });
        if (controller.signal.aborted || this.stopped || isTerminal(state.status)) return;
        continue;
      }
      if (!approved) throw new Error("CASPER review did not approve the implementation.");
      const decision = this.decide(state, implementation, review);
      state.decision = decision;
      if (!decision.approved) throw new Error(`DecisionEngine blocked main integration: ${decision.blockers.join("; ") || decision.detail}`);
      const request: MainApprovalRequest = { taskId: state.task.id, target: "main", decision };
      this.setStatus(state, "NeedsUserApproval");
      this.emit({ type: "approval.required", request });
      return;
    }
  }

  private decide(state: MutableTask, implementation: AgentResponse, review: AgentResponse): MainApprovalRequest["decision"] {
    const decisionCase = new DecisionCase(state.task.id);
    decisionCase.addClaim({
      id: `${state.task.id}-melchior-implementation`, agent: "MELCHIOR", taskId: state.task.id,
      proposal: implementation.summary, confidence: 1, stance: "approve", issues: [],
      evidence: [
        ...(implementation.evidence ?? []),
        { kind: "review_finding", ref: `${state.task.id}:casper-review`, summary: review.summary, producedBy: "CASPER", open: false },
      ],
    });
    decisionCase.addClaim({
      id: `${state.task.id}-casper-review`, agent: "CASPER", taskId: state.task.id,
      proposal: review.summary, confidence: 1, stance: "approve", issues: [],
      evidence: review.evidence ?? [],
    });
    return decisionCase.decide();
  }
}

function isTerminal(status: TaskStatus): boolean { return status === "Completed" || status === "Failed" || status === "Cancelled"; }

export function createOrchestrator(options: OrchestratorOptions): Orchestrator { return new TaskOrchestrator(options); }
