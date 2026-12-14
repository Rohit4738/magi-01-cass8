import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenCodeAdapter } from "../src/adapter.ts";
import { OpenCodeHttpClient } from "../src/http-client.ts";
import { decodeEvent, parseSse } from "../src/sse.ts";
import type { AdapterEvent } from "../src/types.ts";
import { sendJson, waitFor, withMockServer } from "./helpers.ts";

function frame(type: string, data: Record<string, unknown>): string {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
}

test("parseSse handles comments, split frames, and leftover bytes", () => {
  const first = parseSse(`: keepalive\n${frame("session.text.delta", {
    data: { sessionID: "ses-1", assistantMessageID: "msg-1", ordinal: 0, delta: "hello" }
  })}event: ignored\nda`);
  assert.equal(first.frames.length, 1);
  assert.equal(first.frames[0]!.event, "session.text.delta");
  assert.equal(first.remainder, "event: ignored\nda");

  const second = parseSse(`${first.remainder}ta: {}\n\n`);
  assert.equal(second.frames.length, 1);
  assert.equal(second.frames[0]!.data, "{}");
  assert.equal(second.remainder, "");

  const event = decodeEvent(first.frames[0]!);
  assert.deepEqual(event, {
    type: "text.delta", sessionId: "ses-1", messageId: "msg-1", ordinal: 0, text: "hello"
  });
});

test("streamed events are mapped, permissions stay gated, and reconnect reconciles via REST", async () => {
  let eventConnections = 0;
  await withMockServer((req, res, captured) => {
    const url = req.url ?? "";
    if (url.startsWith("/api/event")) {
      eventConnections += 1;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (eventConnections === 1) {
        res.write(frame("session.execution.started", { data: { sessionID: "ses-1" } }));
        res.write(frame("session.text.delta", {
          data: { sessionID: "ses-1", assistantMessageID: "msg-1", ordinal: 0, delta: "streamed" }
        }));
        res.write(frame("permission.asked", {
          data: { id: "perm-1", sessionID: "ses-1", action: "shell", resources: ["git status"], message: "run?" }
        }));
        res.end();
      } else {
        req.on("close", () => res.end());
      }
      return;
    }
    if (url === "/api/session/ses-1") return sendJson(res, 200, { data: { id: "ses-1" } });
    if (url.startsWith("/api/session/ses-1/message")) {
      return sendJson(res, 200, {
        data: [{ parts: [{ type: "text", text: "missed reply" }] }],
        cursor: { previous: null, next: null }
      });
    }
    if (url.includes("/permission/") && url.endsWith("/reply")) return sendJson(res, 204, undefined);
    return sendJson(res, 404, { error: "not found" });
  }, async (baseUrl, captured) => {
    const adapter = new OpenCodeAdapter(new OpenCodeHttpClient({ baseUrl, password: "test-password" }));
    const events: AdapterEvent[] = [];
    const unsubscribe = adapter.onEvent((event) => events.push(event));

    await adapter.connect("ses-1");
    await waitFor(() => events.some((event) => event.type === "stream.closed"));
    assert.deepEqual(events.map((event) => event.type), ["execution", "text.delta", "permission.asked", "stream.closed"]);
    const asked = events.find((event) => event.type === "permission.asked");
    assert.equal(asked?.type === "permission.asked" && asked.action, "shell");
    assert.deepEqual(adapter.listPendingPermissions(), [{ sessionId: "ses-1", requestId: "perm-1" }]);
    assert.equal(captured.filter((entry) => entry.url.includes("/reply")).length, 0, "must not auto-approve");

    await adapter.resolvePermission("perm-1", "once");
    assert.deepEqual(adapter.listPendingPermissions(), []);
    const reply = captured.find((entry) => entry.url.includes("/reply"));
    assert.equal(JSON.parse(reply!.body).decision, "once");
    await assert.rejects(() => adapter.resolvePermission("perm-1", "reject"), /Unknown or resolved permission/);

    await adapter.reconnect("ses-1");
    await waitFor(() => events.some((event) => event.type === "reconciled"));
    assert.ok(events.some((event) => event.type === "reconciled" && event.texts.includes("missed reply")));
    assert.equal(eventConnections, 2);
    assert.ok(captured.some((entry) => entry.url === "/api/session/ses-1"));
    assert.ok(captured.some((entry) => entry.url.startsWith("/api/session/ses-1/message")));

    unsubscribe();
    adapter.close();
  });
});
