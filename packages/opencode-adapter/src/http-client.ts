import type { ClientOptions, PermissionDecision, SessionMode, SessionOptions } from "./types.ts";

export class OpenCodeApiError extends Error {
  readonly status: number;

  constructor(status: number, detail: string) {
    super(`opencode API ${status}: ${detail}`.slice(0, 500));
    this.name = "OpenCodeApiError";
    this.status = status;
  }
}

interface RequestOptions {
  body?: unknown;
  directory?: string;
  query?: Record<string, string>;
}

export class OpenCodeHttpClient {
  private readonly base: string;
  private readonly authorization: string;
  private readonly directory: string | undefined;

  constructor(options: ClientOptions) {
    if (!/^https?:\/\//i.test(options.baseUrl)) throw new Error("baseUrl must be an http(s) URL");
    this.base = options.baseUrl.replace(/\/+$/, "");
    this.authorization = `Basic ${Buffer.from(`opencode:${options.password}`, "utf8").toString("base64")}`;
    this.directory = options.directory;
  }

  private url(path: string, options: RequestOptions): URL {
    const url = new URL(`${this.base}${path}`);
    const directory = options.directory ?? this.directory;
    if (directory !== undefined) url.searchParams.set("location[directory]", directory);
    for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
    return url;
  }

  private async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = { Authorization: this.authorization };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(this.url(path, options), {
      method,
      headers,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {})
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new OpenCodeApiError(response.status, detail);
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }

  /** Create or resume a session; an existing `id` is returned unchanged by the server. */
  async openSession(options: SessionOptions): Promise<string> {
    if (options.mode !== "plan" && options.mode !== "build") throw new Error("mode must be plan or build");
    const body: Record<string, unknown> = { agent: options.mode };
    if (options.id !== undefined) body.id = options.id;
    if (options.title !== undefined) body.title = options.title;
    if (options.model !== undefined) body.model = options.model;
    const directory = options.directory ?? this.directory;
    if (directory !== undefined) body.location = { directory };
    const response = await this.request<{ data?: { id?: string }; id?: string }>("POST", "/api/session", { body });
    const id = response.data?.id ?? response.id;
    if (!id) throw new Error("opencode createSession response has no session id");
    return id;
  }

  async createSession(options: Omit<SessionOptions, "id">): Promise<string> {
    return this.openSession(options);
  }

  async resumeSession(id: string, mode: SessionMode, directory?: string): Promise<string> {
    return this.openSession(directory === undefined ? { id, mode } : { id, mode, directory });
  }

  async sendPrompt(sessionId: string, text: string, id?: string): Promise<void> {
    const body: Record<string, unknown> = { text };
    if (id !== undefined) body.id = id;
    await this.request("POST", `/api/session/${encodeURIComponent(sessionId)}/prompt`, { body });
  }

  /** Returns false when nothing was running. `resume=false` keeps queued input parked. */
  async interrupt(sessionId: string): Promise<boolean> {
    const response = await this.request<{ interrupted?: boolean }>(
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/interrupt`,
      { query: { resume: "false" } }
    );
    return response.interrupted === true;
  }

  /** Opens the filtered SSE stream. The caller owns the response body and AbortSignal. */
  async openEventStream(types: string[], signal: AbortSignal): Promise<Response> {
    const response = await fetch(this.url("/api/event", { query: { types: types.join(",") } }), {
      headers: { Authorization: this.authorization, Accept: "text/event-stream" },
      signal
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new OpenCodeApiError(response.status, detail);
    }
    return response;
  }

  async getUsageLimits(): Promise<unknown | null> {
    const response = await this.request<{ data?: unknown | null }>("GET", "/api/experimental/usage/limits");
    return response.data ?? null;
  }

  async getSession(sessionId: string): Promise<Record<string, unknown>> {
    const response = await this.request<{ data: Record<string, unknown> }>("GET", `/api/session/${encodeURIComponent(sessionId)}`);
    return response.data;
  }

  async listMessages(sessionId: string, limit?: number): Promise<unknown[]> {
    const query = limit === undefined ? {} : { limit: String(limit) };
    const response = await this.request<{ data: unknown[] }>(
      "GET",
      `/api/session/${encodeURIComponent(sessionId)}/message`,
      { query }
    );
    return response.data;
  }

  /** Never called automatically: only an explicit MAGI decision reaches this method. */
  async replyPermission(sessionId: string, requestId: string, decision: PermissionDecision): Promise<void> {
    if (decision !== "once" && decision !== "always" && decision !== "reject") {
      throw new Error("decision must be once, always, or reject");
    }
    await this.request(
      "POST",
      `/api/session/${encodeURIComponent(sessionId)}/permission/${encodeURIComponent(requestId)}/reply`,
      { body: { decision } }
    );
  }
}
