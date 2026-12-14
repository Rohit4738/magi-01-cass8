import assert from "node:assert/strict";
import { test } from "node:test";
import { parseAndValidatePlan } from "../../planner/src/index.ts";
import { DecisionCase, type Claim, type Evidence } from "../../decision-engine/src/index.ts";

const TASK_ID = "TASK-014";

function peerEvidence(producedBy: "MELCHIOR" | "CASPER" | "BALTHASAR", ref: string): Evidence[] {
  return [
    { kind: "test_pass", ref, summary: "node --test PASS" },
    { kind: "command_exit", ref: "tsc --noEmit", summary: "typecheck", exitCode: 0 },
    { kind: "review_finding", ref: `peer-review-${producedBy}.md`, summary: "closed peer review, no open findings", producedBy, open: false },
  ];
}

test("live planner + decision-engine: validated plan reaches CONSENSUS_APPROVED", async () => {
  const plan = parseAndValidatePlan(JSON.stringify({
    improvedPrompt: "Build a small MAGI pipeline with disjoint file ownership.",
    tasks: [
      { id: "TASK-014A", title: "Implement adapter", assignedAgent: "MELCHIOR", dependencies: [], requiredFiles: ["packages/integration-tests/adapter/*.ts"] },
      { id: "TASK-014B", title: "Review adapter", assignedAgent: "CASPER", dependencies: ["TASK-014A"], requiredFiles: ["packages/integration-tests/review/*.ts"] },
      { id: "TASK-014C", title: "Accept pipeline", assignedAgent: "BALTHASAR", dependencies: ["TASK-014B"], requiredFiles: ["packages/integration-tests/accept/*.ts"] },
    ],
  }));
  assert.equal(plan.valid, true, JSON.stringify(plan.issues));
  assert.equal(plan.plan?.tasks.length, 3);
  assert.deepEqual(plan.issues, []);

  const caseFile = new DecisionCase(TASK_ID);
  const claims: Claim[] = [
    { id: "claim-melchior", agent: "MELCHIOR", taskId: TASK_ID, proposal: "adapter complete", confidence: 0.95, stance: "approve", evidence: peerEvidence("CASPER", "adapter.test.ts"), issues: [] },
    { id: "claim-casper", agent: "CASPER", taskId: TASK_ID, proposal: "peer review complete", confidence: 0.9, stance: "approve", evidence: peerEvidence("BALTHASAR", "review.test.ts"), issues: [] },
    { id: "claim-balthasar", agent: "BALTHASAR", taskId: TASK_ID, proposal: "pipeline accepted", confidence: 0.92, stance: "approve", evidence: peerEvidence("MELCHIOR", "accept.test.ts"), issues: [] },
  ];
  for (const claim of claims) caseFile.addClaim(claim);
  assert.equal(caseFile.getClaims().length, 3);

  const decision = caseFile.decide();
  assert.equal(decision.outcome, "CONSENSUS_APPROVED", decision.detail);
  assert.equal(decision.approved, true);
  assert.deepEqual(decision.blockers, []);

  const completed = caseFile.markCompleted();
  assert.equal(completed.ok, true, JSON.stringify(completed.blockers));
  assert.equal(completed.status, "Completed");
  assert.equal(caseFile.getStatus(), "Completed");
});
