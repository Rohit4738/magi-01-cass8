import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from './redact';
import type { ApprovalItem, AuditEntry, MagiSettings, ProjectRecord, PromptRecord } from './types';

const DEFAULT_SETTINGS: MagiSettings = {
  bootSplashEnabled: true,
  telemetryIntervalMs: 1500,
  openCodeDefaultMode: 'plan',
  openCodeCliOverride: '',
  codexCliOverride: '',
  agyCliOverride: '',
  antigravityMode: 'agy_cli',
  layoutMode: 'triangle',
  plannerPreference: 'auto',
  autoApprovePlans: false
};

export class MagiDatabase {
  private db: DatabaseSync;
  public readonly dbPath: string;

  constructor(hubRoot: string) {
    const runtimeDir = path.join(hubRoot, '.magi-runtime');
    fs.mkdirSync(runtimeDir, { recursive: true });
    this.dbPath = path.join(runtimeDir, 'magi.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seedDefaultProject(hubRoot);
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root_path TEXT NOT NULL UNIQUE,
        hub_path TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS prompts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        original_prompt TEXT NOT NULL,
        improved_prompt TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        actor TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        agent TEXT NOT NULL,
        kind TEXT NOT NULL,
        summary TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }

  private seedDefaultProject(hubRoot: string): void {
    const existing = this.db.prepare('SELECT COUNT(*) as cnt FROM projects').get() as { cnt: number };
    if (existing.cnt > 0) return;

    const now = new Date().toISOString();
    const magiRoot = path.dirname(hubRoot);
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, hub_path, created_at, last_opened_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('magi-core', 'PROJECT MAGI (Self-Bootstrap)', magiRoot, hubRoot, now, now);
    this.logAudit('SYSTEM', 'PROJECT_SEEDED', `Initialized default project at ${magiRoot}`);
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, name, root_path as rootPath, hub_path as hubPath, created_at as createdAt, last_opened_at as lastOpenedAt
         FROM projects ORDER BY last_opened_at DESC`
      )
      .all() as unknown as ProjectRecord[];
    return rows;
  }

  createProject(name: string, rootPath: string): ProjectRecord {
    const normalizedRoot = path.resolve(rootPath);
    const hubPath = path.join(normalizedRoot, 'hub');
    const now = new Date().toISOString();

    const existing = this.db
      .prepare(
        `SELECT id, name, root_path as rootPath, hub_path as hubPath, created_at as createdAt, last_opened_at as lastOpenedAt
         FROM projects WHERE LOWER(root_path) = LOWER(?)`
      )
      .get(normalizedRoot) as ProjectRecord | undefined;
    if (existing) {
      this.touchProject(existing.id);
      this.logAudit('USER', 'PROJECT_ATTACHED', `Re-selected ${existing.name} (${normalizedRoot})`);
      return { ...existing, lastOpenedAt: now };
    }

    const id = `proj-${Date.now().toString(36)}`;
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, hub_path, created_at, last_opened_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(id, name.trim(), normalizedRoot, hubPath, now, now);
    this.logAudit('USER', 'PROJECT_CREATED', `${name.trim()} (${normalizedRoot})`);
    return { id, name: name.trim(), rootPath: normalizedRoot, hubPath, createdAt: now, lastOpenedAt: now };
  }

  touchProject(projectId: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(now, projectId);
  }

  listPrompts(projectId: string): PromptRecord[] {
    return this.db
      .prepare(
        `SELECT id, project_id as projectId, original_prompt as originalPrompt,
                improved_prompt as improvedPrompt, status, created_at as createdAt
         FROM prompts WHERE project_id = ? ORDER BY created_at DESC LIMIT 25`
      )
      .all(projectId) as unknown as PromptRecord[];
  }

  createPrompt(projectId: string, originalPrompt: string): PromptRecord {
    const id = `PRM-${Date.now().toString(36).toUpperCase()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO prompts (id, project_id, original_prompt, improved_prompt, status, created_at)
         VALUES (?, ?, ?, NULL, 'AWAITING_PLAN', ?)`
      )
      .run(id, projectId, originalPrompt, now);
    this.logAudit('USER', 'PROMPT_SUBMITTED', `${id} (${originalPrompt.length} chars)`);
    return {
      id,
      projectId,
      originalPrompt,
      improvedPrompt: null,
      status: 'AWAITING_PLAN',
      createdAt: now
    };
  }

  setPromptPlanReady(promptId: string, improvedPrompt: string): void {
    this.db
      .prepare("UPDATE prompts SET improved_prompt = ?, status = 'PLANNED' WHERE id = ?")
      .run(improvedPrompt, promptId);
    this.logAudit('BALTHASAR', 'PLAN_READY', `Plan generated for ${promptId}`);
  }

  updatePromptStatus(promptId: string, status: PromptRecord['status']): void {
    this.db.prepare('UPDATE prompts SET status = ? WHERE id = ?').run(status, promptId);
  }

  approvePromptPlan(promptId: string, improvedPrompt: string): void {
    this.db
      .prepare("UPDATE prompts SET improved_prompt = ?, status = 'APPROVED' WHERE id = ?")
      .run(improvedPrompt, promptId);
    this.logAudit('USER', 'PLAN_APPROVED', `Approved improved prompt & task plan for ${promptId}`);
  }

  createApproval(
    projectId: string,
    taskId: string,
    agent: string,
    kind: ApprovalItem['kind'],
    summary: string
  ): ApprovalItem {
    const id = `APR-${Date.now().toString(36).toUpperCase()}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO approvals (id, project_id, task_id, agent, kind, summary, status, created_at, resolved_at)
         VALUES (?, ?, ?, ?, ?, ?, 'PENDING', ?, NULL)`
      )
      .run(id, projectId, taskId, agent, kind, summary, now);
    this.logAudit(agent, 'APPROVAL_REQUESTED', `${id} (${kind}): ${summary}`);
    return { id, projectId, taskId, agent, kind, summary, status: 'PENDING', createdAt: now, resolvedAt: null };
  }

  listApprovals(projectId: string): ApprovalItem[] {
    return this.db
      .prepare(
        `SELECT id, project_id as projectId, task_id as taskId, agent, kind, summary, status,
                created_at as createdAt, resolved_at as resolvedAt
         FROM approvals WHERE project_id = ? ORDER BY created_at DESC LIMIT 25`
      )
      .all(projectId) as unknown as ApprovalItem[];
  }

  resolveApproval(approvalId: string, decision: 'APPROVED' | 'DECLINED' | 'CANCELLED'): boolean {
    const now = new Date().toISOString();
    const res = this.db
      .prepare("UPDATE approvals SET status = ?, resolved_at = ? WHERE id = ? AND status = 'PENDING'")
      .run(decision, now, approvalId);
    if (res.changes > 0) {
      this.logAudit('USER', 'APPROVAL_RESOLVED', `${approvalId} -> ${decision}`);
      return true;
    }
    return false;
  }

  listAuditLog(limit = 20): AuditEntry[] {
    return this.db
      .prepare('SELECT id, ts, actor, action, detail FROM audit_log ORDER BY id DESC LIMIT ?')
      .all(limit) as unknown as AuditEntry[];
  }

  backupDatabase(backupDir: string): string {
    fs.mkdirSync(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const destPath = path.join(backupDir, `magi-backup-${stamp}.db`);
    // Safe online SQLite backup (handles WAL cleanly)
    this.db.exec(`VACUUM INTO '${destPath.replace(/'/g, "''")}'`);
    this.logAudit('USER', 'DB_BACKUP', `Created SQLite backup at ${destPath}`);
    return destPath;
  }

