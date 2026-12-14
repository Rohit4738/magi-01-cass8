import { AGENTS } from "./types.ts";
import type {
  Claim,
  CompletionResult,
  DecisionOutcome,
  DecisionResult,
  Evidence,
  GateResult,
  Stance,
  TaskStatus,
} from "./types.ts";

/** A machine artifact, or a closed peer review, is concrete verification. */
function isVerification(evidence: Evidence, claim: Claim): boolean {
  if (evidence.open) return false;
  if (evidence.kind === "review_finding") {
    return evidence.producedBy !== undefined && evidence.producedBy !== claim.agent;
  }
  if (evidence.kind === "command_exit") return evidence.exitCode === 0;
  return evidence.kind === "test_pass" || evidence.kind === "file_diff";
}

function verificationCount(claim: Claim): number {
  return claim.evidence.filter((evidence) => isVerification(evidence, claim)).length;
}

function maxVerification(claims: Claim[]): number {
  return claims.reduce((max, claim) => Math.max(max, verificationCount(claim)), 0);
}

export class DecisionCase {
  readonly taskId: string;
  private readonly claimList: Claim[] = [];
  private currentStatus: TaskStatus = "InProgress";

  constructor(taskId: string) {
    this.taskId = taskId;
  }

  addClaim(claim: Claim): void {
    if (claim.taskId !== this.taskId) {
      throw new Error(`Claim ${claim.id} belongs to ${claim.taskId}, not ${this.taskId}`);
    }
    if (!(AGENTS as readonly string[]).includes(claim.agent)) {
      throw new Error(`Unknown agent: ${claim.agent}`);
    }
    if (!Number.isFinite(claim.confidence) || claim.confidence < 0 || claim.confidence > 1) {
      throw new Error(`Claim ${claim.id} needs confidence in 0..1`);
    }
    if (this.claimList.some((existing) => existing.agent === claim.agent)) {
      throw new Error(`Duplicate claim from ${claim.agent}`);
    }
    this.claimList.push(claim);
  }

  getClaims(): readonly Claim[] {
    return [...this.claimList];
  }

  getStatus(): TaskStatus {
    return this.currentStatus;
  }

  /** No self-certification: an approve claim needs a concrete artifact and no open blockers. */
  evidenceGate(): GateResult {
    const blockers: string[] = [];
    const approvers = this.claimList.filter((claim) => claim.stance === "approve");
    if (approvers.length === 0) blockers.push("No agent approved completion.");

    for (const claim of approvers) {
      for (const issue of claim.issues) blockers.push(`${claim.agent}: ${issue}`);
      for (const evidence of claim.evidence) {
        if (evidence.kind === "review_finding" && evidence.open) {
          blockers.push(`${claim.agent}: open review_finding ${evidence.ref}`);
        }
        if (evidence.kind === "review_finding" && evidence.producedBy === claim.agent) {
          blockers.push(`${claim.agent}: self-certified review_finding ${evidence.ref}`);
        }
        if (evidence.kind === "command_exit" && evidence.exitCode !== 0) {
          blockers.push(`${claim.agent}: failing command ${evidence.ref}`);
        }
      }
      if (verificationCount(claim) === 0) {
        blockers.push(`${claim.agent}: success claim without a verification artifact (self-certification).`);
      }
    }
    return { ok: blockers.length === 0, blockers };
  }

  markCompleted(): CompletionResult {
    const gate = this.evidenceGate();
    if (gate.ok) this.currentStatus = "Completed";
    return { ok: gate.ok, blockers: gate.blockers, status: this.currentStatus };
  }

  decide(): DecisionResult {
    const claims = this.claimList;
    const gate = this.evidenceGate();
    const approves = claims.filter((claim) => claim.stance === "approve");
    const rejects = claims.filter((claim) => claim.stance === "reject");
    const clarifies = claims.filter((claim) => claim.stance === "clarify");

    const result = (
      outcome: DecisionOutcome,
      approved: boolean,
      detail: string,
      tieBreak: DecisionResult["tieBreak"] = null,
    ): DecisionResult => ({ outcome, approved, blockers: gate.blockers, tieBreak, detail });

    if (claims.length === 0) return result("NEEDS_CLARIFICATION", false, "No claims recorded.");
    if (clarifies.length > 0) {
      return result("NEEDS_CLARIFICATION", false, `${clarifies.map((claim) => claim.agent).join(", ")} requested clarification.`);
    }
    if (!gate.ok) return result("NEEDS_CLARIFICATION", false, `Evidence gate blocked: ${gate.blockers.join("; ")}`);
    if (approves.length === claims.length) {
      return result("CONSENSUS_APPROVED", true, "All agents approved with verification.");
    }
    if (rejects.length === claims.length) {
      return result("ESCALATE_TO_USER", false, "All agents rejected; user must decide.");
    }

    // Only approve/reject remain: a split. BALTHASAR breaks architectural ties when evidence is balanced.
    if (approves.length > 0 && rejects.length > 0 && approves.length + rejects.length === claims.length) {
      const chair = claims.find((claim) => claim.agent === "BALTHASAR");
      const approveMax = maxVerification(approves);
      const rejectMax = maxVerification(rejects);
      if (chair === undefined || approveMax === 0 || rejectMax === 0 || approveMax !== rejectMax) {
        return result("ESCALATE_TO_USER", false, "Split lacks a balanced evidence tie-break by BALTHASAR.");
      }
      const resolvedTo: Stance = chair.stance;
      return result(
        "2-1_SPLIT",
        resolvedTo === "approve",
        `BALTHASAR architectural tie-break resolved to ${resolvedTo}.`,
        { by: "BALTHASAR", resolvedTo },
      );
    }

    return result("NEEDS_CLARIFICATION", false, "Insufficient claims to reach consensus.");
  }
}
