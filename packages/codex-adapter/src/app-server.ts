import { spawn as nodeSpawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { isAbsolute, basename, dirname, resolve, sep } from "node:path";
import type { AdapterEvent, AdapterOptions, AgentTask, ApprovalDecision, ApprovalKind, ApprovalRequest, HealthResult, TaskStarted, TurnStarted } from "./types.ts";
import { discoverCodexExecutable } from "./discovery.ts";
import { redactValue } from "./redact.ts";

type RpcId = string | number;
interface RpcMessage { jsonrpc: "2.0"; id?: RpcId; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code?: number; message?: string; data?: unknown } }
interface PendingCall { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }
interface PendingApproval { taskId: string; requestId: RpcId; timeout: NodeJS.Timeout; responseKind: "decision" | "elicitation" }
type RpcHandler = (message: RpcMessage) => void;

class JsonRpcClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private readonly pending = new Map<RpcId, PendingCall>();
  private readonly handlers = new Set<RpcHandler>();
  private readonly lines: ReturnType<typeof createInterface>;
  private closed = false;

  constructor(child: ChildProcessWithoutNullStreams) {
    this.child = child;
    this.lines = createInterface({ input: child.stdout });
    child.stderr.on("data", () => { /* Drain diagnostics; never persist raw stderr. */ });
    this.lines.on("line", (line) => this.receive(line));
    child.on("error", (error) => this.failAll(error));
    child.on("close", (code, signal) => this.failAll(new Error(`Codex app-server closed (${signal ?? code ?? "unknown"}).`)));
  }

  onRequest(handler: RpcHandler): () => void { this.handlers.add(handler); return () => this.handlers.delete(handler); }

  call(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("Codex app-server is closed."));
    const id = this.nextId++;
    const promise = new Promise<unknown>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`Codex JSON-RPC call timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
    });
    this.write({ jsonrpc: "2.0", id, method, params });
    return promise;
  }

  notify(method: string, params: Record<string, unknown> = {}): void { this.write({ jsonrpc: "2.0", method, params }); }
  respond(id: RpcId, result: unknown): void { this.write({ jsonrpc: "2.0", id, result }); }
  reject(id: RpcId, code: number, message: string): void { this.write({ jsonrpc: "2.0", id, error: { code, message } }); }

  close(): void { this.closed = true; this.lines.close(); this.failAll(new Error("Codex app-server stopped.")); }

  private write(message: RpcMessage): void {
    if (!this.child.stdin.write(`${JSON.stringify(message)}\n`)) {
      // Node's stream backpressure is handled by the pipe; the message is already queued.
    }
  }

  private receive(line: string): void {
    let message: RpcMessage;
    try { message = JSON.parse(line) as RpcMessage; }
    catch { for (const handler of this.handlers) handler({ jsonrpc: "2.0", method: "$parseError", params: { message: "Malformed JSON-RPC line." } }); return; }
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) pending.reject(new Error(message.error.message ?? "Codex JSON-RPC request failed."));
      else pending.resolve(message.result);
      return;
    }
    for (const handler of this.handlers) handler(message);
  }

  private failAll(error: Error): void {
    if (this.closed && this.pending.size === 0) return;
    this.closed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
      this.pending.delete(id);
    }
  }
}

function stringField(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "string" ? field : undefined;
}

function classifyApproval(method: string): { kind: ApprovalKind; responseKind: PendingApproval["responseKind"] } | undefined {
  if (method === "item/commandExecution/requestApproval") return { kind: "commandExecution", responseKind: "decision" };
  if (method === "item/fileChange/requestApproval") return { kind: "fileChange", responseKind: "decision" };
  if (method === "item/permissions/requestApproval") return { kind: "permissions", responseKind: "decision" };
  if (method === "mcpServer/elicitation/request") return { kind: "mcpTool", responseKind: "elicitation" };
  return undefined;
}

function approvalSummary(method: string, params: Record<string, unknown>): string {
  const command = Array.isArray(params.command) ? params.command.join(" ") : typeof params.command === "string" ? params.command : undefined;
  const summary = stringField(params, "reason") ?? stringField(params, "description") ?? command;
  return summary ? String(redactValue(summary)) : `Codex requests approval: ${method}`;
}

export class CodexAppServerAdapter {
  private readonly listeners = new Set<(event: AdapterEvent) => void>();
  private readonly taskByThread = new Map<string, string>();
  private readonly threadByTask = new Map<string, string>();
  private readonly turnByTask = new Map<string, string>();
  private readonly pendingApprovals = new Map<RpcId, PendingApproval>();
  private child: ChildProcessWithoutNullStreams | undefined;
  private rpc: JsonRpcClient | undefined;
  private unsubscribeRpc: (() => void) | undefined;
  private executable: { path: string; version: string } | undefined;
  private activeTask: AgentTask | undefined;

  private readonly options: AdapterOptions;
  constructor(options: AdapterOptions = {}) { this.options = options; }

  onEvent(listener: (event: AdapterEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async healthCheck(): Promise<HealthResult> {
    try {
      if (this.rpc && this.child && this.child.exitCode === null && this.executable) {
        return { state: "ready", cliVersion: this.executable.version, appServerProtocol: "connected" };
      }
      this.executable = await (this.options.discoverExecutable ?? discoverCodexExecutable)();
      const expectedVersion = this.options.expectedCliVersion ?? "0.177.1";
      if (this.executable.version !== expectedVersion) {
        const detail = `Expected codex-cli ${expectedVersion}; found ${this.executable.version}.`;
        this.emit({ type: "health", state: "degraded", cliVersion: this.executable.version, detail });
        return { state: "degraded", cliVersion: this.executable.version, appServerProtocol: "failed", detail };
      }
      const child = this.spawn(this.executable.path, ["app-server", "--listen", "stdio://"]);
      this.child = child;
      this.rpc = new JsonRpcClient(child);
      this.unsubscribeRpc = this.rpc.onRequest((message) => this.onServerMessage(message));
      await this.rpc.call("initialize", {
        clientInfo: { name: "magi", title: "MAGI", version: "0.1.0" },
        capabilities: { experimentalApi: true, requiredHumanApproval: true },
      }, this.options.handshakeTimeoutMs ?? 8_000);
      this.rpc.notify("initialized");
      const result: HealthResult = { state: "ready", cliVersion: this.executable.version, appServerProtocol: "connected" };
      this.emit({ type: "health", state: "ready", cliVersion: this.executable.version });
      return result;
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Unknown Codex health-check error.";
      const result: HealthResult = { state: "unavailable", appServerProtocol: "failed", detail };
      this.emit({ type: "health", state: "unavailable", detail });
      return result;
    }
  }

  async startTask(task: AgentTask): Promise<TaskStarted> {
    if (!this.rpc || !this.child || this.child.exitCode !== null) throw new Error("Call healthCheck successfully before startTask.");
    const worktreePath = resolve(task.worktreePath);
    if (!isAbsolute(task.worktreePath) || basename(worktreePath).toLowerCase() !== task.taskId.toLowerCase() || !worktreePath.toLowerCase().includes(`${sep}melchior${sep}`)) {
      throw new Error("Codex tasks must use an absolute MAGI melchior/<task-id> worktree path.");
    }
    this.activeTask = { ...task, worktreePath };
    const result = await this.rpc.call("thread/start", { cwd: worktreePath, sandbox: "workspaceWrite", approvalPolicy: "on-request" }) as Record<string, unknown>;
    const thread = result.thread as Record<string, unknown> | undefined;
    const threadId = thread && typeof thread.id === "string" ? thread.id : undefined;
    if (!threadId) throw new Error("Codex thread/start returned no thread ID.");
    this.threadByTask.set(task.taskId, threadId);
    this.taskByThread.set(threadId, task.taskId);
    this.emit({ type: "task.started", taskId: task.taskId, threadId });
    if (task.prompt) await this.sendTurn(task.taskId, task.prompt);
    return { taskId: task.taskId, threadId };
  }

  async sendTurn(taskId: string, prompt: string): Promise<TurnStarted> {
    const threadId = this.threadByTask.get(taskId);
    if (!this.rpc || !threadId) throw new Error(`No active Codex thread for task ${taskId}.`);
    const result = await this.rpc.call("turn/start", { threadId, input: [{ type: "text", text: prompt }] }) as Record<string, unknown>;
    const turn = result.turn as Record<string, unknown> | undefined;
    const turnId = turn && typeof turn.id === "string" ? turn.id : undefined;
    if (!turnId) throw new Error("Codex turn/start returned no turn ID.");
    this.turnByTask.set(taskId, turnId);
    return { taskId, threadId, turnId };
  }

  async approveAction(taskId: string, approvalId: string | number, decision: ApprovalDecision): Promise<void> {
    const pending = this.pendingApprovals.get(approvalId);
    if (!this.rpc || !pending || pending.taskId !== taskId) throw new Error("Unknown or stale Codex approval request.");
    clearTimeout(pending.timeout);
    this.pendingApprovals.delete(approvalId);
    const result = pending.responseKind === "elicitation" ? { action: decision } : { decision };
    this.rpc.respond(pending.requestId, result);
    this.emit({ type: "approval.resolved", taskId, approvalId, decision });
  }

  async interruptTask(taskId: string): Promise<void> {
    const threadId = this.threadByTask.get(taskId);
    const turnId = this.turnByTask.get(taskId);
    if (!threadId || !turnId || !this.rpc) throw new Error(`No active turn for task ${taskId}.`);
    await this.rpc.call("turn/interrupt", { threadId, turnId }, this.options.interruptTimeoutMs ?? 5_000);
  }

  async close(): Promise<void> {
    for (const [id, pending] of this.pendingApprovals) {
      clearTimeout(pending.timeout);
      try { this.rpc?.respond(id, pending.responseKind === "elicitation" ? { action: "cancel" } : { decision: "cancel" }); } catch { /* Process is already closing. */ }
    }
    this.pendingApprovals.clear();
    this.unsubscribeRpc?.();
    this.rpc?.close();
    if (this.child && this.child.exitCode === null) {
      this.child.stdin.end();
      await new Promise<void>((resolvePromise) => {
        const timer = setTimeout(() => resolvePromise(), 3_000);
        this.child?.once("close", () => { clearTimeout(timer); resolvePromise(); });
      });
      if (this.child && this.child.exitCode === null) {
        if (this.options.terminateProcessTree) await this.options.terminateProcessTree(this.child);
        else throw new Error("Codex process remains active; MAGI Job Object termination is required.");
      }
    }
    this.child = undefined;
    this.rpc = undefined;
  }

  private onServerMessage(message: RpcMessage): void {
    if ((message.method?.startsWith("item/") || message.method === "mcpServer/elicitation/request") && message.id !== undefined) {
      const approval = classifyApproval(message.method);
      if (!approval) {
        this.rpc?.reject(message.id, -32601, "Unsupported client request.");
        return;
      }
      const params = message.params ?? {};
      const threadId = stringField(params, "threadId") ?? "";
      const turnId = stringField(params, "turnId") ?? "";
      const taskId = this.taskByThread.get(threadId);
      if (!taskId) {
        this.rpc?.respond(message.id, approval.responseKind === "elicitation" ? { action: "cancel" } : { decision: "cancel" });
        return;
      }
      const itemId = stringField(params, "itemId");
      const request: ApprovalRequest = {
        approvalId: message.id, taskId, threadId, turnId,
        ...(itemId ? { itemId } : {}), kind: approval.kind,
        summary: approvalSummary(message.method, params), detail: redactValue(params),
      };
      const timeout = setTimeout(() => {
        const stillPending = this.pendingApprovals.get(message.id!);
        if (!stillPending) return;
        this.pendingApprovals.delete(message.id!);
        this.rpc?.respond(message.id!, approval.responseKind === "elicitation" ? { action: "cancel" } : { decision: "cancel" });
        this.emit({ type: "approval.resolved", taskId, approvalId: message.id!, decision: "cancel" });
      }, this.options.approvalTimeoutMs ?? 120_000);
      this.pendingApprovals.set(message.id, { taskId, requestId: message.id, timeout, responseKind: approval.responseKind });
      this.emit({ type: "approval.required", request });
      return;
    }
    const params = message.params ?? {};
    const threadId = stringField(params, "threadId") ?? "";
    const nestedTurn = params.turn && typeof params.turn === "object" ? params.turn as Record<string, unknown> : undefined;
    const turnId = stringField(params, "turnId") ?? stringField(nestedTurn, "id") ?? "";
    const taskId = this.taskByThread.get(threadId);
    if (!taskId || !message.method) return;
    if (message.method === "turn/started" && turnId) this.emit({ type: "turn.started", taskId, threadId, turnId });
    else if (message.method === "item/agentMessage/delta" && turnId && typeof params.delta === "string") {
      this.emit({ type: "message.delta", taskId, threadId, turnId, text: String(redactValue(params.delta)) });
    } else if ((message.method === "item/started" || message.method === "item/completed") && turnId) {
      this.emit({ type: "item", taskId, threadId, turnId, item: redactValue(params.item ?? params), state: message.method === "item/started" ? "started" : "completed" });
    } else if (message.method === "turn/completed" && turnId) {
      const turn = nestedTurn;
      const rawStatus = turn?.status;
      const status = rawStatus === "completed" ? "completed" : rawStatus === "interrupted" ? "interrupted" : "failed";
      const error = turn?.error ? String((redactValue(turn.error) as Record<string, unknown>).message ?? "Codex turn failed.") : undefined;
      this.emit({ type: "turn.completed", taskId, threadId, turnId, status, ...(error ? { error } : {}) });
      this.turnByTask.delete(taskId);
      if (status === "interrupted") this.emit({ type: "task.interrupted", taskId });
    }
  }

  private emit(event: AdapterEvent): void { for (const listener of this.listeners) listener(event); }
  private spawn(command: string, args: string[], cwd?: string): ChildProcessWithoutNullStreams {
    return this.options.spawnProcess?.(command, args, cwd) ?? nodeSpawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  }
}

export function isTaskWorktreePath(path: string, taskId: string): boolean {
  const normalized = resolve(path);
  return isAbsolute(path) && basename(normalized).toLowerCase() === taskId.toLowerCase() && normalized.toLowerCase().includes(`${sep}melchior${sep}`) && dirname(normalized) !== normalized;
}
