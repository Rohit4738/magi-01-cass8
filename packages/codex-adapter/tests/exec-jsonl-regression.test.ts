import assert from "node:assert/strict";
import { test } from "node:test";
import { parseExecJsonlLine } from "../src/exec-jsonl.ts";

const context = { taskId: "TASK-REGRESSION", threadId: "thread-1", turnId: "turn-1" };

test("exec JSONL maps completed, failed and interrupted statuses explicitly", () => {
  const parse = (status: string) => parseExecJsonlLine(JSON.stringify({ type: "turn.completed", status }), context)[0];
  const completed = parse("completed");
  assert.equal(completed?.type === "turn.completed" ? completed.status : "", "completed");
  const failed = parse("failed");
  assert.equal(failed?.type === "turn.completed" && failed.status, "failed");
  assert.equal(failed?.type === "turn.completed" && !!failed.error, true);
  const interrupted = parse("interrupted");
  assert.equal(interrupted?.type === "turn.completed" ? interrupted.status : "", "interrupted");
  const unknown = parse("future-status");
  assert.equal(unknown?.type === "turn.completed" && unknown.status, "failed");
  assert.equal(unknown?.type === "turn.completed" && !!unknown.error, true);
});

test("exec JSONL preserves item.updated state", () => {
  const [event] = parseExecJsonlLine(JSON.stringify({ type: "item.updated", item: { id: "item-1" } }), context);
  assert.equal(event?.type, "item");
  assert.equal(event?.type === "item" && event.state, "updated");
});
