import assert from "node:assert/strict";
import { test } from "node:test";
import { OpenCodeApiError, OpenCodeHttpClient } from "../src/http-client.ts";
import { bodyOf, sendJson, withMockServer } from "./helpers.ts";

const EXPECTED_AUTH = `Basic ${Buffer.from("opencode:test-password", "utf8").toString("base64")}`;

test("Basic auth is sent and plan/build/resume map to the documented session body", async () => {
  await withMockServer((req, res, captured) => {
    if (!req.url?.startsWith("/api/session?")) return sendJson(res, 404, { error: "not found" });
    const body = bodyOf(captured[captured.length - 1]!);
    const id = typeof body.id === "string" ? body.id : body.agent === "plan" ? "ses-plan" : "ses-build";
    sendJson(res, 200, { data: { id } });
  }, async (baseUrl, captured) => {
    const client = new OpenCodeHttpClient({ baseUrl, password: "test-password", directory: "D:\\work" });
    assert.equal(await client.createSession({ mode: "plan", title: "plan task" }), "ses-plan");
    assert.equal(await client.createSession({ mode: "build" }), "ses-build");
    assert.equal(await client.resumeSession("ses-existing", "build"), "ses-existing");

    assert.equal(captured.length, 3);
    assert.ok(captured.every((entry) => entry.authorization === EXPECTED_AUTH));
    const [plan, build, resumed] = captured.map(bodyOf);
    assert.equal(plan!.agent, "plan");
    assert.equal(plan!.title, "plan task");
    assert.deepEqual(plan!.location, { directory: "D:\\work" });
    assert.equal(build!.agent, "build");
    assert.equal(resumed!.id, "ses-existing");
    assert.equal(resumed!.agent, "build");
  });
});

test("wrong credentials surface as OpenCodeApiError with the HTTP status", async () => {
  await withMockServer((_req, res) => {
    sendJson(res, 401, { error: "Unauthorized" });
  }, async (baseUrl) => {
    const client = new OpenCodeHttpClient({ baseUrl, password: "wrong" });
    await assert.rejects(
      () => client.createSession({ mode: "build" }),
      (error: unknown) => error instanceof OpenCodeApiError && error.status === 401
    );
  });
});

test("prompt, interrupt, usage limits, and permission reply use the documented routes", async () => {
  await withMockServer((req, res, captured) => {
    const url = req.url ?? "";
    if (url.startsWith("/api/session/ses-1/prompt")) return sendJson(res, 200, { data: {} });
    if (url.startsWith("/api/session/ses-1/interrupt")) return sendJson(res, 200, { interrupted: true });
    if (url.startsWith("/api/experimental/usage/limits")) {
      return sendJson(res, 200, { location: { directory: "D:\\work" }, data: { allowed: true } });
    }
    if (url.startsWith("/api/session/ses-1/permission/perm-1/reply")) return sendJson(res, 204, undefined);
    return sendJson(res, 404, { error: "not found" });
  }, async (baseUrl, captured) => {
    const client = new OpenCodeHttpClient({ baseUrl, password: "test-password", directory: "D:\\work" });
    await client.sendPrompt("ses-1", "do the task", "msg-1");
    assert.equal(await client.interrupt("ses-1"), true);
    assert.deepEqual(await client.getUsageLimits(), { allowed: true });
    await client.replyPermission("ses-1", "perm-1", "reject");

    const prompt = captured.find((entry) => entry.url.startsWith("/api/session/ses-1/prompt"));
    assert.deepEqual(bodyOf(prompt!), { text: "do the task", id: "msg-1" });
    const interrupt = captured.find((entry) => entry.url.includes("/interrupt"));
    assert.equal(interrupt!.url, "/api/session/ses-1/interrupt?location%5Bdirectory%5D=D%3A%5Cwork&resume=false");
    const limits = captured.find((entry) => entry.url.startsWith("/api/experimental/usage/limits"));
    assert.equal(new URL(`http://x${limits!.url}`).searchParams.get("location[directory]"), "D:\\work");
    const reply = captured.find((entry) => entry.url.includes("/reply"));
    assert.deepEqual(bodyOf(reply!), { decision: "reject" });
    await assert.rejects(
      () => client.replyPermission("ses-1", "perm-1", "approve" as "once"),
      /decision must be once, always, or reject/
    );
  });
});
