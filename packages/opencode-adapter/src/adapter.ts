import { OpenCodeHttpClient } from "./http-client.ts";
import { decodeEvent, parseSse } from "./sse.ts";
import type { AdapterEvent, PermissionDecision } from "./types.ts";

const WATCHED_EVENTS = [
  "session.text.delta",
  "session.reasoning.delta",
  "session.retry.scheduled",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "permission.asked"
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class OpenCodeAdapter {
  private readonly client: OpenCodeHttpClient;
  private readonly listeners = new Set<(event: AdapterEvent) => void>();
  private readonly pending = new Map<string, string>();
  private stream: AbortController | null = null;

  constructor(client: OpenCodeHttpClient) {
    this.client = client;
  }

  onEvent(listener: (event: AdapterEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AdapterEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  listPendingPermissions(): Array<{ sessionId: string; requestId: string }> {
    return [...this.pending].map(([requestId, sessionId]) => ({ requestId, sessionId }));
  }

  /** The only path that answers a permission request; no automatic approval exists. */
  async resolvePermission(requestId: string, decision: PermissionDecision): Promise<void> {
    const sessionId = this.pending.get(requestId);
    if (sessionId === undefined) throw new Error(`Unknown or resolved permission ${requestId}`);
    await this.client.replyPermission(sessionId, requestId, decision);
    this.pending.delete(requestId);
  }

  async connect(sessionId: string): Promise<void> {
    this.close();
    const controller = new AbortController();
    this.stream = controller;
    const response = await this.client.openEventStream(WATCHED_EVENTS, controller.signal);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("opencode /api/event returned no body");
    void this.consume(sessionId, reader, controller);
  }

  private async consume(sessionId: string, reader: ReadableStreamDefaultReader<Uint8Array>, controller: AbortController): Promise<void> {
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const { frames, remainder } = parseSse(buffer);
        buffer = remainder;
        for (const frame of frames) {
          const event = decodeEvent(frame);
          if (event === null || ("sessionId" in event && event.sessionId !== sessionId)) continue;
          if (event.type === "permission.asked") this.pending.set(event.requestId, event.sessionId);
          this.emit(event);
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        this.emit({ type: "adapter.error", message: error instanceof Error ? error.message : "event stream failed" });
      }
    } finally {
      if (this.stream === controller) this.stream = null;
      if (!controller.signal.aborted) this.emit({ type: "stream.closed", sessionId });
    }
  }

  /** shortcut: replays the full message list, so text already streamed may repeat; add ordinal dedup if sinks are not idempotent. */
  async reconcile(sessionId: string): Promise<{ info: Record<string, unknown>; texts: string[] }> {
    const info = await this.client.getSession(sessionId);
    const messages = await this.client.listMessages(sessionId, 50);
    const texts: string[] = [];
    for (const message of messages) {
      if (!isRecord(message) || !Array.isArray(message.parts)) continue;
      for (const part of message.parts) {
        if (isRecord(part) && part.type === "text" && typeof part.text === "string") texts.push(part.text);
      }
    }
    this.emit({ type: "reconciled", sessionId, texts });
    return { info, texts };
  }

  async reconnect(sessionId: string): Promise<void> {
    await this.reconcile(sessionId);
    await this.connect(sessionId);
  }

  sendPrompt(sessionId: string, text: string, id?: string): Promise<void> {
    return this.client.sendPrompt(sessionId, text, id);
  }

  interrupt(sessionId: string): Promise<boolean> {
    return this.client.interrupt(sessionId);
  }

  getUsageLimits(): Promise<unknown | null> {
    return this.client.getUsageLimits();
  }

  close(): void {
    this.stream?.abort();
    this.stream = null;
  }
}
