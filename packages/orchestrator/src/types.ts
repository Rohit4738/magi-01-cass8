import type { DecisionResult, Evidence } from "../../decision-engine/src/index.ts";

export type Agent = "BALTHASAR" | "CASPER" | "MELCHIOR";
export type TaskStatus = "Pending" | "Ready" | "Assigned" | "Running" | "ReviewRequired" | "NeedsUserApproval" | "Completed" | "Failed" | "Cancelled";
export type RunMode = "build" | "plan";

export interface TaskDefinition {
  id: string;
  title: string;
  dependencies: string[];
  requiredFiles: string[];
  description?: string;
}

export interface ReviewFinding {
  id: string;
  summary: string;
  severity: "blocker" | "non_blocker";
  resolved?: boolean;
}

export interface AgentResponse {
  summary: string;
  evidence?: Evidence[];
  findings?: ReviewFinding[];
  approved?: boolean;
}

export interface AgentExecutor {
  run(input: {
    agent: "MELCHIOR" | "CASPER";
    mode: RunMode;
    task: Readonly<TaskDefinition>;
    reviewFindings?: readonly ReviewFinding[];
    signal: AbortSignal;
  }): Promise<AgentResponse>;
  cancelTask?(taskId: string): Promise<void> | void;
}

export interface MainApprovalRequest {
  taskId: string;
  target: "main";
  decision: DecisionResult;
}

export interface TaskSnapshot {
  task: Readonly<TaskDefinition>;
  status: TaskStatus;
  assignedAgent?: Agent;
  reviewCycles: number;
  findings: readonly ReviewFinding[];
  decision?: DecisionResult;
  error?: string;
}

export type OrchestratorEvent =
  | { type: "task.status"; taskId: string; status: TaskStatus; snapshot: TaskSnapshot }
  | { type: "task.assigned"; taskId: string; agent: Agent; mode: RunMode }
  | { type: "review.findings"; taskId: string; findings: readonly ReviewFinding[]; approved: boolean }
  | { type: "approval.required"; request: MainApprovalRequest }
  | { type: "approval.resolved"; taskId: string; approved: boolean }
  | { type: "orchestrator.paused" }
  | { type: "orchestrator.resumed" }
  | { type: "orchestrator.stopped" };

export interface OrchestratorOptions {
  tasks: readonly TaskDefinition[];
  executor: AgentExecutor;
  maxConcurrent?: number;
  maxReviewCycles?: number;
}

export interface Orchestrator {
  start(): Promise<void>;
  pause(): void;
  resume(): Promise<void>;
  cancelTask(id: string): Promise<void>;
  stopAll(): Promise<void>;
  resolveApproval(id: string, approved: boolean): Promise<void>;
  getTask(id: string): TaskSnapshot;
  getTasks(): TaskSnapshot[];
  onEvent(listener: (event: OrchestratorEvent) => void): () => void;
}
