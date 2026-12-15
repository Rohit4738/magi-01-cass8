import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import { evaluateOpenCodeQuota, type OpenCodeUsageLimits } from './quotaStateMachine';
import type { QuotaState } from '../types';

export interface OpenCodeServerInfo {
  url: string;
  password: string;
  pid: number | undefined;
}

export interface OpenCodeSessionOptions {
  title: string;
  directory: string;
  mode: 'plan' | 'build';
  model?: string;
}

export class OpenCodeAdapter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private server: OpenCodeServerInfo | null = null;
  private quotaState: QuotaState = 'N/A';
  private quotaDetail = 'Not connected';
  private consecutive429 = 0;
  private activeSessionId: string | null = null;
  private turnInFlight = false;

  constructor(private readonly cliPath: string) {}

  isRunning(): boolean {
    return this.proc !== null && this.server !== null;
  }

  isTurnRunning(): boolean {
    return this.turnInFlight;
  }

  getQuota(): { state: QuotaState; detail: string } {
    return { state: this.quotaState, detail: this.quotaDetail };
  }

  private authHeader(): string {
    if (!this.server) throw new Error('OpenCode server not started');
    const encoded = Buffer.from(`opencode:${this.server.password}`, 'utf-8').toString('base64');
    return `Basic ${encoded}`;
  }

  async startServer(timeoutMs = 12000): Promise<OpenCodeServerInfo> {
    if (this.server) return this.server;
    if (!fs.existsSync(this.cliPath)) {
      throw new Error(`OpenCode CLI not found at ${this.cliPath}`);
    }

    return new Promise((resolve, reject) => {
      const child = spawn(this.cliPath, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
        windowsHide: true,
        env: {
          ...process.env,
          OPENCODE_DISABLE_AUTOUPDATE: '1'
        }
      });
      this.proc = child;

      let url: string | null = null;
      let password: string | null = null;
      let buffer = '';
      let rawOutput = '';
      let settled = false;

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          this.stopServer();
          reject(new Error('Timed out waiting for opencode serve startup'));
        }
      }, timeoutMs);

      const onData = (chunk: Buffer) => {
        const text = chunk.toString('utf-8');
        rawOutput += text;
        buffer += text;
        let nlIdx: number;
        while ((nlIdx = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          const urlMatch = line.match(/server listening on (http:\/\/\S+)/i);
          const pwMatch = line.match(/server password (\S+)/i);
          if (urlMatch?.[1]) url = urlMatch[1].replace(/\/$/, '');
          if (pwMatch?.[1]) password = pwMatch[1];

          if (url && password && !settled) {
            settled = true;
            clearTimeout(timer);
            this.server = { url, password, pid: child.pid };
            resolve(this.server);
          }
        }
      };

      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('error', (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        this.proc = null;
        this.server = null;
        if (!settled) {
          settled = true;
          reject(new Error(`opencode serve exited early (code ${code ?? 'null'}): ${rawOutput.trim().slice(0, 300)}`));
        }
      });
    });
  }

  async pollQuota(directory: string): Promise<{ state: QuotaState; detail: string }> {
    if (!this.server) return { state: 'N/A', detail: 'Server offline' };

    const url = `${this.server.url}/api/experimental/usage/limits?location[directory]=${encodeURIComponent(directory)}`;
    try {
      const res = await fetch(url, {
        headers: { Authorization: this.authHeader() }
      });

      let limitsData: OpenCodeUsageLimits | null = null;
      if (res.ok) {
        const body = (await res.json()) as { data?: OpenCodeUsageLimits | null };
        limitsData = body.data ?? null;
      }

      const evaluated = evaluateOpenCodeQuota({
        limitsData,
        endpointStatus: res.status,
        recentRetry429: false,
        consecutive429Count: this.consecutive429,
        saw402: false,
        previousState: this.quotaState
      });
      this.quotaState = evaluated.state;
      this.quotaDetail = evaluated.detail;
      return { state: this.quotaState, detail: this.quotaDetail };
    } catch (err) {
      this.quotaState = 'STALE';
      this.quotaDetail = err instanceof Error ? err.message : 'Quota fetch failed';
      return { state: this.quotaState, detail: this.quotaDetail };
    }
  }

  async createSession(opts: OpenCodeSessionOptions): Promise<string> {
    if (!this.server) throw new Error('OpenCode server not running');
    const res = await fetch(`${this.server.url}/api/session`, {
      method: 'POST',
      headers: {
        Authorization: this.authHeader(),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title: opts.title,
        agent: opts.mode,
        model: opts.model,
        location: { directory: opts.directory }
      })
    });
    if (!res.ok) {
      throw new Error(`OpenCode createSession failed (${res.status})`);
    }
    const body = (await res.json()) as { id?: string; data?: { id?: string } };
    const id = body.data?.id ?? body.id;
    if (!id) throw new Error('OpenCode createSession did not return session id');
    return id;
  }

  async interruptSession(sessionId: string): Promise<void> {
    if (!this.server) return;
    await fetch(`${this.server.url}/api/session/${encodeURIComponent(sessionId)}/interrupt?resume=false`, {
      method: 'POST',
      headers: { Authorization: this.authHeader() }
    });
    this.turnInFlight = false;
  }

  async runPrompt(
    opts: OpenCodeSessionOptions & {
      prompt: string;
      onToolEvent?: (ev: {
        tool: string;
        command: string;
        status: 'RUNNING' | 'DONE' | 'ERROR';
        detail: string;
      }) => void;
    }
  ): Promise<{ sessionId: string; status: number; responseText: string }> {
    if (!this.server) throw new Error('OpenCode server not running');
    this.turnInFlight = true;
    try {
      const sessionId = await this.createSession(opts);
      this.activeSessionId = sessionId;
      const res = await fetch(`${this.server.url}/api/session/${encodeURIComponent(sessionId)}/prompt`, {
        method: 'POST',
        headers: {
          Authorization: this.authHeader(),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ text: opts.prompt })
      });
      await fetch(`${this.server.url}/api/experimental/session/${encodeURIComponent(sessionId)}/wait`, {
        method: 'POST',
        headers: { Authorization: this.authHeader() }
      });

      let responseText = '';
      const msgRes = await fetch(`${this.server.url}/api/session/${encodeURIComponent(sessionId)}/message`, {
        headers: { Authorization: this.authHeader() }
      });
      if (msgRes.ok) {
        const parsed = (await msgRes.json()) as {
          data?: Array<{
            type?: string;
            content?: Array<{
              type?: string;
              text?: string;
              name?: string;
              toolName?: string;
              input?: Record<string, unknown>;
              state?: string;
            }>;
          }>;
        };
        const assistantMsgs = (parsed.data ?? []).filter((m) => m.type === 'assistant');
        const allText: string[] = [];
        const allReasoning: string[] = [];

        for (const msg of assistantMsgs) {
          for (const part of msg.content ?? []) {
            if (part.type === 'text' && part.text) allText.push(part.text);
            else if (part.type === 'reasoning' && part.text) allReasoning.push(part.text);
            else if (part.type && /tool/i.test(part.type)) {
              const tName = part.name ?? part.toolName ?? part.type;
              const cmdStr =
                typeof part.input?.command === 'string'
                  ? part.input.command
                  : typeof part.input?.filePath === 'string'
                    ? part.input.filePath
                    : JSON.stringify(part.input ?? {}).slice(0, 140);
              opts.onToolEvent?.({
                tool: tName,
                command: cmdStr || tName,
                status: part.state === 'error' ? 'ERROR' : 'DONE',
                detail: `OpenCode (${opts.mode})`
              });
            }
          }
        }
        responseText = (allText.length > 0 ? allText : allReasoning).join('\n').trim();
      }

      return { sessionId, status: res.status, responseText };
    } finally {
      this.turnInFlight = false;
    }
  }

  getPid(): number | undefined {
    return this.server?.pid;
  }

  stopServer(): void {
    if (this.turnInFlight && this.activeSessionId && this.server) {
      void this.interruptSession(this.activeSessionId).catch(() => {});
    }
    this.turnInFlight = false;
    this.activeSessionId = null;
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    this.server = null;
  }
}
