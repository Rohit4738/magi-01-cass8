import assert from "node:assert/strict";
import { test } from "node:test";
import { createOrchestrator } from "../src/index.ts";
import type { AgentExecutor, AgentResponse, OrchestratorEvent, TaskDefinition, TaskStatus } from "../src/index.ts";

const task = (id = "TASK-A", dependencies: string[] = []): TaskDefinition => ({ id, title: id, dependencies, requiredFiles: [`src/${id.toLowerCase()}.ts`] });
const pass = (ref: string) => ({ kind: "test_pass" as const, ref, summary: "CASPER verified implementation and tests" });

function waitForEvent(orchestrator: ReturnType<typeof createOrchestrator>, predicate: (event: OrchestratorEvent) => boolean): Promise<OrchestratorEvent> {
  return new Promise((resolve) => {
    const off = orchestrator.onEvent((event) => {
      if (predicate(event)) { off(); resolve(event); }
    });
  });
}

function approveExecutor(): AgentExecutor {
  return {
    async run({ agent, mode, task: current }) {
      if (agent === "MELCHIOR" && mode === "build") return { summary: `${current.id} implemented`, evidence: [{ kind: "file_diff", ref: `${current.id}:diff`, summary: "Changed files" }] };
      return { summary: "Peer review passed", approved: true, evidence: [pass(`${current.id}:tests`)] };
    },
  };
}

test("happy path runs MELCHIOR, CASPER, DecisionEngine, then waits at main approval", async () => {
  const orchestrator = createOrchestrator({ tasks: [task()], executor: approveExecutor() });
  const event = waitForEvent(orchestrator, (item) => item.type === "approval.required");
  await orchestrator.start();
  const required = await event;
  assert.equal(required.type, "approval.required");
  if (required.type !== "approval.required") return;
  assert.equal(required.request.target, "main");
  assert.equal(required.request.decision.approved, true);
  assert.equal(required.request.decision.outcome, "CONSENSUS_APPROVED");
  assert.equal(orchestrator.getTask("TASK-A").status, "NeedsUserApproval");
  await orchestrator.resolveApproval("TASK-A", true);
  assert.equal(orchestrator.getTask("TASK-A").status, "Completed");
});

test("CASPER blocker is routed to MELCHIOR and verified in a second peer review", async () => {
  const calls: Array<{ agent: string; mode: string; findings: readonly { id: string }[] | undefined }> = [];
  const executor: AgentExecutor = {
    async run(input) {
      calls.push({ agent: input.agent, mode: input.mode, findings: input.reviewFindings });
      if (input.agent === "MELCHIOR") return { summary: "Implementation updated", evidence: [{ kind: "file_diff", ref: "updated.diff", summary: "Fixed finding" }] };
      if (calls.filter((call) => call.agent === "CASPER").length === 1) return { summary: "Found a bug", approved: false, findings: [{ id: "F-1", summary: "Null handling fails", severity: "blocker" }] };
      return { summary: "Fix verified", approved: true, evidence: [pass("retest")] };
    },
  };
  const orchestrator = createOrchestrator({ tasks: [task()], executor });
  const event = waitForEvent(orchestrator, (item) => item.type === "approval.required");
  await orchestrator.start();
  await event;
  assert.deepEqual(calls.map((call) => `${call.agent}:${call.mode}`), ["MELCHIOR:build", "CASPER:plan", "MELCHIOR:build", "CASPER:plan"]);
  assert.deepEqual(calls[2]?.findings?.map((finding) => finding.id), ["F-1"]);
  assert.equal(orchestrator.getTask("TASK-A").reviewCycles, 2);
});

test("dependent tasks stay Pending until prerequisites are user-approved and Completed", async () => {
  const orchestrator = createOrchestrator({ tasks: [task("TASK-A"), task("TASK-B", ["TASK-A"])], executor: approveExecutor() });
  const firstApproval = waitForEvent(orchestrator, (event) => event.type === "approval.required" && event.request.taskId === "TASK-A");
  await orchestrator.start();
  await firstApproval;
  assert.equal(orchestrator.getTask("TASK-B").status, "Pending");
  const secondApproval = waitForEvent(orchestrator, (event) => event.type === "approval.required" && event.request.taskId === "TASK-B");
  await orchestrator.resolveApproval("TASK-A", true);
  await secondApproval;
  assert.equal(orchestrator.getTask("TASK-B").status, "NeedsUserApproval");
});

test("stopAll aborts active work and marks every nonterminal task Cancelled", async () => {
  let running = false;
  const executor: AgentExecutor = {
    run: ({ signal }): Promise<AgentResponse> => new Promise((_resolve, reject) => {
      running = true;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }),
  };
  const orchestrator = createOrchestrator({ tasks: [task(), task("TASK-B", ["TASK-A"])], executor });
  await orchestrator.start();
  while (!running) await new Promise((resolve) => setTimeout(resolve, 0));
  await orchestrator.stopAll();
  assert.deepEqual(orchestrator.getTasks().map((entry) => entry.status), ["Cancelled", "Cancelled"]);
});

test("task validation rejects cycles and overlapping requiredFiles", () => {
  assert.throws(() => createOrchestrator({ tasks: [task("TASK-A", ["TASK-B"]), task("TASK-B", ["TASK-A"])], executor: approveExecutor() }), /cycle/i);
  assert.throws(() => createOrchestrator({
    tasks: [{ ...task("TASK-A"), requiredFiles: ["src/shared/**"] }, { ...task("TASK-B"), requiredFiles: ["src/shared/index.ts"] }],
    executor: approveExecutor(),
  }), /overlapping requiredFiles/i);
  assert.doesNotThrow(() => createOrchestrator({
    tasks: [{ ...task("TASK-A"), requiredFiles: ["src/a.ts"] }, { ...task("TASK-B"), requiredFiles: ["src/ab.ts"] }],
    executor: approveExecutor(),
  }));
});

test("DecisionEngine evidence gate fails closed when peer verification is missing", async () => {
  const orchestrator = createOrchestrator({ tasks: [task()], executor: {
    async run({ agent }) { return agent === "MELCHIOR" ? { summary: "implemented" } : { summary: "review says approved", approved: true }; },
  } });
  await orchestrator.start();
  while (["Ready", "Assigned", "Running", "ReviewRequired"].includes(orchestrator.getTask("TASK-A").status)) await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(orchestrator.getTask("TASK-A").status, "Failed");
  assert.match(orchestrator.getTask("TASK-A").error ?? "", /DecisionEngine blocked/);
});

test("pause defers ready work until resume", async () => {
  const started: string[] = [];
  const executor: AgentExecutor = {
    async run({ agent, task: current }) {
      started.push(`${agent}:${current.id}`);
      return agent === "MELCHIOR" ? { summary: "built" } : { summary: "reviewed", approved: true, evidence: [pass("test")] };
    },
  };
  const orchestrator = createOrchestrator({ tasks: [task()], executor });
  orchestrator.pause();
  await orchestrator.start();
  assert.deepEqual(started, []);
  const approval = waitForEvent(orchestrator, (event) => event.type === "approval.required");
  await orchestrator.resume();
  await approval;
  assert.deepEqual(started, ["MELCHIOR:TASK-A", "CASPER:TASK-A"]);
});
