import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface CodexRunResult {
  ok: boolean;
  outputText: string;
  eventsCount: number;
  error?: string;
}

export class CodexRunner {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private running = false;

  constructor(private readonly cliPath: string) {}

  isExecuting(): boolean {
    return this.running;
  }

  async runPrompt(
    projectRoot: string,
    prompt: string,
    timeoutMs = 240_000,
    onProgress?: (detail: string) => void
  ): Promise<CodexRunResult> {
    if (this.running) {
      return { ok: false, outputText: '', eventsCount: 0, error: 'Codex task already running' };
    }
    if (!fs.existsSync(this.cliPath)) {
      return { ok: false, outputText: '', eventsCount: 0, error: `Codex CLI not found at ${this.cliPath}` };
    }

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-codex-'));
    const lastMsgPath = path.join(outDir, 'last-message.txt');
    this.running = true;

    return new Promise((resolve) => {
      const args = [
        'exec',
        '--json',
        '-C',
        projectRoot,
        '-s',
        'workspace-write',
        '--skip-git-repo-check',
        '-o',
        lastMsgPath,
        prompt
      ];

      const child = spawn(this.cliPath, args, { windowsHide: true });
      child.stdin.end();
      this.proc = child;

      let stdoutBuf = '';
      let stderrBuf = '';
      let eventsCount = 0;
      let lastAgentMessage = '';

      const timer = setTimeout(() => {
        this.stop();
        cleanup();
        resolve({ ok: false, outputText: lastAgentMessage, eventsCount, error: 'Codex execution timed out' });
      }, timeoutMs);

      const cleanup = () => {
        try {
          fs.rmSync(outDir, { recursive: true, force: true });
        } catch {
          // Ignore temp cleanup failure
        }
      };

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBuf += chunk.toString('utf-8');
        let idx: number;
        while ((idx = stdoutBuf.indexOf('\n')) !== -1) {
          const line = stdoutBuf.slice(0, idx).trim();
          stdoutBuf = stdoutBuf.slice(idx + 1);
          if (!line) continue;
          try {
            const ev = JSON.parse(line) as {
              type?: string;
              item?: { type?: string; text?: string; command?: string };
              message?: string;
            };
            eventsCount += 1;
            if (ev.item?.type === 'command_execution' && ev.item.command) {
              onProgress?.(`Running command: ${ev.item.command.slice(0, 56)}`);
            } else if (ev.item?.type === 'agent_message' && ev.item.text) {
              lastAgentMessage = ev.item.text;
              onProgress?.('Drafting implementation summary...');
            } else if (ev.type === 'turn.started') {
              onProgress?.('Executing task in workspace...');
            }
          } catch {
            // Ignore non-JSON lines
          }
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrBuf += chunk.toString('utf-8');
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        this.proc = null;
        this.running = false;
        cleanup();
        resolve({ ok: false, outputText: '', eventsCount, error: err.message });
      });

      child.on('close', (code) => {
        clearTimeout(timer);
        this.proc = null;
        this.running = false;

        let finalMsg = lastAgentMessage;
        if (fs.existsSync(lastMsgPath)) {
          const fileText = fs.readFileSync(lastMsgPath, 'utf-8').trim();
          if (fileText) finalMsg = fileText;
        }
        cleanup();

        if (code === 0) {
          resolve({ ok: true, outputText: finalMsg || 'Completed with no text output.', eventsCount });
        } else {
          resolve({
            ok: false,
            outputText: finalMsg,
            eventsCount,
            error: stderrBuf.trim() || `codex exec exited with code ${String(code)}`
          });
        }
      });
    });
  }

  stop(): void {
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
    this.running = false;
  }
}
