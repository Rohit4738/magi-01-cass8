import type { AdapterEvent } from "./types.ts";

export interface SseFrame {
  event?: string;
  data: string;
  id?: string;
}

export function parseSse(text: string): { frames: SseFrame[]; remainder: string } {
  const normalized = text.replace(/\r\n/g, "\n");
  const boundary = normalized.lastIndexOf("\n\n");
  if (boundary < 0) return { frames: [], remainder: normalized };

  const frames: SseFrame[] = [];
  for (const block of normalized.slice(0, boundary).split("\n\n")) {
    let data = "";
    let event: string | undefined;
    let id: string | undefined;
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? "" : line.slice(colon + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "data") data += data ? `\n${value}` : value;
      else if (field === "event") event = value;
      else if (field === "id") id = value;
    }
    if (data) {
      frames.push({
        data,
        ...(event !== undefined ? { event } : {}),
        ...(id !== undefined ? { id } : {})
      });
    }
  }
  return { frames, remainder: normalized.slice(boundary + 2) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

/** Maps only the event types MAGI consumes; everything else is ignored. */
export function decodeEvent(frame: SseFrame): AdapterEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(frame.data);
  } catch {
    return { type: "adapter.error", message: "Malformed SSE event data" };
  }
  if (!isRecord(parsed)) return null;
  const type = text(parsed.type) ?? frame.event;
  if (type === undefined) return null;
  const data = isRecord(parsed.data) ? parsed.data : {};
  const sessionId = text(data.sessionID);
  if (sessionId === undefined) return null;

  if (type === "session.text.delta" || type === "session.reasoning.delta") {
    const messageId = text(data.assistantMessageID);
    const ordinal = number(data.ordinal);
    const delta = text(data.delta);
    if (messageId === undefined || ordinal === undefined || delta === undefined) return null;
    return type === "session.text.delta"
      ? { type: "text.delta", sessionId, messageId, ordinal, text: delta }
      : { type: "reasoning.delta", sessionId, messageId, ordinal, text: delta };
  }

  if (type === "session.retry.scheduled") {
    const attempt = number(data.attempt);
    const at = number(data.at);
    if (attempt === undefined || at === undefined) return null;
    const errorData = isRecord(data.error) ? data.error : {};
    const error = text(errorData.message) ?? text(data.error);
    return { type: "retry.scheduled", sessionId, attempt, at, ...(error !== undefined ? { error } : {}) };
  }

  if (type.startsWith("session.execution.")) {
    const status = type.slice("session.execution.".length);
    if (status !== "started" && status !== "succeeded" && status !== "failed" && status !== "interrupted") return null;
    if (status === "failed") {
      const errorData = isRecord(data.error) ? data.error : {};
      const error = text(errorData.message) ?? text(data.error) ?? "execution failed";
      return { type: "execution", sessionId, status, error };
    }
    const reason = text(data.reason);
    return { type: "execution", sessionId, status, ...(reason !== undefined ? { reason } : {}) };
  }

  if (type === "permission.asked") {
    const requestId = text(data.id);
    const action = text(data.action);
    if (requestId === undefined || action === undefined) return null;
    const resources = Array.isArray(data.resources) ? data.resources.filter((item): item is string => typeof item === "string") : [];
    const message = text(data.message);
    return { type: "permission.asked", sessionId, requestId, action, resources, ...(message !== undefined ? { message } : {}) };
  }

  return null;
}
