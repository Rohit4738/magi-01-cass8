import type { ApprovalDecision, AdapterEvent as CodexAdapterEvent, CodexAdapter } from "../../codex-adapter/src/index.ts";
import type { AdapterEvent as OpenCodeAdapterEvent, OpenCodeAdapter, OpenCodeHttpClient, PermissionDecision } from "../../opencode-adapter/src/index.ts";
import type { AgentExecutor, AgentResponse, RunMode, TaskDefinition } from "../../orchestrator/src/index.ts";
import type { IntegrateApprovedBranchOptions, IntegrationResult, TestCommand } from "../../git-integrator/src/index.ts";

export type BridgeAgent = "MELCHIOR" | "CASPER" | "BALTHASAR";
export type RunAgent = "MELCHIOR" | "CASPER";
export type ApprovalSource = "codex" | "opencode";
export type BridgeDecision = ApprovalDecision | PermissionDecision;

export interface ExecutionStateChange {
  agent: BridgeAgent;
  isExecuting: boolean;
}

export interface BridgeApprovalRequest {
  /** Opaque bridge id passed to resolveApproval; never a raw credential. */
  approvalId: string;
  rawApprovalId: string | number;
  source: ApprovalSource;
  agent: RunAgent;
  taskId: string;
  kind: string;
  summary: string;
  detail: unknown;
}

export type BridgeEvent =
  | { type: "adapter"; agent: RunAgent; event: CodexAdapterEvent | OpenCodeAdapterEvent }
  | { type: "approval.required"; request: BridgeApprovalRequest }
  | { type: "approval.resolved"; approvalId: string; decision: BridgeDecision }
  | { type: "integration"; result: IntegrationResult }
  | { type: "bridge.error"; message: string };

export interface ResponseContext {
  agent: RunAgent;
  task: Readonly<TaskDefinition>;
  mode: RunMode;
  transcript: string[];
  worktreePath: string | undefined;
  sessionId: string | undefined;
}

export type ToResponse = (context: ResponseContext) => AgentResponse;

export interface OpenCodePort {
  client: Pick<OpenCodeHttpClient, "openSession">;
  adapter: Pick<OpenCodeAdapter, "onEvent" | "connect" | "sendPrompt" | "interrupt" | "resolvePermission" | "close">;
}

export interface IntegrateApprovedInput {
  taskId: string;
  approvalId: string;
  sourceBranch?: string;
  targetBranch?: string;
  testCommand?: TestCommand;
}

export interface SessionBridgeOptions {
  codex: Pick<CodexAdapter, "startTask" | "sendTurn" | "approveAction" | "interruptTask" | "onEvent">;
  opencode: OpenCodePort;
  gitIntegrator: { integrateApprovedBranch: (options: IntegrateApprovedBranchOptions) => Promise<IntegrationResult> };
  repoRoot: string;
  worktreeRoot: string;
  targetBranch?: string;
  prepareWorktree?: (taskId: string, worktreePath: string) => Promise<void> | void;
  toResponse?: ToResponse;
  onExecutionStateChange?: (change: ExecutionStateChange) => void;
  onApprovalRequired?: (request: BridgeApprovalRequest) => void;
  onEvent?: (event: BridgeEvent) => void;
}

export interface SessionBridge extends AgentExecutor {
  getExecutionStates(): Record<BridgeAgent, boolean>;
  /** Mirrors a real BALTHASAR handoff run owned by MAGI Core; other agents are adapter-tracked. */
  setExecution(agent: "BALTHASAR", isExecuting: boolean): void;
  resolveApproval(approvalId: string, decision: BridgeDecision): Promise<void>;
  approveIntegration(taskId: string, approvalId: string): void;
  integrateApproved(input: IntegrateApprovedInput): Promise<IntegrationResult>;
  listPendingApprovals(): BridgeApprovalRequest[];
  cancelTask(taskId: string): Promise<void>;
  stopAll(): Promise<void>;
  close(): void;
}
