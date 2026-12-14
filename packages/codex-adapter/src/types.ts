import type { ChildProcessWithoutNullStreams } from "node:child_process";

export type ApprovalKind = "commandExecution" | "fileChange" | "permissions" | "mcpTool" | "other";
export type ApprovalDecision = "accept" | "decline" | "cancel";

export interface AgentTask {
  taskId: string;
  worktreePath: string;
  prompt?: string;
}

export interface ApprovalRequest {
  approvalId: string | number;
  taskId: string;
  threadId: string;
  turnId: string;
  itemId?: string;
  kind: ApprovalKind;
  summary: string;
  detail?: unknown;
}

export type TurnStatus = "completed" | "failed" | "interrupted";

export type AdapterEvent =
  | { type: "health"; state: "ready" | "degraded" | "unavailable"; cliVersion?: string; detail?: string }
  | { type: "task.started"; taskId: string; threadId: string; turnId?: string }
  | { type: "turn.started"; taskId: string; threadId: string; turnId: string }
  | { type: "message.delta"; taskId: string; threadId: string; turnId: string; text: string }
  | { type: "item"; taskId: string; threadId: string; turnId: string; item: unknown; state: "started" | "updated" | "completed" }
  | { type: "approval.required"; request: ApprovalRequest }
  | { type: "approval.resolved"; taskId: string; approvalId: string | number; decision: ApprovalDecision }
  | { type: "turn.completed"; taskId: string; threadId: string; turnId: string; status: TurnStatus; error?: string }
  | { type: "task.interrupted"; taskId: string }
  | { type: "adapter.error"; taskId?: string; code: string; message: string };

export interface TaskStarted { taskId: string; threadId: string }
export interface TurnStarted { taskId: string; threadId: string; turnId: string }
export interface HealthResult {
  state: "ready" | "degraded" | "unavailable";
  cliVersion?: string;
  appServerProtocol: "connected" | "failed";
  detail?: string;
}

export interface AdapterOptions {
  expectedCliVersion?: string;
  handshakeTimeoutMs?: number;
  approvalTimeoutMs?: number;
  interruptTimeoutMs?: number;
  spawnProcess?: (command: string, args: string[], cwd?: string) => ChildProcessWithoutNullStreams;
  discoverExecutable?: () => Promise<ExecutableInfo>;
  /** MAGI Job Object integration. Must terminate the whole contained process tree. */
  terminateProcessTree?: (child: ChildProcessWithoutNullStreams) => Promise<void>;
}

export interface ExecutableInfo { path: string; version: string }

export interface CodexAdapter {
  healthCheck(): Promise<HealthResult>;
  startTask(task: AgentTask): Promise<TaskStarted>;
  sendTurn(taskId: string, prompt: string): Promise<TurnStarted>;
  approveAction(taskId: string, approvalId: string | number, decision: ApprovalDecision): Promise<void>;
  interruptTask(taskId: string): Promise<void>;
  onEvent(listener: (event: AdapterEvent) => void): () => void;
}
