import assert from "node:assert/strict";
import { test } from "node:test";
import { discoverCodexExecutable } from "../src/discovery.ts";
import { parseExecJsonl, parseExecJsonlLine } from "../src/exec-jsonl.ts";
import { redactText, redactValue } from "../src/redact.ts";

test("exec JSONL parser normalizes streamed deltas and final status", () => {
  const stream = [
    JSON.stringify({ type: "thread.started", thread_id: "thread-x" }),
    JSON.stringify({ type: "turn.started", thread_id: "thread-x", turn_id: "turn-x" }),
    JSON.stringify({ type: "item.agentMessage.delta", thread_id: "thread-x", turn_id: "turn-x", delta: "Bearer abcdefghijk" }),
    JSON.stringify({ type: "turn.completed", thread_id: "thread-x", turn_id: "turn-x", status: "completed" }),
  ].join("\n");
  const events = parseExecJsonl(stream, { taskId: "TASK-X" });
  assert.deepEqual(events.map((event) => event.type), ["task.started", "turn.started", "message.delta", "turn.completed"]);
  assert.equal(events[2]?.type === "message.delta" ? events[2].text : "", "Bearer [REDACTED]");
  assert.equal(events[3]?.type === "turn.completed" ? events[3].status : "", "completed");
});

test("malformed JSONL reports a safe adapter error", () => {
  const [event] = parseExecJsonlLine("{not-json", { taskId: "TASK-X" });
  assert.deepEqual(event, { type: "adapter.error", taskId: "TASK-X", code: "INVALID_JSONL", message: "Codex emitted a malformed JSONL record." });
});

test("exec parser handles the real compact JSONL lifecycle shapes", () => {
  const events = parseExecJsonl([
    JSON.stringify({ type: "thread.started", thread_id: "thread-real" }),
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({ type: "item.completed", item: { id: "item-1", type: "agent_message", text: "done" } }),
    JSON.stringify({ type: "turn.completed", status: "completed", usage: { input_tokens: 3 } }),
  ].join("\n"), { taskId: "TASK-REAL" });
  assert.deepEqual(events.map((event) => event.type), ["task.started", "turn.started", "item", "turn.completed"]);
  assert.equal(events[1]?.type === "turn.started" ? events[1].threadId : "", "thread-real");
  assert.equal(events[3]?.type === "turn.completed" ? events[3].status : "", "completed");
});

test("executable discovery prefers PATH and validates --version", async () => {
  const calls: string[] = [];
  const found = await discoverCodexExecutable({
    platform: "win32",
    env: { PATH: "C:\\tools", PATHEXT: ".EXE;.CMD", SystemRoot: "C:\\Windows" },
    fileExists: async (path) => path.toLowerCase() === "c:\\tools\\codex.exe",
    execFile: async (file, args) => {
      calls.push(`${file} ${args.join(" ")}`);
      if (args[0] === "codex") throw new Error("where did not find command");
      return { stdout: "codex-cli 0.177.1\n", stderr: "" };
    },
  });
  assert.equal(found.path.toLowerCase(), "c:\\tools\\codex.exe");
  assert.equal(found.version, "0.177.1");
  assert.ok(calls.some((call) => call.endsWith("--version")));
});

test("Store fallback resolves the registered package install location dynamically", async () => {
  const calls: string[] = [];
  const found = await discoverCodexExecutable({
    platform: "win32",
    env: { PATH: "C:\\empty", PATHEXT: ".EXE", SystemRoot: "C:\\Windows" },
    fileExists: async (path) => path === "D:\\Apps\\OpenAI.Codex_Current\\resources\\codex.exe",
    execFile: async (file, args) => {
      calls.push(`${file} ${args.join(" ")}`);
      if (file.endsWith("where.exe")) throw new Error("not on PATH");
      if (args.includes("-Command")) return { stdout: "D:\\Apps\\OpenAI.Codex_Current", stderr: "" };
      return { stdout: "codex-cli 0.177.1", stderr: "" };
    },
  });
  assert.equal(found.path, "D:\\Apps\\OpenAI.Codex_Current\\resources\\codex.exe");
  assert.ok(calls.some((call) => call.includes("Get-AppxPackage -Name OpenAI.Codex")));
});

test("redaction masks secret-shaped keys and credential strings", () => {
  assert.equal(redactText("Authorization: Bearer topsecretvalue"), "Authorization: Bearer [REDACTED]");
  assert.deepEqual(redactValue({ api_key: "hidden", nested: { okay: "fine", token: "also hidden" } }), {
    api_key: "[REDACTED]", nested: { okay: "fine", token: "[REDACTED]" },
  });
});
