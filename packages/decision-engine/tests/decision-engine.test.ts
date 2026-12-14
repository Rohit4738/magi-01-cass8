import assert from "node:assert/strict";
import { test } from "node:test";
import { DecisionCase } from "../src/decision-engine.ts";
import type { Agent, Claim, Evidence, Stance } from "../src/types.ts";

function claim(agent: Agent, stance: Stance, evidence: Evidence[] = [], issues: string[] = []): Claim {
  return {
    id: `C-${agent}`,
    agent,
    taskId: "TASK-012",
    proposal: `${agent} position`,
    confidence: 0.8,
    stance,
    evidence,
    issues,
  };
}

const testPass = (ref: string): Evidence => ({ kind: "test_pass", ref, summary: "node --test passed" });
const buildExit = (ref: string, exitCode: number): Evidence => ({ kind: "command_exit", ref, summary: "build command", exitCode });
const peerReview = (ref: string, producedBy: Agent, open = false): Evidence => ({
  kind: "review_finding", ref, summary: "peer review", producedBy, open,
});

test("unverified self-certification cannot mark a task Completed", () => {
  const decisionCase = new DecisionCase("TASK-012");
  decisionCase.addClaim(claim("MELCHIOR", "approve"));

  const gate = decisionCase.evidenceGate();
  assert.equal(gate.ok, false);
  assert.ok(gate.blockers.some((blocker) => blocker.includes("self-certification")));
  assert.equal(decisionCase.markCompleted().ok, false);
  assert.equal(decisionCase.getStatus(), "InProgress");
  assert.equal(decisionCase.decide().outcome, "NEEDS_CLARIFICATION");

  const selfReviewed = new DecisionCase("TASK-012");
  selfReviewed.addClaim(claim("CASPER", "approve", [peerReview("TASK-011", "CASPER")]));
  assert.equal(selfReviewed.evidenceGate().ok, false);
  assert.ok(selfReviewed.evidenceGate().blockers.some((blocker) => blocker.includes("self-certified")));
});

test("open review_finding blockers and unresolved issues block completion until cleared", () => {
  const blocked = new DecisionCase("TASK-012");
  blocked.addClaim(claim("MELCHIOR", "approve", [
    testPass("tests/decision-engine.test.ts"),
    buildExit("tsc --noEmit", 1),
    peerReview("TASK-011", "CASPER", true),
  ], ["race in shutdown"]));

  const gate = blocked.evidenceGate();
  assert.equal(gate.ok, false);
  assert.ok(gate.blockers.some((blocker) => blocker.includes("open review_finding")));
  assert.ok(gate.blockers.some((blocker) => blocker.includes("failing command")));
  assert.ok(gate.blockers.some((blocker) => blocker.includes("race in shutdown")));
  assert.equal(blocked.markCompleted().ok, false);
  assert.equal(blocked.getStatus(), "InProgress");

  const cleared = new DecisionCase("TASK-012");
  cleared.addClaim(claim("MELCHIOR", "approve", [
    testPass("tests/decision-engine.test.ts"),
    peerReview("TASK-011", "CASPER"),
  ]));
  assert.equal(cleared.markCompleted().ok, true);
  assert.equal(cleared.getStatus(), "Completed");
});

test("BALTHASAR breaks a balanced 2-1 split architecturally", () => {
  const withChair = new DecisionCase("TASK-012");
  withChair.addClaim(claim("MELCHIOR", "approve", [testPass("tests/melchior.test.ts")]));
  withChair.addClaim(claim("CASPER", "reject", [testPass("tests/casper.test.ts")]));
  withChair.addClaim(claim("BALTHASAR", "approve", [buildExit("tsc --noEmit", 0)]));

  const decision = withChair.decide();
  assert.equal(decision.outcome, "2-1_SPLIT");
  assert.deepEqual(decision.tieBreak, { by: "BALTHASAR", resolvedTo: "approve" });
  assert.equal(decision.approved, true);

  const chairRejects = new DecisionCase("TASK-012");
  chairRejects.addClaim(claim("MELCHIOR", "approve", [testPass("tests/melchior.test.ts")]));
  chairRejects.addClaim(claim("CASPER", "approve", [testPass("tests/casper.test.ts")]));
  chairRejects.addClaim(claim("BALTHASAR", "reject", [buildExit("tsc --noEmit", 0)]));

  const rejected = chairRejects.decide();
  assert.equal(rejected.outcome, "2-1_SPLIT");
  assert.equal(rejected.approved, false);
  assert.deepEqual(rejected.tieBreak, { by: "BALTHASAR", resolvedTo: "reject" });
});

test("unresolved conflict escalates to the user", () => {
  const noChair = new DecisionCase("TASK-012");
  noChair.addClaim(claim("MELCHIOR", "approve", [testPass("tests/melchior.test.ts")]));
  noChair.addClaim(claim("CASPER", "reject", [testPass("tests/casper.test.ts")]));
  assert.equal(noChair.decide().outcome, "ESCALATE_TO_USER");

  const unbalanced = new DecisionCase("TASK-012");
  unbalanced.addClaim(claim("MELCHIOR", "approve", [testPass("a"), buildExit("build", 0), testPass("b")]));
  unbalanced.addClaim(claim("CASPER", "reject", [testPass("c")]));
  unbalanced.addClaim(claim("BALTHASAR", "approve", [testPass("d")]));
  assert.equal(unbalanced.decide().outcome, "ESCALATE_TO_USER");

  const clarifying = new DecisionCase("TASK-012");
  clarifying.addClaim(claim("MELCHIOR", "approve", [testPass("a")]));
  clarifying.addClaim(claim("CASPER", "clarify"));
  assert.equal(clarifying.decide().outcome, "NEEDS_CLARIFICATION");
});

test("verified unanimous approval reaches consensus and Completed status", () => {
  const decisionCase = new DecisionCase("TASK-012");
  for (const agent of ["MELCHIOR", "CASPER", "BALTHASAR"] as const) {
    decisionCase.addClaim(claim(agent, "approve", [testPass(`tests/${agent}.test.ts`)]));
  }

  const decision = decisionCase.decide();
  assert.equal(decision.outcome, "CONSENSUS_APPROVED");
  assert.equal(decision.approved, true);
  assert.deepEqual(decision.blockers, []);
  assert.equal(decisionCase.markCompleted().ok, true);
  assert.equal(decisionCase.getStatus(), "Completed");
});

test("claim tracker rejects cross-task, duplicate, and out-of-range claims", () => {
  const decisionCase = new DecisionCase("TASK-012");
  const crossTask = claim("MELCHIOR", "approve", [testPass("a")]);
  assert.throws(() => decisionCase.addClaim({ ...crossTask, taskId: "TASK-999" }), /belongs to/);

  decisionCase.addClaim(crossTask);
  assert.throws(() => decisionCase.addClaim(crossTask), /Duplicate claim/);
  assert.throws(() => decisionCase.addClaim({ ...crossTask, agent: "CASPER", confidence: 2 }), /confidence/);
  assert.equal(decisionCase.getClaims().length, 1);
});
