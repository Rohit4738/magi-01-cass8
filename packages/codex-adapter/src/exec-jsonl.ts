import type { AdapterEvent, TurnStatus } from "./types.ts";
import { redactValue } from "./redact.ts";

export interface ExecJsonlContext { taskId: string; threadId?: string; turnId?: string }

export function parseExecJsonlLine(line: string, context: ExecJsonlContext): AdapterEvent[] {
  const source = line.trim();
  if (!source) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(source); }
  catch { return [{ type: "adapter.error", taskId: context.taskId, code: "INVALID_JSONL", message: "Codex emitted a malformed JSONL record." }]; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const record = parsed as Record<string, unknown>;
  const type = typeof record.type === "string" ? record.type : "";
  const taskId = context.taskId;
  const threadId = typeof record.thread_id === "string" ? record.thread_id : context.threadId ?? "";
  const turnId = typeof record.turn_id === "string" ? record.turn_id : context.turnId ?? `exec:${context.taskId}`;
  const safe = redactValue(record);
  const events: AdapterEvent[] = [];
  if (type === "thread.started" && threadId) events.push({ type: "task.started", taskId, threadId });
  else if (type === "turn.started" && threadId) events.push({ type: "turn.started", taskId, threadId, turnId });
  else if ((type === "item.agentMessage.delta" || type === "item/agentMessage/delta") && threadId && turnId && typeof record.delta === "string") {
    events.push({ type: "message.delta", taskId, threadId, turnId, text: String(redactValue(record.delta)) });
  } else if ((type === "turn.completed" || type === "turn.failed") && threadId) {
    const rawStatus = (record.status ?? (record.turn as Record<string, unknown> | undefined)?.status);
    const status: TurnStatus = type === "turn.failed" ? "failed" : rawStatus === "completed" ? "completed" : rawStatus === "interrupted" ? "interrupted" : "failed";
    const error = record.error && typeof record.error === "object" && typeof (record.error as Record<string, unknown>).message === "string"
      ? String((redactValue(record.error) as Record<string, unknown>).message) : undefined;
    events.push({ type: "turn.completed", taskId, threadId, turnId, status, ...(error ? { error } : status === "failed" ? { error: "Codex exec turn failed or returned an unknown status." } : {}) });
  } else if (type === "item.started" || type === "item.completed" || type === "item.updated") {
    const item = redactValue(record.item ?? record);
    events.push({ type: "item", taskId, threadId, turnId, item, state: type === "item.started" ? "started" : type === "item.updated" ? "updated" : "completed" });
  } else if (type === "error") {
    const detail = typeof (safe as Record<string, unknown>).message === "string" ? (safe as Record<string, unknown>).message : "Codex exec reported an error.";
    events.push({ type: "adapter.error", taskId, code: type.toUpperCase().replaceAll(".", "_"), message: String(detail) });
  }
  return events;
}

export function parseExecJsonl(text: string, context: ExecJsonlContext): AdapterEvent[] {
  let rolling = { ...context };
  const events: AdapterEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) {
      try {
        const record = JSON.parse(line) as Record<string, unknown>;
        if (typeof record.thread_id === "string") rolling.threadId = record.thread_id;
      } catch { /* parseExecJsonlLine emits the safe malformed-record event */ }
    }
    events.push(...parseExecJsonlLine(line, rolling));
  }
  return events;
}
