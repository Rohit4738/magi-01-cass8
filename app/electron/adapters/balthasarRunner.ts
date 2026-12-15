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
    // Continue searching code fences or balanced JSON spans
  }

  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)\s*```/gi)) {
    if (match[1]) {
      try {
        return JSON.parse(match[1]);
      } catch {
        // Try next block
      }
    }
  }

  let depth = 0;
  let inString = false;
  let escaped = false;
  let start = -1;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === '}') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0 && start !== -1) {
          try {
            return JSON.parse(trimmed.slice(start, i + 1));
          } catch {
            start = -1;
          }
        }
      }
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
    if (/not logged in|agy login|unauthorized|unauthenticated/i.test(raw)) {
      return { state: 'AUTH', detail: 'Run `agy login` to authenticate Antigravity CLI' };
    }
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

  getPid(): number | undefined {
    return this.proc?.pid;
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
    opts?: {
      mode?: 'plan' | 'auto' | 'accept-edits';
      timeoutMs?: number;
      disableSlashCommands?: boolean;
      jsonSchema?: Record<string, unknown>;
      onProgress?: (detail: string) => void;
      onToolEvent?: (ev: {
        tool: string;
        command: string;
        status: 'RUNNING' | 'DONE' | 'ERROR';
        detail: string;
      }) => void;
    }
  ): Promise<BalthasarRunResult> {
    if (this.running) {
      return { ok: false, outputText: '', error: 'BALTHASAR agy turn already in flight' };
    }
    if (!this.cliPath || !fs.existsSync(this.cliPath)) {
      return { ok: false, outputText: '', error: 'Antigravity CLI (agy.exe) not resolved' };
    }

    const mode = opts?.mode ?? 'plan';
    const timeoutMs = opts?.timeoutMs ?? 240_000;
    const args = ['-p', prompt, '--dangerously-skip-permissions', '--output-format', 'stream-json'];
    if (opts?.disableSlashCommands) {
      args.push('--disable-slash-commands');
    } else {
      args.push('--mode', mode);
    }
    if (opts?.jsonSchema) {
      args.push('--json-schema', JSON.stringify(opts.jsonSchema));
    }

    this.running = true;
    return new Promise((resolve) => {
      const child = spawn(this.cliPath!, args, {
        cwd: projectRoot && fs.existsSync(projectRoot) ? projectRoot : undefined,
        windowsHide: true
      });
      child.stdin.end();
      this.proc = child;

      let lineBuf = '';
      let rawStdout = '';
      let stderrBuf = '';
      let finished = false;
      let streamedText = '';
      let finalResult: {
        conversation_id?: string;
        status?: string;
        response?: string;
        duration_seconds?: number;
        usage?: { total_tokens?: number };
        denied_actions?: Array<{ action?: string; display_name?: string }>;
        error?: string;
      } | null = null;

      const timer = setTimeout(() => {
        if (!finished) {
          finished = true;
          this.stop();
          resolve({
            ok: false,
            outputText: (finalResult?.response ?? streamedText).trim(),
            error: 'BALTHASAR agy execution timed out'
          });
        }
      }, timeoutMs);

      const handleStreamLine = (line: string) => {
        const clean = line.trim();
        if (!clean) return;
        try {
          const ev = JSON.parse(clean) as {
            event?: string;
            step_update?: {
              state?: string;
              step_type?: string;
              tool_name?: string;
              text_delta?: string;
              tool_info?: {
                parameters?: Record<string, unknown>;
                error?: { message?: string };
              };
            };
            result?: typeof finalResult;
          };
          if (ev.event === 'step_update' && ev.step_update) {
            const su = ev.step_update;
            if (su.text_delta) streamedText += su.text_delta;
            if (su.step_type === 'tool') {
              const params = su.tool_info?.parameters;
              const target =
                typeof params?.CommandLine === 'string'
                  ? params.CommandLine
                  : typeof params?.query === 'string'
                    ? params.query
                    : typeof params?.Url === 'string'
                      ? params.Url
                      : typeof params?.Path === 'string'
                        ? params.Path
                        : typeof params?.TargetFile === 'string'
                          ? params.TargetFile
                          : JSON.stringify(params ?? {}).slice(0, 120);
              const toolName = su.tool_name ?? 'tool';
              if (su.state === 'ACTIVE') {
                opts?.onProgress?.(`Running ${toolName}${target ? ` (${target.slice(0, 48)})` : ''}...`);
                opts?.onToolEvent?.({
                  tool: toolName,
                  command: target || toolName,
                  status: 'RUNNING',
                  detail: `Started ${toolName}`
                });
              } else if (su.state === 'DONE' || su.state === 'ERROR') {
                opts?.onToolEvent?.({
                  tool: toolName,
                  command: target || toolName,
                  status: su.state === 'ERROR' ? 'ERROR' : 'DONE',
                  detail: su.tool_info?.error?.message ?? (su.state === 'DONE' ? 'Completed' : 'Tool error')
                });
              }
            } else if (su.step_type === 'agent_response') {
              opts?.onProgress?.('Drafting structured response...');
            }
          } else if (ev.event === 'result' && ev.result) {
            finalResult = ev.result;
          }
        } catch {
          // Ignore non-JSON stdout fragments
        }
      };

      child.stdout.on('data', (c: Buffer) => {
        const text = c.toString('utf-8');
        rawStdout += text;
        lineBuf += text;
        let nlIdx: number;
        while ((nlIdx = lineBuf.indexOf('\n')) !== -1) {
          const line = lineBuf.slice(0, nlIdx);
          lineBuf = lineBuf.slice(nlIdx + 1);
          handleStreamLine(line);
        }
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
        if (lineBuf.trim()) handleStreamLine(lineBuf);

        const combinedErr = stderrBuf.trim();
        if (/not logged in|agy login|authentication/i.test(`${rawStdout}\n${combinedErr}`)) {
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

        if (finalResult) {
          const responseText = (finalResult.response ?? streamedText).trim();
          const denied = finalResult.denied_actions ?? [];
          const hasSuccessStatus = !finalResult.status || finalResult.status === 'SUCCESS';
          const ok = code === 0 && hasSuccessStatus && responseText.length > 0;
          this.lastUsage = {
            totalTokens: finalResult.usage?.total_tokens,
            durationSec: finalResult.duration_seconds
          };
          const errDetail =
            finalResult.error ||
            (denied.length > 0 ? `Denied headless permission: ${denied.map((d) => d.display_name ?? d.action).join(', ')}` : undefined) ||
            (!responseText ? combinedErr || 'agy returned an empty response' : undefined) ||
            (code !== 0 ? combinedErr || `agy exited (${code ?? 'null'})` : undefined);

          resolve({
            ok,
            outputText: responseText,
            conversationId: finalResult.conversation_id,
            totalTokens: finalResult.usage?.total_tokens,
            durationSeconds: finalResult.duration_seconds,
            error: ok ? undefined : errDetail
          });
          return;
        }

        const rawFallback = (streamedText || rawStdout).trim();
        if (code === 0 && rawFallback) {
          resolve({ ok: true, outputText: rawFallback });
        } else {
          resolve({
            ok: false,
            outputText: rawFallback,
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
