import os from 'node:os';
import type { SystemTelemetry } from './types';

let prevIdle = 0;
let prevTotal = 0;

function sampleCpuPercent(): number | null {
  const cpus = os.cpus();
  if (!cpus || cpus.length === 0) return null;

  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }

  if (prevTotal === 0) {
    prevIdle = idle;
    prevTotal = total;
    return null;
  }

  const idleDelta = idle - prevIdle;
  const totalDelta = total - prevTotal;
  prevIdle = idle;
  prevTotal = total;

  if (totalDelta <= 0) return null;
  const pct = ((totalDelta - idleDelta) / totalDelta) * 100;
  return Math.round(Math.max(0, Math.min(100, pct)) * 10) / 10;
}

export function getTelemetrySample(helperAvailable: boolean): SystemTelemetry {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = Math.max(0, totalMem - freeMem);
  const ramPercent = totalMem > 0 ? Math.round((usedMem / totalMem) * 1000) / 10 : 0;

  return {
    source: 'node-fallback',
    timestamp: Date.now(),
    cpuPercent: sampleCpuPercent(),
    logicalCpus: os.cpus().length,
    ramTotalBytes: totalMem,
    ramUsedBytes: usedMem,
    ramPercent,
    gpus: [],
    helperAvailable,
    note: helperAvailable
      ? 'Win32 helper built (PDH/DXGI wiring in Phase 2)'
      : 'CPU & RAM live via Node OS; GPU/VRAM awaits TASK-005 Win32 helper'
  };
}
