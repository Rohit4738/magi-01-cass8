import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import type { GpuSample, SystemTelemetry } from './types';

interface HelperTelemetryGpu {
  name?: string;
  kind?: 'dgpu' | 'igpu' | 'unknown';
  utilPercent?: number | null;
  vram?: {
    totalBytes?: number | null;
    usedBytes?: number | null;
    sharedUsedBytes?: number | null;
  };
}

interface HelperTelemetryEvent {
  v?: number;
  evt?: string;
  ts?: number;
  sample?: {
    cpu?: { percent?: number | null; logicalCpus?: number };
    memory?: { totalBytes?: number; usedBytes?: number; percent?: number };
    gpus?: HelperTelemetryGpu[];
    errors?: Array<{ source?: string; code?: string; message?: string }>;
  };
}

export class Win32HelperClient {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private latestTelemetry: SystemTelemetry | null = null;
  private buffer = '';
  private seqCounter = 1;
  private pendingReplies = new Map<string, (msg: Record<string, unknown>) => void>();

  constructor(private readonly helperPath: string) {}

  isRunning(): boolean {
    return this.proc !== null;
  }

  getLatestTelemetry(): SystemTelemetry | null {
    return this.latestTelemetry;
  }

  async start(): Promise<boolean> {
    if (this.proc) return true;
    if (!fs.existsSync(this.helperPath)) return false;

    return new Promise((resolve) => {
      const child = spawn(this.helperPath, [], { windowsHide: true });
      this.proc = child;
      let resolved = false;

      const timer = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          resolve(false);
        }
      }, 4000);

      child.stdout.on('data', (chunk: Buffer) => {
        this.buffer += chunk.toString('utf-8');
        let idx: number;
        while ((idx = this.buffer.indexOf('\n')) !== -1) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          if (!line) continue;
          try {
            const msg = JSON.parse(line) as Record<string, unknown>;
            if (typeof msg.id === 'string' && this.pendingReplies.has(msg.id)) {
              const cb = this.pendingReplies.get(msg.id)!;
              this.pendingReplies.delete(msg.id);
              cb(msg);
            } else if (msg.evt === 'ready') {
              if (!resolved) {
                resolved = true;
                clearTimeout(timer);
                void this.sendCommand({ cmd: 'telemetry.start', intervalMs: 1500, includeGpu: true, includeProcesses: true });
                resolve(true);
              }
            } else if (msg.evt === 'telemetry') {
              this.handleTelemetryEvent(msg as unknown as HelperTelemetryEvent);
            }
          } catch {
            // Ignore malformed NDJSON lines safely
          }
        }
      });

      child.on('exit', () => {
        this.proc = null;
        this.latestTelemetry = null;
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve(false);
        }
      });
    });
  }

  private handleTelemetryEvent(ev: HelperTelemetryEvent): void {
    const s = ev.sample;
    if (!s) return;

    const gpus: GpuSample[] = (s.gpus ?? []).map((g) => ({
      name: g.name ?? 'Unknown GPU',
      kind: g.kind ?? 'unknown',
      utilPercent: g.utilPercent ?? null,
      vramTotalBytes: g.vram?.totalBytes ?? null,
      vramUsedBytes:
        g.kind === 'igpu'
          ? (g.vram?.sharedUsedBytes ?? g.vram?.usedBytes ?? null)
          : (g.vram?.usedBytes ?? null)
    }));

    const errs = s.errors?.length ? ` (${s.errors.length} sampler note)` : '';
    this.latestTelemetry = {
      source: 'win32-helper',
      timestamp: ev.ts ?? Date.now(),
      cpuPercent: s.cpu?.percent ?? null,
      logicalCpus: s.cpu?.logicalCpus ?? 0,
      ramTotalBytes: s.memory?.totalBytes ?? 0,
      ramUsedBytes: s.memory?.usedBytes ?? 0,
      ramPercent: s.memory?.percent ?? 0,
      gpus,
      helperAvailable: true,
      note: `Live Win32 PDH+DXGI telemetry${errs}`
    };
  }

  sendCommand(payload: Record<string, unknown>, timeoutMs = 4000): Promise<Record<string, unknown> | null> {
    if (!this.proc) return Promise.resolve(null);
    const id = `magi-${this.seqCounter++}`;
    const line = `${JSON.stringify({ v: 1, id, ...payload })}\n`;

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pendingReplies.delete(id);
        resolve(null);
      }, timeoutMs);

      this.pendingReplies.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      this.proc?.stdin.write(line);
    });
  }

  async killAll(): Promise<number> {
    if (!this.proc) return 0;
    const res = await this.sendCommand({ cmd: 'kill', all: true }, 5000);
    return res && res.ok ? 1 : 0;
  }

  async shutdown(): Promise<void> {
    if (!this.proc) return;
    await this.sendCommand({ cmd: 'shutdown', graceMs: 2000 }, 3000);
    if (this.proc) {
      this.proc.kill();
      this.proc = null;
    }
  }
}
