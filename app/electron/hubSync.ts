import fs from 'node:fs';
import path from 'node:path';
import type { AgentId, HubMessage, HubReportSummary, HubTask } from './types';

function safeReadJson<T>(filePath: string): T | null {
  try {
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function readHubTasks(hubRoot: string): HubTask[] {
  const itemsDir = path.join(hubRoot, '02_TASKS', 'items');
  if (!fs.existsSync(itemsDir)) return [];

  const files = fs
    .readdirSync(itemsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const tasks: HubTask[] = [];
  for (const f of files) {
    const parsed = safeReadJson<HubTask>(path.join(itemsDir, f));
    if (parsed && parsed.id) tasks.push(parsed);
  }
  return tasks;
}

export function readHubMessages(hubRoot: string): HubMessage[] {
  const seen = new Set<string>();
  const messages: HubMessage[] = [];

  const feedPath = path.join(hubRoot, '03_MESSAGES', 'feed.jsonl');
  if (fs.existsSync(feedPath)) {
    const lines = fs.readFileSync(feedPath, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const msg = JSON.parse(trimmed) as HubMessage;
        if (msg.id && !seen.has(`${msg.id}:${msg.sender}:${msg.taskId}`)) {
          seen.add(`${msg.id}:${msg.sender}:${msg.taskId}`);
          messages.push(msg);
        }
      } catch {
        // Ignore malformed lines cleanly
      }
    }
  }

  for (const agent of ['balthasar', 'casper', 'melchior']) {
    const outboxDir = path.join(hubRoot, '03_MESSAGES', 'outbox', agent);
    if (!fs.existsSync(outboxDir)) continue;
    for (const file of fs.readdirSync(outboxDir).filter((f) => f.endsWith('.json'))) {
      const msg = safeReadJson<HubMessage>(path.join(outboxDir, file));
      if (msg && msg.id && !seen.has(`${msg.id}:${msg.sender}:${msg.taskId}`)) {
        seen.add(`${msg.id}:${msg.sender}:${msg.taskId}`);
        messages.push(msg);
      }
    }
  }

  return messages.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

export function readHubReports(hubRoot: string): HubReportSummary[] {
  const reports: HubReportSummary[] = [];
  const agents: Array<{ dir: string; id: AgentId }> = [
    { dir: 'balthasar', id: 'BALTHASAR' },
    { dir: 'casper', id: 'CASPER' },
    { dir: 'melchior', id: 'MELCHIOR' }
  ];

  for (const { dir, id } of agents) {
    const reportDir = path.join(hubRoot, '04_REPORTS', dir);
    if (!fs.existsSync(reportDir)) continue;
    for (const file of fs.readdirSync(reportDir).filter((f) => f.endsWith('.md'))) {
      const fullPath = path.join(reportDir, file);
      const stat = fs.statSync(fullPath);
      reports.push({
        agent: id,
        fileName: file,
        fullPath,
        updatedAt: stat.mtime.toISOString(),
        sizeBytes: stat.size
      });
    }
  }

  return reports.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
