import fs from 'node:fs';
import path from 'node:path';
import type { HubMessage, HubTask } from './types';

export interface ContextSliceOptions {
  hubRoot: string;
  task: HubTask;
  recentMessages: HubMessage[];
  maxChars?: number;
}

export function buildTaskContextSlice(opts: ContextSliceOptions): string {
  const maxChars = Math.max(800, opts.maxChars ?? 6000);
  const sections: string[] = [];

  sections.push(
    `# CONTEXT SLICE: ${opts.task.id}\nTitle: ${opts.task.title}\nAgent: ${opts.task.assignedAgent}\nStatus: ${opts.task.status}\nRequired Files: ${opts.task.requiredFiles.join(', ') || 'None'}`
  );

  const taskMsgs = opts.recentMessages
    .filter((m) => m.taskId === opts.task.id || m.recipient === opts.task.assignedAgent || m.recipient === 'ALL')
    .slice(0, 5);

  if (taskMsgs.length > 0) {
    const lines = taskMsgs.map((m) => `- [${m.sender}->${m.recipient}] ${m.summary}`);
    sections.push(`## Relevant Messages\n${lines.join('\n')}`);
  }

  const briefPath = path.join(opts.hubRoot, '06_CONTEXT', 'PROJECT-BRIEF.md');
  if (fs.existsSync(briefPath)) {
    const brief = fs.readFileSync(briefPath, 'utf-8').slice(0, 1200);
    sections.push(`## Project Brief\n${brief}`);
  }

  const combined = sections.join('\n\n');
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars - 20)}\n...[TRUNCATED]`;
}
