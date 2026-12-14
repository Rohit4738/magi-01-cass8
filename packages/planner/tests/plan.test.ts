import assert from "node:assert/strict";
import { test } from "node:test";
import { createBalthasarHandoffPacket } from "../src/handoff.ts";
import { filePatternsOverlap, parseAndValidatePlan } from "../src/plan-validator.ts";

function plan(tasks: unknown[]) { return { improvedPrompt: "Implement the scoped MAGI change.", tasks }; }

test("handoff packet preserves the original prompt verbatim and separates the project brief", () => {
  const original = "  Keep this exactly.\r\nSecond line. \n";
  const packet = createBalthasarHandoffPacket(original, "MAGI project brief");
  assert.equal(packet.originalPrompt, original);
  assert.equal(packet.projectBrief, "MAGI project brief");
  assert.ok(packet.handoffPrompt.includes(JSON.stringify(original)));
  assert.ok(packet.handoffPrompt.includes(JSON.stringify("MAGI project brief")));
});

test("valid plan accepts agents and dependencies with disjoint file scopes", () => {
  const result = parseAndValidatePlan(JSON.stringify(plan([
    { id: "TASK-1", title: "Implement core", assignedAgent: "MELCHIOR", dependencies: [], requiredFiles: ["src/core.ts"] },
    { id: "TASK-2", title: "Review core", assignedAgent: "CASPER", dependencies: ["TASK-1"], requiredFiles: ["tests/core.test.ts"] },
    { id: "TASK-3", title: "Coordinate", assignedAgent: "BALTHASAR", dependencies: ["TASK-2"], requiredFiles: ["docs/plan.md"] },
  ])));
  assert.equal(result.valid, true);
  assert.equal(result.plan?.tasks.length, 3);
  assert.deepEqual(result.issues, []);
});

test("plan validator reports a dependency cycle", () => {
  const result = parseAndValidatePlan(plan([
    { id: "TASK-A", title: "A", assignedAgent: "MELCHIOR", dependencies: ["TASK-B"], requiredFiles: ["src/a.ts"] },
    { id: "TASK-B", title: "B", assignedAgent: "CASPER", dependencies: ["TASK-A"], requiredFiles: ["tests/b.ts"] },
  ]));
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "DEPENDENCY_CYCLE"));
});

test("plan validator rejects exact and glob-overlapping files assigned to different agents", () => {
  assert.equal(filePatternsOverlap("src/**/*.ts", "src/core.ts"), true);
  assert.equal(filePatternsOverlap("src/*/api?.ts", "src/v1/api1.ts"), true);
  assert.equal(filePatternsOverlap("src/a.ts", "tests/a.ts"), false);
  const result = parseAndValidatePlan(plan([
    { id: "TASK-A", title: "A", assignedAgent: "MELCHIOR", dependencies: [], requiredFiles: ["src/**/*.ts"] },
    { id: "TASK-B", title: "B", assignedAgent: "CASPER", dependencies: [], requiredFiles: ["src/core.ts"] },
  ]));
  assert.equal(result.valid, false);
  assert.ok(result.issues.some((issue) => issue.code === "OVERLAPPING_FILES" && issue.taskIds?.length === 2));
});

test("same-agent file overlap is allowed but invalid agent values are rejected", () => {
  const sameAgent = parseAndValidatePlan(plan([
    { id: "TASK-A", title: "A", assignedAgent: "MELCHIOR", dependencies: [], requiredFiles: ["src/**"] },
    { id: "TASK-B", title: "B", assignedAgent: "MELCHIOR", dependencies: [], requiredFiles: ["src/x.ts"] },
  ]));
  assert.equal(sameAgent.valid, true);
  const badAgent = parseAndValidatePlan(plan([
    { id: "TASK-A", title: "A", assignedAgent: "UNKNOWN", dependencies: [], requiredFiles: ["src/x.ts"] },
  ]));
  assert.ok(badAgent.issues.some((issue) => issue.code === "INVALID_AGENT"));
});
