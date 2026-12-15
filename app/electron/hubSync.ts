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

export function readHubReportContent(hubRoot: string, reportFullPath: string): string {
  const reportsDir = path.resolve(hubRoot, '04_REPORTS');
  const integrationDir = path.resolve(hubRoot, '07_INTEGRATION');
  const resolved = path.resolve(reportFullPath);
  const inAllowed =
    resolved.startsWith(reportsDir + path.sep) || resolved.startsWith(integrationDir + path.sep);
  if (!inAllowed || !resolved.endsWith('.md')) {
    throw new Error('Access denied: path must be a .md file inside 04_REPORTS or 07_INTEGRATION');
  }
  return fs.readFileSync(resolved, 'utf-8');
}

export function updateHubTask(
  hubRoot: string,
  taskId: string,
  patch: { status?: string; assignedAgent?: string }
): HubTask {
  const safeId = taskId.replace(/[^A-Za-z0-9_-]/g, '');
  const taskPath = path.join(hubRoot, '02_TASKS', 'items', `${safeId}.json`);
  if (!fs.existsSync(taskPath)) {
    throw new Error(`Task ${safeId} not found`);
  }
  const current = JSON.parse(fs.readFileSync(taskPath, 'utf-8')) as HubTask;
  const updated: HubTask = {
    ...current,
    ...(patch.status ? { status: patch.status } : {}),
    ...(patch.assignedAgent ? { assignedAgent: patch.assignedAgent } : {})
  };
  const tmpPath = `${taskPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(updated, null, 2), 'utf-8');
  fs.renameSync(tmpPath, taskPath);
  return updated;
}

export function ensureHubInitialized(hubRoot: string, projectName: string, rootPath: string): void {
  const dirs = [
    '01_ARCHITECTURE',
    path.join('02_TASKS', 'items'),
    path.join('03_MESSAGES', 'outbox', 'balthasar'),
    path.join('03_MESSAGES', 'outbox', 'casper'),
    path.join('03_MESSAGES', 'outbox', 'melchior'),
    path.join('03_MESSAGES', 'inbox', 'balthasar'),
    path.join('03_MESSAGES', 'inbox', 'casper'),
    path.join('03_MESSAGES', 'inbox', 'melchior'),
    path.join('04_REPORTS', 'balthasar'),
    path.join('04_REPORTS', 'casper'),
    path.join('04_REPORTS', 'melchior'),
    '05_DECISIONS',
    '06_CONTEXT',
    '07_INTEGRATION',
    '.magi-runtime'
  ];
  for (const rel of dirs) {
    fs.mkdirSync(path.join(hubRoot, rel), { recursive: true });
  }

  const charterPath = path.join(hubRoot, '00_CHARTER.md');
  if (!fs.existsSync(charterPath)) {
    fs.writeFileSync(
      charterPath,
      `# ${projectName} — MAGI Coordination Hub\n\n- **Project Root:** \`${rootPath}\`\n- **Units:** BALTHASAR-2 (Rank 1 Lead), CASPER-3 (Rank 2 Research/QA), MELCHIOR-1 (Rank 3 Impl)\n`,
      'utf-8'
    );
  }
}

export function recordAgentExchange(
  hubRoot: string,
  opts: {
    projectId: string;
    taskId: string;
    sender: AgentId;
    recipient: AgentId | 'ALL';
    type: string;
    summary: string;
    reportTitle: string;
    reportBody: string;
  }
): string {
  ensureHubInitialized(hubRoot, opts.projectId, path.dirname(hubRoot));

  const safeTask = opts.taskId.replace(/[^A-Za-z0-9_-]/g, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const agentDir = opts.sender.toLowerCase();
  const reportFile = `${safeTask}-${stamp}.md`;
  const reportPath = path.join(hubRoot, '04_REPORTS', agentDir, reportFile);
  fs.writeFileSync(
    reportPath,
    `# ${opts.reportTitle}\n\n- **Agent:** ${opts.sender}\n- **Task:** ${opts.taskId}\n- **Time:** ${new Date().toISOString()}\n\n${opts.reportBody}\n`,
    'utf-8'
  );

  const msg = {
    id: `MSG-${stamp}-${opts.sender}`,
    schemaVersion: '0.1',
    timestamp: new Date().toISOString(),
    projectId: opts.projectId,
    taskId: opts.taskId,
    sender: opts.sender,
    recipient: opts.recipient,
    type: opts.type,
    correlationId: null,
    contextRefs: [`04_REPORTS/${agentDir}/${reportFile}`],
    summary: opts.summary.slice(0, 260),
    requestedAction: null,
    expectedResponse: null,
    evidence: [`04_REPORTS/${agentDir}/${reportFile}`]
  };

  const outboxFile = path.join(hubRoot, '03_MESSAGES', 'outbox', agentDir, `${stamp}-${opts.sender}-${safeTask}.json`);
  fs.writeFileSync(outboxFile, JSON.stringify(msg, null, 2), 'utf-8');
  fs.appendFileSync(path.join(hubRoot, '03_MESSAGES', 'feed.jsonl'), `${JSON.stringify(msg)}\n`, 'utf-8');
  return reportPath;
}

export function summarizeWorkspaceTree(rootPath: string, maxEntries = 75): string {
  if (!fs.existsSync(rootPath)) return '(Project directory does not exist yet)';
  const skipDirs = new Set(['node_modules', '.git', 'hub', '.worktrees', 'dist', 'dist-electron', 'target', 'release', '.venv', 'build']);
  const results: string[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 3 || results.length >= maxEntries) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const ent of entries) {
      if (results.length >= maxEntries) break;
      if (skipDirs.has(ent.name)) continue;
      const rel = path.relative(rootPath, path.join(dir, ent.name)).replace(/\\/g, '/');
      if (ent.isDirectory()) {
        results.push(`${rel}/`);
        walk(path.join(dir, ent.name), depth + 1);
      } else {
        results.push(rel);
      }
    }
  };

  walk(rootPath, 0);
  return results.length > 0 ? results.join('\n') : '(Empty workspace)';
}
