import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createMagiHubMcpServer } from "../src/server.ts";
import { authenticateBearer, safeRelativePath } from "../src/security.ts";
import { redactText, redactValue } from "../src/redact.ts";

const TOKENS = {
  BALTHASAR: "balthasar-token-for-magi-test-0001",
  CASPER: "casper-token-for-magi-test-0002",
  MELCHIOR: "melchior-token-for-magi-test-0003",
} as const;

async function fixture() {
  const base = await mkdtemp(join(tmpdir(), "magi-hub-test-"));
  const hubRoot = join(base, "hub");
  const dbPath = join(base, "state", "hub.sqlite");
  for (const path of [
    "03_MESSAGES/inbox/balthasar", "03_MESSAGES/inbox/casper", "03_MESSAGES/inbox/melchior",
    "03_MESSAGES/outbox/balthasar", "03_MESSAGES/outbox/casper", "03_MESSAGES/outbox/melchior",
    "04_REPORTS/balthasar", "04_REPORTS/casper", "04_REPORTS/melchior", "02_TASKS/items",
    "01_ARCHITECTURE", "03_MESSAGES", "05_DECISIONS", "06_CONTEXT",
  ]) await mkdir(join(hubRoot, path), { recursive: true });
  await writeFile(join(hubRoot, "README.md"), "MAGI test brief", "utf8");
  await writeFile(join(hubRoot, "02_TASKS/items/TASK-9.json"), JSON.stringify({ taskId: "TASK-9" }), "utf8");
  await mkdir(join(hubRoot, "06_CONTEXT/TASK-9"), { recursive: true });
  await writeFile(join(hubRoot, "06_CONTEXT/TASK-9/notes.md"), "task-only context", "utf8");
  await writeFile(join(hubRoot, "03_MESSAGES/inbox/melchior/assignment.json"), JSON.stringify({ taskId: "TASK-9", summary: "assigned" }), "utf8");
  return { base, hubRoot, dbPath };
}

