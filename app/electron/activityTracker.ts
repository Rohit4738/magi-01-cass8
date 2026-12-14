import fs from 'node:fs';
import path from 'node:path';
import type { AgentId } from './types';

export function classifyChangedAgent(relativePath: string): AgentId | null {
  const norm = relativePath.replace(/\\/g, '/').toLowerCase();
  if (!norm || norm.startsWith('.git/') || norm.includes('/node_modules/') || norm.includes('/.magi-runtime/')) {
    return null;
  }
  if (norm.startsWith('app/electron/') || norm.startsWith('app/src/') || norm.startsWith('hub/04_reports/balthasar/')) {
    return 'BALTHASAR';
  }
  if (
    norm.startsWith('packages/codex-adapter/') ||
    norm.startsWith('packages/magi-hub-mcp/') ||
    norm.startsWith('packages/planner/') ||
    norm.startsWith('packages/orchestrator/') ||
    norm.startsWith('packages/git-integrator/') ||
    norm.startsWith('packages/session-bridge/') ||
    norm.startsWith('hub/04_reports/melchior/') ||
    norm.startsWith('hub/03_messages/outbox/melchior/')
  ) {
    return 'MELCHIOR';
  }
  if (
    norm.startsWith('native-helper/src/') ||
    norm.startsWith('packages/decision-engine/') ||
    norm.startsWith('packages/integration-tests/') ||
    norm.startsWith('packages/opencode-adapter/') ||
    norm.startsWith('hub/04_reports/casper/') ||
    norm.startsWith('hub/03_messages/outbox/casper/')
  ) {
    return 'CASPER';
  }
  return null;
}

export class WorkspaceActivityTracker {
  private lastActiveAt: Record<AgentId, number> = {
    BALTHASAR: 0,
    CASPER: 0,
    MELCHIOR: 0
  };
  private watcher: fs.FSWatcher | null = null;

  constructor(private readonly windowMs = 12_000) {}

  start(magiRoot: string, onActivity: () => void): void {
    if (this.watcher || !fs.existsSync(magiRoot)) return;
    try {
      this.watcher = fs.watch(magiRoot, { recursive: true }, (_event, filename) => {
        if (!filename) return;
        const agent = classifyChangedAgent(filename.toString());
        if (agent) {
          this.lastActiveAt[agent] = Date.now();
          onActivity();
        }
      });
    } catch {
      // Ignore watch errors on unsupported paths
    }
  }

  isRecentlyActive(agent: AgentId, now = Date.now()): boolean {
    const ts = this.lastActiveAt[agent];
    return ts > 0 && now - ts < this.windowMs;
  }

  stop(): void {
    this.watcher?.close();
    this.watcher = null;
  }
}