  clearProjectMemory(projectId: string): void {
    this.db.prepare('DELETE FROM prompts WHERE project_id = ?').run(projectId);
    this.db.prepare('DELETE FROM approvals WHERE project_id = ?').run(projectId);
    this.logAudit('USER', 'MEMORY_CLEARED', `Cleared prompts and approvals for ${projectId}`);
  }

  getSettings(): MagiSettings {
    const rows = this.db.prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const intervalRaw = Number(map.get('telemetryIntervalMs'));
    return {
      bootSplashEnabled: map.has('bootSplashEnabled') ? map.get('bootSplashEnabled') === 'true' : DEFAULT_SETTINGS.bootSplashEnabled,
      telemetryIntervalMs:
        Number.isFinite(intervalRaw) && intervalRaw >= 1000 && intervalRaw <= 2000
          ? intervalRaw
          : DEFAULT_SETTINGS.telemetryIntervalMs,
      openCodeDefaultMode: map.get('openCodeDefaultMode') === 'build' ? 'build' : 'plan',
      openCodeCliOverride: map.get('openCodeCliOverride') ?? '',
      codexCliOverride: map.get('codexCliOverride') ?? '',
      agyCliOverride: map.get('agyCliOverride') ?? '',
      antigravityMode:
        map.get('antigravityMode') === 'sdk'
          ? 'sdk'
          : map.get('antigravityMode') === 'handoff'
            ? 'handoff'
            : 'agy_cli',
      layoutMode: map.get('layoutMode') === 'anime' ? 'anime' : 'triangle',
      plannerPreference:
        map.get('plannerPreference') === 'agy' ||
        map.get('plannerPreference') === 'casper' ||
        map.get('plannerPreference') === 'melchior'
          ? (map.get('plannerPreference') as MagiSettings['plannerPreference'])
          : 'auto',
      autoApprovePlans: map.get('autoApprovePlans') === 'true'
    };
  }

  saveSettings(next: Partial<MagiSettings>): MagiSettings {
    const merged: MagiSettings = {
      ...this.getSettings(),
      ...next
    };
    const clampedInterval = Math.min(2000, Math.max(1000, Math.round(merged.telemetryIntervalMs)));
    merged.telemetryIntervalMs = clampedInterval;

    const stmt = this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(merged)) {
      stmt.run(k, String(v));
    }
    this.logAudit('USER', 'SETTINGS_SAVED', `mode=${merged.openCodeDefaultMode}, interval=${merged.telemetryIntervalMs}ms`);
    return merged;
  }

  logAudit(actor: string, action: string, detail: string): void {
    this.db
      .prepare('INSERT INTO audit_log (ts, actor, action, detail) VALUES (?, ?, ?, ?)')
      .run(new Date().toISOString(), actor, action, redactSecrets(detail));
  }

  quickCheck(): string {
    const row = this.db.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
    return row?.quick_check ?? 'unknown';
  }

  close(): void {
    this.db.close();
  }
}