async function callTool(baseUrl: string, token: string | undefined, name: string, args: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", host: new URL(baseUrl).host };
  if (token) headers.authorization = `Bearer ${token}`;
  return fetch(`${baseUrl}/mcp`, {
    method: "POST", headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
}

test("bearer tokens resolve only to their configured agent", () => {
  assert.equal(authenticateBearer(`Bearer ${TOKENS.CASPER}`, TOKENS), "CASPER");
  assert.equal(authenticateBearer("Bearer unknown-token", TOKENS), undefined);
  assert.equal(authenticateBearer(undefined, TOKENS), undefined);
});

test("redaction masks secret values in strings and structured records", () => {
  assert.equal(redactText("Authorization: Bearer verysecretcredential"), "Authorization: Bearer [REDACTED]");
  assert.deepEqual(redactValue({ token: "raw", nested: { summary: "sk-1234567890abcdef" } }), {
    token: "[REDACTED]", nested: { summary: "[REDACTED]" },
  });
});

test("redacts JWT, AWS keys, PEM blocks and arrow/equal assignments", () => {
  const text = "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature AWS_KEY=AKIA1234567890ABCDEF\nprivate_key -> value123\n-----BEGIN PRIVATE KEY-----\nprivate-material\n-----END PRIVATE KEY-----";
  const result = redactText(text);
  assert.doesNotMatch(result, /eyJ|AKIA|private-material|value123/);
  assert.equal((result.match(/\[REDACTED\]/g) ?? []).length, 4);
});

test("path resolver rejects traversal, absolute paths and reserved Windows names", () => {
  assert.throws(() => safeRelativePath("D:\\hub", "../outside.txt"), /unsafe|escapes/);
  assert.throws(() => safeRelativePath("D:\\hub", "D:\\outside.txt"), /relative/);
  assert.throws(() => safeRelativePath("D:\\hub", "reports/CON.md"), /unsafe/);
  assert.throws(() => safeRelativePath("D:\\hub", "reports/name\u0007.md"), /relative|unsafe/);
  assert.equal(safeRelativePath("D:\\hub", "reports/ｆｉｌｅ.md"), "D:\\hub\\reports\\file.md");
});

test("MCP tools enforce auth and agent scope, redact and monotonically sequence messages", async (t) => {
  const env = await fixture();
  let activeServer = createMagiHubMcpServer({ hubRoot: env.hubRoot, databasePath: env.dbPath, tokens: TOKENS, port: 0 });
  t.after(async () => { await activeServer.close(); await rm(env.base, { recursive: true, force: true }); });
  const server = activeServer;
  const address = await server.start();
  const baseUrl = `http://${address.host}:${address.port}`;
  assert.equal(address.host, "127.0.0.1");

  const unauthorized = await callTool(baseUrl, undefined, "hub_get_brief", { taskId: "TASK-9" });
  assert.equal(unauthorized.status, 401);

  const list = await fetch(`${baseUrl}/mcp`, {
    method: "POST", headers: { authorization: `Bearer ${TOKENS.MELCHIOR}`, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  const listBody = await list.json() as { result: { tools: Array<{ name: string }> } };
  assert.deepEqual(listBody.result.tools.map((tool) => tool.name), ["hub_get_brief", "hub_read_inbox", "hub_post_message", "hub_submit_report", "hub_get_context_slice"]);

  const brief = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_get_brief", { taskId: "TASK-9" });
  const briefBody = await brief.json() as { result: { structuredContent: Record<string, string> } };
  assert.equal(briefBody.result.structuredContent["README.md"], "MAGI test brief");
  const inbox = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_read_inbox", { taskId: "TASK-9" });
  const inboxBody = await inbox.json() as { result: { structuredContent: Array<{ message: { summary: string } }> } };
  assert.equal(inboxBody.result.structuredContent[0]?.message.summary, "assigned");
  const context = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_get_context_slice", { taskId: "TASK-9", refs: ["06_CONTEXT/TASK-9/notes.md"] });
  const contextBody = await context.json() as { result: { structuredContent: Record<string, string> } };
  assert.equal(contextBody.result.structuredContent["06_CONTEXT/TASK-9/notes.md"], "task-only context");

  const spoof = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_post_message", {
    taskId: "TASK-9", recipient: "ALL", type: "status_update", summary: "spoof attempt", sender: "BALTHASAR",
  });
  const spoofBody = await spoof.json() as { result: { isError: boolean } };
  assert.equal(spoofBody.result.isError, true);

  const first = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_post_message", {
    taskId: "TASK-9", recipient: "ALL", type: "status_update", summary: "Bearer secretvalue12345",
  });
  const firstBody = await first.json() as { result: { isError?: boolean; content?: Array<{ text: string }>; structuredContent?: { id: string; sender: string; summary: string } } };
  assert.equal(firstBody.result.isError, false, JSON.stringify(firstBody));
  assert.ok(firstBody.result.structuredContent);
  const firstMessage = firstBody.result.structuredContent;
  assert.equal(firstMessage.sender, "MELCHIOR");
  assert.equal(firstMessage.summary, "Bearer [REDACTED]");

  const second = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_post_message", {
    taskId: "TASK-9", recipient: "CASPER", type: "status_update", summary: "second message",
  });
  const secondBody = await second.json() as { result: { structuredContent: { id: string } } };
  assert.ok(secondBody.result.structuredContent);
  const firstSeq = Number(firstMessage.id.split("-").at(-1));
  const secondSeq = Number(secondBody.result.structuredContent.id.split("-").at(-1));
  assert.equal(secondSeq, firstSeq + 1);

  const feed = (await readFile(join(env.hubRoot, "03_MESSAGES/feed.jsonl"), "utf8")).trim().split(/\r?\n/).map((line) => JSON.parse(line) as { summary: string });
  assert.equal(feed.length, 2);
  assert.equal(feed[0]?.summary, "Bearer [REDACTED]");
  const outbox = await readdir(join(env.hubRoot, "03_MESSAGES/outbox/melchior"));
  assert.equal(outbox.length, 2);

  const traversal = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_submit_report", {
    taskId: "TASK-9", fileName: "..\\..\\outside.md", content: "should not write",
  });
  const traversalBody = await traversal.json() as { result: { isError: boolean } };
  assert.equal(traversalBody.result.isError, true);
  await assert.rejects(readFile(join(env.base, "outside.md")), { code: "ENOENT" });

  const validReport = await callTool(baseUrl, TOKENS.MELCHIOR, "hub_submit_report", {
    taskId: "TASK-9", fileName: "TASK-9-result.md", content: "token=do-not-leak\ncompleted",
  });
  const validBody = await validReport.json() as { result: { isError?: boolean } };
  assert.equal(validBody.result.isError, false);
  assert.match(await readFile(join(env.hubRoot, "04_REPORTS/melchior/TASK-9-result.md"), "utf8"), /token=\[REDACTED\]/);
  const db = new DatabaseSync(env.dbPath);
  assert.equal((db.prepare("SELECT state FROM hub_reports").get() as { state: string }).state, "posted");
  db.close();

  // A restart repairs exports from SQLite and reconciles pre-existing report files.
  const messageFile = join(env.hubRoot, "03_MESSAGES/outbox/melchior", (await readdir(join(env.hubRoot, "03_MESSAGES/outbox/melchior")))[0]!);
  await unlink(messageFile);
  await writeFile(join(env.hubRoot, "04_REPORTS/melchior/TASK-9-orphan.md"), "orphan", "utf8");
  await server.close();
  activeServer = createMagiHubMcpServer({ hubRoot: env.hubRoot, databasePath: env.dbPath, tokens: TOKENS, port: 0 });
  await activeServer.start();
  await readFile(messageFile, "utf8");
  await readFile(join(env.hubRoot, "04_REPORTS/melchior/TASK-9-orphan.md"), "utf8");
  const reconciled = new DatabaseSync(env.dbPath);
  assert.equal((reconciled.prepare("SELECT COUNT(*) AS count FROM hub_reports WHERE relative_path LIKE '%TASK-9-orphan.md'").get() as { count: number }).count, 1);
  reconciled.close();
});

test("unexpected dispatch exceptions use JSON-RPC internal error while invalid params remain -32602", async (t) => {
  const env = await fixture();
  const server = createMagiHubMcpServer({ hubRoot: env.hubRoot, databasePath: env.dbPath, tokens: TOKENS, port: 0 });
  t.after(async () => { await server.close(); await rm(env.base, { recursive: true, force: true }); });
  const { host, port } = await server.start();
  const endpoint = `http://${host}:${port}/mcp`;
  const request = (method: string, params: unknown) => fetch(endpoint, { method: "POST", headers: { authorization: `Bearer ${TOKENS.MELCHIOR}`, "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 3, method, params }) });
  const bad = await (await request("initialize", { protocolVersion: "unsupported" })).json() as { error: { code: number } };
  assert.equal(bad.error.code, -32602);
  const db = new DatabaseSync(env.dbPath);
  db.exec("CREATE TRIGGER force_internal BEFORE INSERT ON hub_messages BEGIN SELECT RAISE(ABORT, 'injected'); END;");
  db.close();
  const failed = await (await request("tools/call", { name: "hub_post_message", arguments: { taskId: "TASK-9", recipient: "ALL", type: "status_update", summary: "x" } })).json() as { error: { code: number; message: string } };
  assert.equal(failed.error.code, -32603);
  assert.equal(failed.error.message, "Internal error.");
});
