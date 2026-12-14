import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { AGENTS, assertAgentScope, authenticateBearer, HubValidationError, type Agent } from "./security.ts";
import { HubStore, type HubMessageInput } from "./store.ts";

interface RpcRequest { jsonrpc?: unknown; id?: string | number | null; method?: unknown; params?: unknown }
export interface McpServerOptions {
  hubRoot: string;
  databasePath: string;
  tokens: Record<Agent, string>;
  port?: number;
  maxRequestBytes?: number;
}
export interface McpAddress { host: "127.0.0.1"; port: number }

const PROTOCOL_VERSION = "2025-03-26";
const MAX_REQUEST_BYTES = 1_000_000;

const TOOLS = [
  { name: "hub_get_brief", description: "Read common MAGI instructions and this task's assignment.", inputSchema: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"], additionalProperties: false } },
  { name: "hub_read_inbox", description: "Read messages in the authenticated agent's inbox for one task.", inputSchema: { type: "object", properties: { taskId: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } }, required: ["taskId"], additionalProperties: false } },
  { name: "hub_post_message", description: "Post a validated, redacted MAGI message as the authenticated agent.", inputSchema: { type: "object", properties: {
    taskId: { type: "string" }, recipient: { type: "string", enum: ["ALL", ...AGENTS] },
    type: { type: "string", enum: ["task_assignment", "impl_report", "review_finding", "clarification_request", "decision_request", "status_update", "research_report"] },
    correlationId: { type: ["string", "null"] }, contextRefs: { type: "array", items: { type: "string" }, maxItems: 20 },
    summary: { type: "string", maxLength: 1000 }, requestedAction: { type: ["string", "null"], maxLength: 2000 },
    expectedResponse: { type: ["string", "null"], enum: ["research_report", "impl_report", "review_finding", "status_update", null] },
    evidence: { type: "array", items: { type: "string" }, maxItems: 50 }, sender: { type: "string" }, agent: { type: "string" }, as: { type: "string" },
  }, required: ["taskId", "recipient", "type", "summary"], additionalProperties: false } },
  { name: "hub_submit_report", description: "Write a report only in the authenticated agent's report directory.", inputSchema: { type: "object", properties: { taskId: { type: "string" }, fileName: { type: "string" }, content: { type: "string", maxLength: 100000 } }, required: ["taskId", "fileName", "content"], additionalProperties: false } },
  { name: "hub_get_context_slice", description: "Read a bounded task-specific set of allowed context files.", inputSchema: { type: "object", properties: { taskId: { type: "string" }, refs: { type: "array", items: { type: "string" }, minItems: 1, maxItems: 10 } }, required: ["taskId", "refs"], additionalProperties: false } },
];

function isRecord(value: unknown): value is Record<string, unknown> { return !!value && typeof value === "object" && !Array.isArray(value); }

function jsonResponse(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
  response.end(JSON.stringify(payload));
}

