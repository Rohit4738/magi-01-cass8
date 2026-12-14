import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectRecord, PromptRecord } from './types';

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
    const id = `proj-${Date.now().toString(36)}`;
    const now = new Date().toISOString();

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

  logAudit(actor: string, action: string, detail: string): void {
    this.db
      .prepare('INSERT INTO audit_log (ts, actor, action, detail) VALUES (?, ?, ?, ?)')
      .run(new Date().toISOString(), actor, action, detail);
  }

  close(): void {
    this.db.close();
  }
}
