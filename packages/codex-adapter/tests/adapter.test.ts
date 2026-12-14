import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { CodexAppServerAdapter } from "../src/app-server.ts";

function fakeChild(): { child: ChildProcessWithoutNullStreams; sent: Record<string, unknown>[]; send(message: Record<string, unknown>): void; onRequest(handler: (message: Record<string, unknown>) => void): void } {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const emitter = new EventEmitter();
  const sent: Record<string, unknown>[] = [];
  let onRequest: ((message: Record<string, unknown>) => void) | undefined;
  let buffered = "";
  stdin.setEncoding("utf8");
  stdin.on("data", (chunk: string) => {
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) if (line) {
      const message = JSON.parse(line) as Record<string, unknown>;
      sent.push(message);
      onRequest?.(message);
    }
  });
  const child = Object.assign(emitter, { stdin, stdout, stderr, exitCode: null, signalCode: null, killed: false, pid: 99999, kill: () => true }) as unknown as ChildProcessWithoutNullStreams;
  return {
    child,
    sent,
    send(message) { stdout.write(`${JSON.stringify(message)}\n`); },
    onRequest(handler) { onRequest = handler; },
  };
}

function makeAdapter(mock: ReturnType<typeof fakeChild>) {
  return new CodexAppServerAdapter({
    expectedCliVersion: "0.177.1",
    approvalTimeoutMs: 10_000,
    discoverExecutable: async () => ({ path: "C:\\Codex\\codex.exe", version: "0.177.1" }),
    spawnProcess: () => mock.child,
  });
}

test("app-server performs JSON-RPC initialize/initialized and starts a thread and turn", async () => {
  const mock = fakeChild();
  mock.onRequest((request) => {
    if (typeof request.id === "number") {
      const method = request.method;
      const result = method === "thread/start" ? { thread: { id: "thread-1" } }
        : method === "turn/start" ? { turn: { id: "turn-1" } } : {};
      mock.send({ jsonrpc: "2.0", id: request.id, result });
    }
  });
  const adapter = makeAdapter(mock);
  const events: Array<{ type: string; text?: string; status?: string }> = [];
  adapter.onEvent((event) => events.push(event as typeof events[number]));
  const health = await adapter.healthCheck();
  assert.equal(health.appServerProtocol, "connected");
  assert.equal(mock.sent[0]?.method, "initialize");
  assert.ok(mock.sent.some((message) => message.method === "initialized"));
  const task = await adapter.startTask({ taskId: "TASK-1", worktreePath: join(tmpdir(), "MAGI", "melchior", "TASK-1") });
  assert.equal(task.threadId, "thread-1");
  const turn = await adapter.sendTurn("TASK-1", "Implement the assigned change");
  assert.equal(turn.turnId, "turn-1");
  assert.deepEqual(mock.sent.find((message) => message.method === "turn/start")?.params, {
    threadId: "thread-1", input: [{ type: "text", text: "Implement the assigned change" }],
  });
  mock.send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "thread-1", turn: { id: "turn-1" } } });
  mock.send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { threadId: "thread-1", turnId: "turn-1", delta: "working" } });
  mock.send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thread-1", turn: { id: "turn-1", status: "completed" } } });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert.ok(events.some((event) => event.type === "turn.started"));
  assert.ok(events.some((event) => event.type === "message.delta" && event.text === "working"));
  assert.ok(events.some((event) => event.type === "turn.completed" && event.status === "completed"));
});

test("approval requests wait for explicit gate action and respond with exact request ID", async () => {
  const mock = fakeChild();
  mock.onRequest((request) => {
    if (typeof request.id === "number") {
      const result = request.method === "thread/start" ? { thread: { id: "thread-a" } } : {};
      mock.send({ jsonrpc: "2.0", id: request.id, result });
    }
  });
  const adapter = makeAdapter(mock);
  const events: Array<{ type: string; request?: { approvalId: string; summary: string } }> = [];
  adapter.onEvent((event) => events.push(event as typeof events[number]));
  await adapter.healthCheck();
  await adapter.startTask({ taskId: "TASK-A", worktreePath: join(tmpdir(), "MAGI", "melchior", "TASK-A") });
  mock.send({ jsonrpc: "2.0", id: "approval-7", method: "item/commandExecution/requestApproval", params: {
    threadId: "thread-a", turnId: "turn-a", itemId: "item-a", command: ["git", "status"],
  } });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  const required = events.find((event) => event.type === "approval.required");
  assert.equal(required?.request?.approvalId, "approval-7");
  assert.equal(mock.sent.some((message) => message.id === "approval-7"), false, "must not auto-accept or auto-respond");
  await adapter.approveAction("TASK-A", "approval-7", "decline");
  const response = mock.sent.find((message) => message.id === "approval-7");
  assert.deepEqual(response, { jsonrpc: "2.0", id: "approval-7", result: { decision: "decline" } });
  await assert.rejects(adapter.approveAction("TASK-A", "approval-7", "accept"), /Unknown or stale/);
});
