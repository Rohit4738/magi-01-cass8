import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSelectiveContextSlice } from "../src/context-slice.ts";

test("context slicer selects relevant sections within character and token budgets", () => {
  const slice = buildSelectiveContextSlice([
    { path: "01_ARCHITECTURE/system-architecture.md", kind: "architecture", text: "# Overview\nGeneral structure.\n\n# Approval Gate\nThe approval gate requires user review before actions execute.\n\n# Telemetry\nGPU details and memory metrics." },
    { path: "04_REPORTS/casper/old-review.md", kind: "report", text: "# Prior review\nA long history that is unrelated to the current approval gate." },
  ], { query: "approval gate user review", taskId: "TASK-009", maxChars: 380, maxTokens: 90, maxSnippets: 3 });
  assert.ok(slice.snippets.length > 0);
  assert.ok(slice.text.toLowerCase().includes("approval gate"));
  assert.ok(slice.chars <= 380);
  assert.ok(slice.estimatedTokens <= 90);
  assert.ok(!slice.text.includes("GPU details"));
});

test("context slicer never appends an oversized source or exceeds configured limits", () => {
  const slice = buildSelectiveContextSlice([
    { path: "04_REPORTS/melchior/large.md", kind: "report", text: `# Relevant section\n${"task planner dependency cycle ".repeat(500)}` },
  ], { query: "planner dependency cycle", maxChars: 240, maxTokens: 60, maxSnippets: 1 });
  assert.ok(slice.text.length <= 240);
  assert.ok(slice.estimatedTokens <= 60);
  assert.ok(slice.text.length < 2_000);
});
