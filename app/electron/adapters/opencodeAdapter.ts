import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
    const encoded = Buffer.from(`:${this.server.password}`, 'utf-8').toString('base64');
    return `Basic ${encoded}`;
  }

  async startServer(timeoutMs = 10000): Promise<OpenCodeServerInfo> {
    if (this.server) return this.server;
    if (!fs.existsSync(this.cliPath)) {
      throw new Error(`OpenCode CLI not found at ${this.cliPath}`);
    }

    const xdgDir = path.join(os.tmpdir(), 'magi-opencode-serve');
    fs.mkdirSync(xdgDir, { recursive: true });

    return new Promise((resolve, reject) => {
      const child = spawn(this.cliPath, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
        windowsHide: true,
        env: {
          ...process.env,
          XDG_DATA_HOME: xdgDir,
          XDG_STATE_HOME: xdgDir,
          XDG_CONFIG_HOME: xdgDir,
          OPENCODE_DISABLE_AUTOUPDATE: '1'
        }
      });
      this.proc = child;

      let url: string | null = null;
      let password: string | null = null;
      let buffer = '';

      const timer = setTimeout(() => {
        this.stopServer();
        reject(new Error('Timed out waiting for opencode serve startup'));
      }, timeoutMs);

      const onData = (chunk: Buffer) => {
        buffer += chunk.toString('utf-8');
        const urlMatch = buffer.match(/server listening on (http:\/\/[^\s]+)/i);
        const pwMatch = buffer.match(/server password ([^\s]+)/i);
        if (urlMatch?.[1]) url = urlMatch[1].replace(/\/$/, '');
        if (pwMatch?.[1]) password = pwMatch[1];

        if (url && password) {
          clearTimeout(timer);
          this.server = { url, password, pid: child.pid };
          resolve(this.server);
        }
      };

      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.on('exit', () => {
        clearTimeout(timer);
        this.proc = null;
        this.server = null;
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
    const data = (await res.json()) as { id: string };
    return data.id;
  }

  async interruptSession(sessionId: string): Promise<void> {
    if (!this.server) return;
    await fetch(`${this.server.url}/api/session/${encodeURIComponent(sessionId)}/interrupt?resume=false`, {
      method: 'POST',
      headers: { Authorization: this.authHeader() }
    });
    this.turnInFlight = false;
  }

  async runPrompt(opts: OpenCodeSessionOptions & { prompt: string }): Promise<{ sessionId: string; status: number }> {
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
      return { sessionId, status: res.status };
    } finally {
      this.turnInFlight = false;
    }
  }

  stopServer(): void {
    if (this.activeSessionId && this.server) {
      void this.interruptSession(this.activeSessionId);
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
