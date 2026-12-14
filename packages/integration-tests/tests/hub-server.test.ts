import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createMagiHubMcpServer, type Agent, type McpAddress, type MagiHubMcpServer } from "../../magi-hub-mcp/src/index.ts";

const TASK_ID = "TASK-014";
const TOKENS: Record<Agent, string> = {
  BALTHASAR: "it-balthasar-token-0123456789abcdef",
  CASPER: "it-casper-token-0123456789abcdef",
  MELCHIOR: "it-melchior-token-0123456789abcdef",
};
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJkZW1vIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
const AWS_KEY = "AKIAIOSFODNN7EXAMPLE";
const PEM = "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----";
const SECRETS = [JWT, AWS_KEY, PEM];

interface ToolResult {
  content?: Array<{ type?: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}
interface RpcReply {
  jsonrpc?: string;
  id?: unknown;
  result?: Record<string, unknown> & ToolResult;
  error?: { code?: number; message?: string };
}

async function rpc(address: McpAddress, token: string, method: string, params?: Record<string, unknown>): Promise<RpcReply> {
  const response = await fetch(`http://${address.host}:${address.port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
  });
  return await response.json() as RpcReply;
}

function assertNoSecrets(text: string, where: string): void {
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `${where} leaked a secret`);
}

async function seedHub(root: string): Promise<void> {
  for (const dir of [
    "03_MESSAGES/outbox/melchior", "03_MESSAGES/outbox/balthasar",
    "03_MESSAGES/inbox/balthasar", "04_REPORTS/melchior",
    "04_REPORTS/balthasar", "04_REPORTS/casper", "02_TASKS/items",
  ]) await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, "03_MESSAGES/feed.jsonl"), "");
}

test("live magi-hub-mcp: bearer auth, impersonation, redaction, and message/report round-trip", async () => {
  const root = await mkdtemp(join(tmpdir(), "magi-it-hub-"));
  let server: MagiHubMcpServer | undefined;
  try {
    await seedHub(root);
    server = createMagiHubMcpServer({
      hubRoot: root, databasePath: join(root, "hub.sqlite"), tokens: TOKENS, port: 0,
    });
    const address = await server.start();
    assert.equal(address.host, "127.0.0.1");
    const url = `http://127.0.0.1:${address.port}/mcp`;

    const anonymous = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(anonymous.status, 401);
    const wrongToken = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer wrong-token-0123456789abcdef" },
      body: "{}",
    });
    assert.equal(wrongToken.status, 401);

    const initialized = await rpc(address, TOKENS.CASPER, "initialize", { protocolVersion: "2025-03-26" });
    assert.equal(initialized.result?.protocolVersion, "2025-03-26");
    const listed = await rpc(address, TOKENS.CASPER, "tools/list");
    const tools = (listed.result?.tools ?? []) as Array<{ name: string }>;
    for (const name of ["hub_get_brief", "hub_read_inbox", "hub_post_message", "hub_submit_report", "hub_get_context_slice"]) {
      assert.ok(tools.some((tool) => tool.name === name), `missing tool ${name}`);
    }

    for (const field of ["sender", "agent", "as"] as const) {
      const spoof = await rpc(address, TOKENS.CASPER, "tools/call", {
        name: "hub_post_message",
        arguments: { taskId: TASK_ID, recipient: "ALL", type: "status_update", summary: "impersonation probe", [field]: "MELCHIOR" },
      });
      assert.equal(spoof.result?.isError, true, `${field} override must be rejected`);
      assert.match(String(spoof.result?.content?.[0]?.text ?? ""), /Cross-agent identity override/);
    }

    const posted = await rpc(address, TOKENS.MELCHIOR, "tools/call", {
      name: "hub_post_message",
      arguments: {
        taskId: TASK_ID, recipient: "BALTHASAR", type: "review_finding",
        summary: `e2e jwt=${JWT} aws=${AWS_KEY} pem=${PEM}`, evidence: [`jwt=${JWT}`],
      },
    });
    assert.equal(posted.result?.isError, false);
    const message = posted.result?.structuredContent as Record<string, unknown>;
    assert.ok(typeof message.id === "string" && message.id.startsWith("MSG-"));
    const summary = String(message.summary);
    assertNoSecrets(summary, "postMessage response");
    assert.ok(summary.includes("[REDACTED]"));
    assertNoSecrets(JSON.stringify(message.evidence), "postMessage evidence");

    const outboxDir = join(root, "03_MESSAGES/outbox/melchior");
    const exported = (await readdir(outboxDir)).filter((name) => name.endsWith(".json"));
    assert.equal(exported.length, 1);
    const exportedName = exported[0]!;
    assertNoSecrets(await readFile(join(outboxDir, exportedName), "utf8"), "outbox export");
    await copyFile(join(outboxDir, exportedName), join(root, "03_MESSAGES/inbox/balthasar", exportedName));
    assertNoSecrets(await readFile(join(root, "03_MESSAGES/feed.jsonl"), "utf8"), "feed export");

    const inbox = await rpc(address, TOKENS.BALTHASAR, "tools/call", {
      name: "hub_read_inbox", arguments: { taskId: TASK_ID },
    });
    assert.equal(inbox.result?.isError, false);
    const entries = (inbox.result?.structuredContent ?? []) as unknown[];
    assert.equal(entries.length, 1);
    assertNoSecrets(JSON.stringify(entries[0]), "readInbox result");

    const report = await rpc(address, TOKENS.BALTHASAR, "tools/call", {
      name: "hub_submit_report",
      arguments: { taskId: TASK_ID, fileName: "TASK-014-e2e.md", content: `# E2E\n${JWT}\n${AWS_KEY}\n${PEM}\n` },
    });
    assert.equal(report.result?.isError, false);
    const reportInfo = report.result?.structuredContent as Record<string, unknown>;
    assert.equal(reportInfo.path, "04_REPORTS/balthasar/TASK-014-e2e.md");
    const written = await readFile(join(root, String(reportInfo.path)), "utf8");
    assertNoSecrets(written, "submitted report");
    assert.ok(written.includes("[REDACTED]"));
  } finally {
    await server?.close().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
