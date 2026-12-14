export const MAGI_AGENTS = ["BALTHASAR", "CASPER", "MELCHIOR"] as const;
export type MAgIAgent = typeof MAGI_AGENTS[number];

export interface BalthasarHandoffPacket {
  schemaVersion: "0.1";
  originalPrompt: string;
  projectBrief: string;
  handoffPrompt: string;
}

export interface PlannedTask {
  id: string;
  title: string;
  description?: string;
  assignedAgent: MAgIAgent;
  dependencies: string[];
  requiredFiles: string[];
}

export interface PlanDocument {
  improvedPrompt: string;
  tasks: PlannedTask[];
}

export type PlanIssueCode =
  | "INVALID_JSON" | "INVALID_PLAN" | "INVALID_TASK" | "DUPLICATE_TASK_ID"
  | "INVALID_AGENT" | "UNKNOWN_DEPENDENCY" | "DEPENDENCY_CYCLE"
  | "OVERLAPPING_FILES" | "INVALID_FILE_PATTERN";

export interface PlanIssue {
  code: PlanIssueCode;
  message: string;
  taskIds?: string[];
  paths?: string[];
}

export interface PlanValidationResult {
  valid: boolean;
  plan?: PlanDocument;
  issues: PlanIssue[];
}

export type ContextSourceKind = "architecture" | "task" | "report";
export interface ContextSource { path: string; kind: ContextSourceKind; text: string }
export interface ContextSliceOptions {
  query?: string;
  taskId?: string;
  maxChars?: number;
  maxTokens?: number;
  charsPerToken?: number;
  maxSnippets?: number;
}
export interface ContextSnippet { path: string; kind: ContextSourceKind; heading: string; text: string; score: number }
export interface ContextSlice {
  snippets: ContextSnippet[];
  text: string;
  chars: number;
  estimatedTokens: number;
  limits: { maxChars: number; maxTokens: number };
}
