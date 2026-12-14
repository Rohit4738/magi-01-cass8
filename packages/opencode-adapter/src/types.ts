export type SessionMode = "plan" | "build";
export type PermissionDecision = "once" | "always" | "reject";

export interface ClientOptions {
  /** Base URL of `opencode serve`, e.g. http://127.0.0.1:4096. */
  baseUrl: string;
  /** Password printed by `opencode serve`; sent as HTTP Basic with an empty user. */
  password: string;
  /** Location directory sent as `location[directory]`; omit to use the server default. */
  directory?: string;
}

export interface SessionOptions {
  mode: SessionMode;
  title?: string;
  model?: string;
  /** Supply an existing session ID to resume instead of creating a new session. */
  id?: string;
  directory?: string;
}

export type AdapterEvent =
  | { type: "text.delta"; sessionId: string; messageId: string; ordinal: number; text: string }
  | { type: "reasoning.delta"; sessionId: string; messageId: string; ordinal: number; text: string }
  | { type: "retry.scheduled"; sessionId: string; attempt: number; at: number; error?: string }
  | { type: "execution"; sessionId: string; status: "started" | "succeeded" | "failed" | "interrupted"; error?: string; reason?: string }
  | { type: "permission.asked"; sessionId: string; requestId: string; action: string; resources: string[]; message?: string }
  | { type: "reconciled"; sessionId: string; texts: string[] }
  | { type: "stream.closed"; sessionId: string }
  | { type: "adapter.error"; message: string };
