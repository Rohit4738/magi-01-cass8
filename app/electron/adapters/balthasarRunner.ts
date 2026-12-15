import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import type { QuotaState } from '../types';

export interface BalthasarRunResult {
  ok: boolean;
  outputText: string;
  conversationId?: string;
  totalTokens?: number;
  durationSeconds?: number;
  error?: string;
  authRequired?: boolean;
}

export function extractJsonObject(raw: string): unknown | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    // Continue searching code fences or object bounds
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1]);
    } catch {
      // Fall through to brace scan
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    try {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    } catch {
      return null;
    }
  }
  return null;
}

export function parseAgyUsageOutput(raw: string): { state: QuotaState; detail: string } {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return { state: 'N/A', detail: 'agy usage returned empty output' };
  }
  if (/not logged in|login|unauthorized|unauthenticated/i.test(raw)) {
    return { state: 'AUTH', detail: 'Run `agy login` to authenticate Antigravity CLI' };
  }

  const entries: Array<{ label: string; pctLeft: number }> = [];
  for (const line of lines) {
    const pctMatch = line.match(/(\d{1,3})%/);
    if (!pctMatch?.[1]) continue;
    const pctLeft = Number(pctMatch[1]);
    if (!Number.isFinite(pctLeft)) continue;
    const label = /five\s*hour/i.test(line)
      ? '5h'
      : /weekly/i.test(line)
        ? 'Weekly'
        : line.split(/\t+/)[1] ?? 'Limit';
    entries.push({ label, pctLeft });
  }

  if (entries.length === 0) {
    return { state: 'N/A', detail: lines[0] ?? 'agy CLI ready' };
  }

  const minRemaining = Math.min(...entries.map((e) => e.pctLeft));
  const detail = entries.map((e) => `${e.label} ${e.pctLeft}% left`).join(' · ');
  if (minRemaining <= 0) {
    return { state: 'DEPLETED', detail };
  }
  if (minRemaining <= 20) {
    return { state: 'QUOTA_WARNING', detail };
  }
  return { state: 'NORMAL', detail };
}

export class BalthasarRunner {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private running = false;
  private quotaState: QuotaState = 'N/A';
  private quotaDetail = 'Not polled';
  private lastUsage: { totalTokens?: number; durationSec?: number } | null = null;

  constructor(private cliPath: string | null) {}

  setCliPath(cliPath: string | null): void {
    this.cliPath = cliPath;
  }

  isAvailable(): boolean {
    return Boolean(this.cliPath && fs.existsSync(this.cliPath));
  }

  isExecuting(): boolean {
    return this.running;
  }

  getQuota(): { state: QuotaState; detail: string } {
    return { state: this.quotaState, detail: this.quotaDetail };
  }

  getLastUsage(): { totalTokens?: number; durationSec?: number } | null {
    return this.lastUsage;
  }

  async pollUsage(): Promise<{ state: QuotaState; detail: string }> {
    if (!this.cliPath || !fs.existsSync(this.cliPath)) {
      this.quotaState = 'N/A';
      this.quotaDetail = 'Install agy CLI for live BALTHASAR quota & control';
      return this.getQuota();
    }

    return new Promise((resolve) => {
      const child = spawn(this.cliPath!, ['usage'], { windowsHide: true });
      child.stdin.end();
      let out = '';
      let errOut = '';
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // Ignore timeout kill failures
        }
        resolve(this.getQuota());
      }, 25_000);

      child.stdout.on('data', (c: Buffer) => {
        out += c.toString('utf-8');
      });
      child.stderr.on('data', (c: Buffer) => {
        errOut += c.toString('utf-8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        this.quotaState = 'N/A';
        this.quotaDetail = err.message;
        resolve(this.getQuota());
      });
      child.on('close', () => {
        clearTimeout(timer);
        const parsed = parseAgyUsageOutput(`${out}\n${errOut}`);
        this.quotaState = parsed.state;
        this.quotaDetail = parsed.detail;
        resolve(parsed);
      });
    });
  }

  async runPrompt(
    projectRoot: string,
    prompt: string,
    opts?: { mode?: 'plan' | 'auto' | 'accept-edits'; timeoutMs?: number }
  ): Promise<BalthasarRunResult> {
    if (this.running) {
      return { ok: false, outputText: '', error: 'BALTHASAR agy turn already in flight' };
    }
    if (!this.cliPath || !fs.existsSync(this.cliPath)) {
      return { ok: false, outputText: '', error: 'Antigravity CLI (agy.exe) not resolved' };
    }

    const mode = opts?.mode ?? 'plan';
    const timeoutMs = opts?.timeoutMs ?? 240_000;
    const args = ['-p', prompt, '--mode', mode, '--output-format', 'json'];
    if (mode !== 'plan') {
      args.push('--dangerously-skip-permissions');
    }

    this.running = true;
    return new Promise((resolve) => {
      const child = spawn(this.cliPath!, args, {
        cwd: projectRoot && fs.existsSync(projectRoot) ? projectRoot : undefined,
        windowsHide: true
      });
      child.stdin.end();
      this.proc = child;

      let stdoutBuf = '';
      let stderrBuf = '';
      let finished = false;

      const timer = setTimeout(() => {
        if (!finished) {
          finished = true;
          this.stop();
          resolve({ ok: false, outputText: stdoutBuf.trim(), error: 'BALTHASAR agy execution timed out' });
        }
      }, timeoutMs);

      child.stdout.on('data', (c: Buffer) => {
        stdoutBuf += c.toString('utf-8');
      });
      child.stderr.on('data', (c: Buffer) => {
        stderrBuf += c.toString('utf-8');
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        this.proc = null;
        this.running = false;
        if (!finished) {
          finished = true;
          resolve({ ok: false, outputText: '', error: err.message });
        }
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        this.proc = null;
        this.running = false;
        if (finished) return;
        finished = true;

        const combinedErr = stderrBuf.trim();
        if (/not logged in|agy login|authentication/i.test(`${stdoutBuf}\n${combinedErr}`)) {
          this.quotaState = 'AUTH';
          this.quotaDetail = 'Run `agy login` to authenticate Antigravity CLI';
          resolve({
            ok: false,
            outputText: '',
            authRequired: true,
            error: combinedErr || 'Antigravity CLI needs sign-in (`agy login`)'
          });
          return;
        }

        const parsed = extractJsonObject(stdoutBuf) as {
          conversation_id?: string;
          status?: string;
          response?: string;
          duration_seconds?: number;
          usage?: { total_tokens?: number };
          error?: string;
        } | null;

        if (parsed && typeof parsed.response === 'string') {
          const ok = code === 0 && (!parsed.status || parsed.status === 'SUCCESS');
          this.lastUsage = {
            totalTokens: parsed.usage?.total_tokens,
            durationSec: parsed.duration_seconds
          };
          resolve({
            ok,
            outputText: parsed.response.trim(),
            conversationId: parsed.conversation_id,
            totalTokens: parsed.usage?.total_tokens,
            durationSeconds: parsed.duration_seconds,
            error: ok ? undefined : parsed.error ?? (combinedErr || `agy exited (${code ?? 'null'})`)
          });
          return;
        }

        const rawText = stdoutBuf.trim();
        if (code === 0 && rawText) {
          resolve({ ok: true, outputText: rawText });
        } else {
          resolve({
            ok: false,
            outputText: rawText,
            error: combinedErr || `agy exited with code ${String(code)}`
          });
        }
      });
    });
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // Ignore kill failures on already-exited processes
      }
      this.proc = null;
    }
    this.running = false;
  }
}
