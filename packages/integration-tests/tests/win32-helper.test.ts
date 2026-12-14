import assert from "node:assert/strict";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

type Packet = Record<string, unknown>;
const HELPER = join("D:\\rohit1\\MAGI", "native-helper", "target", "x86_64-pc-windows-gnu", "release", "magi-win32-helper.exe");

class HelperClient {
  readonly child: ChildProcessWithoutNullStreams;
  readonly events: Packet[] = [];
  private readonly pending = new Map<string, { resolve: (packet: Packet) => void; reject: (error: Error) => void }>();
  private nextId = 0;

  constructor() {
    this.child = spawn(HELPER, [], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child.stdin.on("error", () => undefined);
    const lines = createInterface({ input: this.child.stdout });
    lines.on("line", (line) => {
      let packet: Packet;
      try { packet = JSON.parse(line) as Packet; } catch { return; }
      if (typeof packet.id === "string") {
        const waiting = this.pending.get(packet.id);
        if (waiting) { this.pending.delete(packet.id); waiting.resolve(packet); }
      } else {
        this.events.push(packet);
      }
    });
    this.child.on("exit", (code) => {
      for (const waiting of this.pending.values()) waiting.reject(new Error(`helper exited (${code}) before reply`));
      this.pending.clear();
    });
  }

  request(cmd: string, extra: Record<string, unknown> = {}): Promise<Packet> {
    const id = `it-${++this.nextId}`;
    return new Promise<Packet>((resolve, reject) => {
      if (this.child.exitCode !== null || this.child.stdin.destroyed) {
        reject(new Error(`helper stdin closed before ${cmd}`));
        return;
      }
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`helper timeout: ${cmd}`)); }, 15000);
      this.pending.set(id, {
        resolve: (packet) => { clearTimeout(timer); resolve(packet); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.child.stdin.write(`${JSON.stringify({ v: 1, id, cmd, ...extra })}\n`);
    });
  }
}

async function waitUntil(predicate: () => boolean, message: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
}

test("live magi-win32-helper: ready, telemetry sample, spawn/kill, clean shutdown", async () => {
  const client = new HelperClient();
  let shutdownSent = false;
  const childArgs = ["-e", "setInterval(() => {}, 1000)"];
  try {
    await waitUntil(() => client.events.some((event) => event.evt === "ready"), "missing helper ready event");
    const ready = client.events.find((event) => event.evt === "ready")!;
    assert.equal(ready.v, 1);
    assert.equal(ready.protocol, 1);
    assert.equal(ready.arch, "x86_64-pc-windows-gnu");
    const capabilities = ready.capabilities as Record<string, unknown>;
    assert.equal((capabilities.telemetry as Record<string, unknown>).dxgi, true);
    assert.equal(capabilities.jobObjects, true);

    const started = await client.request("telemetry.start", { intervalMs: 1000, includeGpu: true, includeProcesses: true });
    assert.equal(started.ok, true, JSON.stringify(started.error ?? ""));
    await waitUntil(() => client.events.some((event) => event.evt === "telemetry" && event.sample), "missing telemetry sample", 20000);
    const sample = client.events.find((event) => event.evt === "telemetry" && event.sample)!.sample as Record<string, unknown>;
    const cpu = sample.cpu as Record<string, unknown>;
    const memory = sample.memory as Record<string, unknown>;
    const gpus = sample.gpus as unknown[];
    assert.ok((cpu.logicalCpus as number) > 0);
    assert.ok((memory.totalBytes as number) > 0);
    assert.ok(Array.isArray(gpus) && gpus.length > 0, "expected a real GPU adapter sample");
    const gpu = gpus[0] as Record<string, unknown>;
    assert.equal(typeof gpu.name, "string");
    assert.ok(["dgpu", "igpu", "unknown"].includes(String(gpu.kind)));

    const spawned = await client.request("spawn", {
      procId: "it-child", exe: process.execPath, args: childArgs,
      cwd: tmpdir(), noWindow: true, graceful: { method: "none" },
    });
    assert.equal(spawned.ok, true, JSON.stringify(spawned.error ?? ""));
    assert.ok((spawned.pid as number) > 0);
    assert.equal(spawned.isolated, true);
    const status = await client.request("status");
    const procs = (status.procs ?? []) as Array<Record<string, unknown>>;
    assert.ok(procs.some((proc) => proc.procId === "it-child"));

    const killed = await client.request("kill", { all: true });
    assert.equal(killed.ok, true, JSON.stringify(killed.error ?? ""));
    const killedProcs = (killed.killed ?? []) as Array<Record<string, unknown>>;
    assert.ok(killedProcs.some((proc) => proc.procId === "it-child"));
    await waitUntil(() => client.events.some((event) => event.evt === "proc.exited" && event.procId === "it-child"), "missing proc.exited");

    await client.request("telemetry.stop");
    const remaining = await client.request("spawn", {
      procId: "it-shutdown", exe: process.execPath, args: childArgs,
      cwd: tmpdir(), noWindow: true, graceful: { method: "none" },
    });
    assert.equal(remaining.ok, true, JSON.stringify(remaining.error ?? ""));
    shutdownSent = true;
    const shutdown = await client.request("shutdown", { graceMs: 500 });
    assert.equal(shutdown.ok, true, JSON.stringify(shutdown.error ?? ""));
    assert.ok((shutdown.stopped as number) >= 1);
    await waitUntil(() => client.events.some((event) => event.evt === "proc.exited" && event.procId === "it-shutdown"), "missing shutdown proc.exited");
    await waitUntil(() => client.child.exitCode !== null, "helper did not exit");
    assert.equal(client.child.exitCode, 0);
  } finally {
    if (!shutdownSent && client.child.exitCode === null) {
      shutdownSent = true;
      await client.request("shutdown", { graceMs: 200 }).catch(() => undefined);
    }
    await waitUntil(() => client.child.exitCode !== null, "helper cleanup timeout", 5000).catch(() => undefined);
    if (client.child.exitCode === null) client.child.kill();
  }
});
