export const AGENTS = ["MELCHIOR", "CASPER", "BALTHASAR"] as const;
export type Agent = (typeof AGENTS)[number];

export type EvidenceKind = "test_pass" | "command_exit" | "file_diff" | "review_finding";

export interface Evidence {
  kind: EvidenceKind;
  /** Artifact locator: report path, command, or diff path. */
  ref: string;
  summary: string;
  /** review_finding authors must be peers, never the claiming agent. */
  producedBy?: Agent;
  /** command_exit: zero means the build/test command passed. */
  exitCode?: number;
  /** review_finding: true while the finding is still open. */
  open?: boolean;
}

export type Stance = "approve" | "reject" | "clarify";
export type TaskStatus = "InProgress" | "Completed";

export interface Claim {
  id: string;
  agent: Agent;
  taskId: string;
  proposal: string;
  /** 0..1 */
  confidence: number;
  stance: Stance;
  evidence: Evidence[];
  issues: string[];
}

export type DecisionOutcome =
  | "CONSENSUS_APPROVED"
  | "2-1_SPLIT"
  | "NEEDS_CLARIFICATION"
  | "ESCALATE_TO_USER";

export interface GateResult {
  ok: boolean;
  blockers: string[];
}

export interface CompletionResult extends GateResult {
  status: TaskStatus;
}

export interface DecisionResult {
  outcome: DecisionOutcome;
  approved: boolean;
  blockers: string[];
  tieBreak: { by: Agent; resolvedTo: Stance } | null;
  detail: string;
}