function rpcError(id: string | number | null | undefined, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

async function readJsonBody(request: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.byteLength;
    if (bytes > maxBytes) throw Object.assign(new Error("Request body exceeds size limit."), { statusCode: 413 });
    chunks.push(buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw Object.assign(new Error("Request body must be valid JSON."), { statusCode: 400 }); }
}

function toolSuccess(value: unknown): Record<string, unknown> {
  const text = JSON.stringify(value);
  return { content: [{ type: "text", text }], structuredContent: value, isError: false };
}

function toolFailure(error: unknown): Record<string, unknown> {
  const message = error instanceof Error ? error.message : "Tool call failed.";
  return { content: [{ type: "text", text: message }], isError: true };
}

export class MagiHubMcpServer {
  private readonly store: HubStore;
  private readonly tokens: Record<Agent, string>;
  private readonly port: number;
  private readonly maxRequestBytes: number;
  private server: Server | undefined;
  private listening: McpAddress | undefined;
  private closed = false;

  constructor(options: McpServerOptions) {
    const unique = new Set<string>();
    for (const agent of AGENTS) {
      const token = options.tokens[agent];
      if (typeof token !== "string" || token.length < 24 || unique.has(token)) throw new Error(`A unique token of at least 24 characters is required for ${agent}.`);
      unique.add(token);
    }
    this.tokens = options.tokens;
    this.port = options.port ?? 0;
    if (!Number.isInteger(this.port) || this.port < 0 || this.port > 65535) throw new Error("Port must be an integer from 0 to 65535.");
    this.maxRequestBytes = options.maxRequestBytes ?? MAX_REQUEST_BYTES;
    this.store = new HubStore({ hubRoot: options.hubRoot, databasePath: options.databasePath });
  }

  async start(): Promise<McpAddress> {
    if (this.closed) throw new Error("MagiHubMcpServer has been closed.");
    if (this.listening) return this.listening;
    await this.store.initialize();
    this.server = createServer((request, response) => {
      void this.handle(request, response).catch(() => {
        if (!response.headersSent) jsonResponse(response, 500, { error: "Internal server error." });
        else response.destroy();
      });
    });
    await new Promise<void>((resolvePromise, rejectPromise) => {
      this.server?.once("error", rejectPromise);
      this.server?.listen(this.port, "127.0.0.1", () => resolvePromise());
    });
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("Could not determine local MCP server address.");
    this.listening = { host: "127.0.0.1", port: address.port };
    return this.listening;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    if (this.server?.listening) await new Promise<void>((resolvePromise, rejectPromise) => this.server?.close((error) => error ? rejectPromise(error) : resolvePromise()));
    this.server = undefined;
    this.listening = undefined;
    this.store.close();
    this.closed = true;
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const remote = request.socket.remoteAddress ?? "";
    if (remote !== "127.0.0.1" && remote !== "::ffff:127.0.0.1") {
      jsonResponse(response, 403, { error: "Loopback clients only." });
      return;
    }
    const host = request.headers.host?.toLowerCase() ?? "";
    if (!/^127\.0\.0\.1(?::\d+)?$/.test(host)) {
      jsonResponse(response, 403, { error: "Host must be 127.0.0.1." });
      return;
    }
    if (request.method !== "POST" || request.url !== "/mcp") {
      jsonResponse(response, 404, { error: "Not found." });
      return;
    }
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) {
      jsonResponse(response, 415, { error: "Content-Type must be application/json." });
      return;
    }
    const caller = authenticateBearer(request.headers.authorization, this.tokens);
    if (!caller) {
      response.setHeader("www-authenticate", "Bearer");
      jsonResponse(response, 401, { error: "Unauthorized." });
      return;
    }
    let payload: unknown;
    try { payload = await readJsonBody(request, this.maxRequestBytes); }
    catch (error) {
      const status = isRecord(error) && typeof error.statusCode === "number" ? error.statusCode : 400;
      jsonResponse(response, status, { error: error instanceof Error ? error.message : "Invalid request." });
      return;
    }
    if (!isRecord(payload) || payload.jsonrpc !== "2.0" || typeof payload.method !== "string") {
      jsonResponse(response, 400, rpcError(null, -32600, "Invalid JSON-RPC request."));
      return;
    }
    const rpc = payload as RpcRequest;
    const method = payload.method as string;
    const hasId = Object.hasOwn(payload, "id");
    if (!hasId) {
      if (method === "notifications/initialized" || method.startsWith("notifications/")) { response.writeHead(202).end(); return; }
      response.writeHead(202).end();
      return;
    }
    if (typeof rpc.id !== "string" && typeof rpc.id !== "number" && rpc.id !== null) {
      jsonResponse(response, 400, rpcError(null, -32600, "Invalid JSON-RPC id."));
      return;
    }
    try {
      const result = await this.dispatch(method, rpc.params, caller);
      jsonResponse(response, 200, { jsonrpc: "2.0", id: rpc.id, result });
    } catch (error) {
      if (error instanceof HubValidationError) jsonResponse(response, 200, rpcError(rpc.id, -32602, error.message));
      else jsonResponse(response, 200, rpcError(rpc.id, -32603, "Internal error."));
    }
  }

  private async dispatch(method: string, params: unknown, caller: Agent): Promise<unknown> {
    const values = isRecord(params) ? params : {};
    if (method === "initialize") {
      const requested = values.protocolVersion;
      if (typeof requested === "string" && requested !== PROTOCOL_VERSION) throw new HubValidationError(`Unsupported MCP protocol version: ${requested}`);
      return {
        protocolVersion: typeof requested === "string" ? requested : PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "magi-hub", version: "0.1.0" },
        instructions: "MAGI coordination tools are scoped to the authenticated agent and task.",
      };
    }
    if (method === "ping") return {};
    if (method === "tools/list") return { tools: TOOLS };
    if (method !== "tools/call") throw new Error(`Unsupported MCP method: ${method}`);
    const name = values.name;
    assertAgentScope(values, caller);
    if (!isRecord(values.arguments)) return toolFailure(new Error("Tool arguments must be an object."));
    const args = values.arguments;
    try {
      assertAgentScope(args, caller);
      if (name === "hub_get_brief") return toolSuccess(await this.store.getBrief(String(args.taskId ?? "")));
      if (name === "hub_read_inbox") return toolSuccess(await this.store.readInbox(caller, String(args.taskId ?? ""), Number(args.limit ?? 50)));
      if (name === "hub_post_message") return toolSuccess(await this.store.postMessage(caller, args as unknown as HubMessageInput));
      if (name === "hub_submit_report") return toolSuccess(await this.store.submitReport(caller, String(args.taskId ?? ""), String(args.fileName ?? ""), String(args.content ?? "")));
      if (name === "hub_get_context_slice") {
        const refs = Array.isArray(args.refs) ? args.refs as string[] : [];
        return toolSuccess(await this.store.getContextSlice(caller, String(args.taskId ?? ""), refs));
      }
      return toolFailure(new Error(`Unknown MAGI tool: ${String(name)}`));
    } catch (error) {
      if (error instanceof HubValidationError) return toolFailure(error);
      throw error;
    }
  }
}

export function createMagiHubMcpServer(options: McpServerOptions): MagiHubMcpServer {
  return new MagiHubMcpServer(options);
}
