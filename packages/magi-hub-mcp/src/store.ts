import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { lstat, open, readFile, readdir, realpath, rename, unlink } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { AGENTS, assertAgentScope, assertTaskId, parseAgent, safeRelativePath, HubValidationError, type Agent } from "./security.ts";
import { redactValue } from "./redact.ts";

const MESSAGE_TYPES = ["task_assignment", "impl_report", "review_finding", "clarification_request", "decision_request", "status_update", "research_report"] as const;
const EXPECTED_RESPONSES = ["research_report", "impl_report", "review_finding", "status_update", null] as const;
const COMMON_CONTEXT = new Set([
  "README.md", "00_CHARTER.md", "01_ARCHITECTURE/system-architecture.md", "03_MESSAGES/PROTOCOL.md",
  "05_DECISIONS/ADR-002-helper-quota-and-codex-contracts.md", "02_TASKS/INDEX.md",
]);
const MAX_CONTEXT_BYTES = 48_000;
const MAX_REPORT_BYTES = 100_000;

export interface HubMessageInput {
  taskId: string;
  recipient: Agent | "ALL";
  type: typeof MESSAGE_TYPES[number];
  correlationId?: string | null;
  contextRefs?: string[];
  summary: string;
  requestedAction?: string | null;
  expectedResponse?: typeof EXPECTED_RESPONSES[number];
  evidence?: string[];
  sender?: string;
  agent?: string;
  as?: string;
}

export interface HubStoreOptions { hubRoot: string; databasePath: string }
interface StoredRow { seq: number; id: string; message_json: string }
interface StoredMessage extends Record<string, unknown> { id: string; timestamp: string; sender: Agent; taskId: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

async function writeExclusiveAtomic(target: string, content: string): Promise<void> {
  // Exclusive create is the Windows-safe write-once alternative to temp+rename.
  const file = await open(target, "wx", 0o600);
  try { await file.writeFile(content, "utf8"); await file.sync(); }
  catch (error) { await file.close().catch(() => undefined); await unlink(target).catch(() => undefined); throw error; }
  finally { await file.close().catch(() => undefined); }
}

async function replaceAtomic(target: string, content: string): Promise<void> {
  const temp = `${target}.${randomUUID()}.tmp`;
  const file = await open(temp, "wx", 0o600);
  try { await file.writeFile(content, "utf8"); await file.sync(); } finally { await file.close(); }
  try { await rename(temp, target); } catch (error) { await unlink(temp).catch(() => undefined); throw error; }
}

function assertString(value: unknown, label: string, maxLength: number, allowEmpty = false): asserts value is string {
  if (typeof value !== "string" || value.length > maxLength || (!allowEmpty && !value.trim())) throw new HubValidationError(`${label} must be a string of at most ${maxLength} characters.`);
}

function validateMessageInput(value: unknown, caller: Agent): HubMessageInput {
  if (!isRecord(value)) throw new HubValidationError("Message arguments must be an object.");
  assertAgentScope(value, caller);
  const allowed = new Set(["taskId", "recipient", "type", "correlationId", "contextRefs", "summary", "requestedAction", "expectedResponse", "evidence", "sender", "agent", "as"]);
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new HubValidationError(`Unknown message field: ${key}`);
  assertTaskId(value.taskId);
  const recipient = value.recipient;
  if (recipient !== "ALL" && (typeof recipient !== "string" || !AGENTS.includes(recipient as Agent))) throw new HubValidationError("recipient must be ALL or a MAGI agent.");
  if (typeof value.type !== "string" || !(MESSAGE_TYPES as readonly string[]).includes(value.type)) throw new HubValidationError("Unsupported message type.");
  assertString(value.summary, "summary", 1000);
  if (value.correlationId !== undefined && value.correlationId !== null) assertString(value.correlationId, "correlationId", 128);
  if (value.requestedAction !== undefined && value.requestedAction !== null) assertString(value.requestedAction, "requestedAction", 2000, true);
  if (value.expectedResponse !== undefined && !(EXPECTED_RESPONSES as readonly unknown[]).includes(value.expectedResponse)) throw new HubValidationError("Unsupported expectedResponse.");
  const contextRefs = value.contextRefs ?? [];
  const evidence = value.evidence ?? [];
  if (!Array.isArray(contextRefs) || contextRefs.length > 20 || contextRefs.some((item) => typeof item !== "string" || item.length > 300)) throw new HubValidationError("contextRefs must contain at most 20 short strings.");
  if (!Array.isArray(evidence) || evidence.length > 50 || evidence.some((item) => typeof item !== "string" || item.length > 1000)) throw new HubValidationError("evidence must contain at most 50 short strings.");
  const result: HubMessageInput = {
    taskId: value.taskId,
    recipient: recipient as Agent | "ALL",
    type: value.type as HubMessageInput["type"],
    contextRefs: contextRefs as string[],
    summary: value.summary,
    evidence: evidence as string[],
  };
  if (value.correlationId !== undefined) result.correlationId = value.correlationId as string | null;
  if (value.requestedAction !== undefined) result.requestedAction = value.requestedAction as string | null;
  if (value.expectedResponse !== undefined) result.expectedResponse = value.expectedResponse as Exclude<HubMessageInput["expectedResponse"], undefined>;
  return result;
}

export class HubStore {
  readonly hubRoot: string;
  readonly databasePath: string;
  private readonly db: DatabaseSync;
  private rootReal = "";

  constructor(options: HubStoreOptions) {
    this.hubRoot = resolve(options.hubRoot);
    this.databasePath = resolve(options.databasePath);
    mkdirSync(dirname(this.databasePath), { recursive: true });
    this.db = new DatabaseSync(this.databasePath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA wal_autocheckpoint=1000; PRAGMA synchronous=FULL;");
    this.db.exec("CREATE TABLE IF NOT EXISTS hub_messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, message_json TEXT NOT NULL);");
    this.db.exec("CREATE TABLE IF NOT EXISTS hub_reports (seq INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, task_id TEXT NOT NULL, relative_path TEXT NOT NULL, created_at TEXT NOT NULL, content_sha256 TEXT NOT NULL, UNIQUE(agent, relative_path));");
    this.ensureColumn("hub_messages", "export_state", "TEXT NOT NULL DEFAULT 'posted'");
    this.ensureColumn("hub_reports", "state", "TEXT NOT NULL DEFAULT 'posted'");
  }

  async initialize(): Promise<void> {
    this.rootReal = await realpath(this.hubRoot);
    await this.importExistingFeedIfEmpty();
    await this.reconcileExports();
    await this.reconcileReports();
  }

  close(): void { this.db.close(); }

  async getBrief(taskId: string): Promise<Record<string, string>> {
    assertTaskId(taskId);
    const refs = [...COMMON_CONTEXT, `02_TASKS/items/${taskId}.json`];
    const result: Record<string, string> = {};
    for (const ref of refs) {
      try { result[ref] = await this.readText(ref); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    }
    return result;
  }

  async readInbox(caller: Agent, taskId: string, limit = 50): Promise<unknown[]> {
    assertTaskId(taskId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new HubValidationError("limit must be an integer from 1 to 100.");
    const dir = await this.checkedHubPath(`03_MESSAGES/inbox/${caller.toLowerCase()}`, false);
    const entries = await readdir(dir, { withFileTypes: true });
    const result: Array<{ name: string; timestamp: string; message: unknown }> = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
      const contents = await this.readText(`03_MESSAGES/inbox/${caller.toLowerCase()}/${entry.name}`);
      try {
        const message = JSON.parse(contents) as Record<string, unknown>;
        if (message.taskId === taskId) result.push({ name: entry.name, timestamp: String(message.timestamp ?? ""), message: redactValue(message) });
      } catch { /* Invalid inbox entries are left untouched for MAGI Core to quarantine. */ }
    }
    return result.sort((a, b) => a.timestamp.localeCompare(b.timestamp)).slice(-limit);
  }

  async postMessage(caller: Agent, rawInput: unknown): Promise<StoredMessage> {
    const input = validateMessageInput(rawInput, caller);
    let seq = 0;
    let message: StoredMessage;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const seqValue = this.db.prepare("SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM hub_messages").get() as { next_seq: number };
      seq = Number(seqValue.next_seq);
      const timestamp = new Date().toISOString();
      const day = timestamp.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
      const id = `MSG-${day.slice(0, 8)}-${String(seq).padStart(4, "0")}`;
      message = redactValue({
        id, schemaVersion: "0.1", timestamp, projectId: "magi-core", taskId: input.taskId,
        sender: caller, recipient: input.recipient, type: input.type,
        correlationId: input.correlationId ?? null, contextRefs: input.contextRefs ?? [],
        summary: input.summary, requestedAction: input.requestedAction ?? null,
        expectedResponse: input.expectedResponse ?? null, evidence: input.evidence ?? [],
      }) as StoredMessage;
      this.db.prepare("INSERT INTO hub_messages (seq, id, message_json, export_state) VALUES (?, ?, ?, 'pending_export')").run(seq, message.id, JSON.stringify(message, null, 2));
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    await this.exportMessage(seq, message);
    await this.exportFeed();
    this.db.prepare("UPDATE hub_messages SET export_state='posted' WHERE seq=?").run(seq);
    return message;
  }

  async submitReport(caller: Agent, taskId: string, fileName: string, content: string): Promise<{ path: string; bytes: number }> {
    assertTaskId(taskId);
    assertString(fileName, "fileName", 120);
    assertString(content, "content", MAX_REPORT_BYTES);
    if (basename(fileName) !== fileName || !new RegExp(`^${taskId}-[A-Za-z0-9._-]+\\.md$`, "i").test(fileName)) {
      throw new HubValidationError("Report must be a single filename beginning with this taskId and ending in .md.");
    }
    const relativePath = `04_REPORTS/${caller.toLowerCase()}/${fileName}`;
    const target = await this.checkedHubPath(relativePath, true);
    const safeContent = String(redactValue(content));
    const hash = createHash("sha256").update(safeContent, "utf8").digest("hex");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("INSERT INTO hub_reports (agent, task_id, relative_path, created_at, content_sha256, state) VALUES (?, ?, ?, ?, ?, 'pending')")
        .run(caller, taskId, relativePath, new Date().toISOString(), hash);
      this.db.exec("COMMIT");
    } catch (error) { this.db.exec("ROLLBACK"); throw error; }
    let fileWritten = false;
    try {
      await writeExclusiveAtomic(target, safeContent);
      fileWritten = true;
      this.db.prepare("UPDATE hub_reports SET state='posted' WHERE agent=? AND relative_path=?").run(caller, relativePath);
    } catch (error) {
      if (!fileWritten) this.db.prepare("DELETE FROM hub_reports WHERE agent=? AND relative_path=? AND state='pending'").run(caller, relativePath);
      throw error;
    }
    return { path: relativePath, bytes: Buffer.byteLength(safeContent, "utf8") };
  }

  async getContextSlice(caller: Agent, taskId: string, refs: string[]): Promise<Record<string, string>> {
    assertTaskId(taskId);
    if (!Array.isArray(refs) || refs.length < 1 || refs.length > 10) throw new HubValidationError("refs must contain 1 to 10 paths.");
    const result: Record<string, string> = {};
    let bytes = 0;
    for (const ref of refs) {
      if (typeof ref !== "string") throw new HubValidationError("Each context ref must be a string.");
      const normalized = ref.replaceAll("\\", "/");
      const taskRef = normalized === `02_TASKS/items/${taskId}.json`;
      const contextRef = normalized.startsWith("06_CONTEXT/") && normalized.split("/").some((part) => part.toLowerCase() === taskId.toLowerCase());
      const ownInboxRef = normalized.startsWith(`03_MESSAGES/inbox/${caller.toLowerCase()}/`);
      if (!COMMON_CONTEXT.has(normalized) && !taskRef && !contextRef && !ownInboxRef) throw new HubValidationError(`Context ref is outside this task's allowed slice: ${ref}`);
      const text = await this.readText(normalized);
      bytes += Buffer.byteLength(text, "utf8");
      if (bytes > MAX_CONTEXT_BYTES) throw new HubValidationError("Requested context slice exceeds the size limit.");
      result[normalized] = String(redactValue(text));
    }
    return result;
  }

  private async readText(relativePath: string): Promise<string> {
    const target = await this.checkedHubPath(relativePath, false);
    const handle = await open(target, "r");
    try {
      const opened = await handle.stat();
      const resolved = await realpath(target);
      const base = this.rootReal || this.hubRoot;
      if (resolved !== base && !resolved.toLowerCase().startsWith(`${base}${sep}`.toLowerCase())) throw new Error("Opened path escapes hub root.");
      const current = await lstat(resolved);
      if (current.isSymbolicLink() || opened.dev !== current.dev || opened.ino !== current.ino) throw new Error("Opened path changed during validation.");
      return await handle.readFile({ encoding: "utf8" });
    } finally { await handle.close(); }
  }

  private async checkedHubPath(relativePath: string, allowMissingFile: boolean): Promise<string> {
    const target = safeRelativePath(this.rootReal || this.hubRoot, relativePath);
    const rel = relative(this.rootReal || this.hubRoot, target);
    let cursor = this.rootReal || this.hubRoot;
    for (const part of rel.split(sep).filter(Boolean)) {
      cursor = join(cursor, part);
      try {
        const info = await lstat(cursor);
        if (info.isSymbolicLink()) throw new Error("Symbolic links are not allowed in hub paths.");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT" && allowMissingFile && cursor === target) break;
        throw error;
      }
    }
    if (allowMissingFile) {
      const parent = await realpath(dirname(target));
      if (parent !== (this.rootReal || this.hubRoot) && !parent.toLowerCase().startsWith(`${this.rootReal || this.hubRoot}${sep}`.toLowerCase())) throw new Error("Path escapes hub root.");
    } else {
      const resolved = await realpath(target);
      const base = this.rootReal || this.hubRoot;
      if (resolved !== base && !resolved.toLowerCase().startsWith(`${base}${sep}`.toLowerCase())) throw new Error("Path escapes hub root.");
    }
    return target;
  }

  private async exportMessage(seq: number, message: StoredMessage): Promise<void> {
    const sender = message.sender;
    const recipient = String(message.recipient).toUpperCase();
    const time = new Date(message.timestamp).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    const taskTag = message.taskId.toLowerCase();
    const name = `${time}-${sender}-to-${recipient}-${taskTag}-${String(seq).padStart(4, "0")}.json`;
    const target = await this.checkedHubPath(`03_MESSAGES/outbox/${sender.toLowerCase()}/${name}`, true);
    const contents = `${JSON.stringify(message, null, 2)}\n`;
    try { await writeExclusiveAtomic(target, contents); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await readFile(target, "utf8");
      if (existing !== contents) throw new Error("Message outbox collision prevents export.");
    }
  }

  private async importExistingFeedIfEmpty(): Promise<void> {
    const count = this.db.prepare("SELECT COUNT(*) AS count FROM hub_messages").get() as { count: number };
    if (Number(count.count) > 0) return;
    let contents: string;
    try { contents = await this.readText("03_MESSAGES/feed.jsonl"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    let seq = 0;
    for (const line of contents.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed: unknown = JSON.parse(line);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
        const record = parsed as Record<string, unknown>;
        const sender = typeof record.sender === "string" ? parseAgent(record.sender) : undefined;
        const recipient = typeof record.recipient === "string" ? record.recipient : "";
        if (typeof record.id !== "string" || !sender || (recipient !== "ALL" && !parseAgent(recipient)) || typeof record.timestamp !== "string" || !Number.isFinite(Date.parse(record.timestamp)) || typeof record.taskId !== "string") continue;
        assertTaskId(record.taskId);
        const suffix = Number(record.id.match(/-(\d+)$/)?.[1] ?? 0);
        seq = Math.max(seq + 1, Number.isSafeInteger(suffix) ? suffix : 0);
        const clean = redactValue(record) as Record<string, unknown>;
        this.db.prepare("INSERT OR IGNORE INTO hub_messages (seq, id, message_json) VALUES (?, ?, ?)")
          .run(seq, record.id, JSON.stringify(clean, null, 2));
      } catch { /* Preserve malformed legacy lines; MAGI Core handles quarantine. */ }
    }
  }

  private async exportFeed(): Promise<void> {
    const target = await this.checkedHubPath("03_MESSAGES/feed.jsonl", true);
    const rows = this.db.prepare("SELECT id, message_json FROM hub_messages ORDER BY seq ASC").all() as Array<{ id: string; message_json: string }>;
    const byId = new Map(rows.map((row) => [row.id, row.message_json]));
    let existing = "";
    try { existing = await readFile(target, "utf8"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
    const seen = new Set<string>();
    const kept: string[] = [];
    for (const line of existing.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        if (typeof parsed.id === "string") {
          const canonical = byId.get(parsed.id);
          if (canonical) { kept.push(JSON.stringify(JSON.parse(canonical))); seen.add(parsed.id); continue; }
        }
      } catch { /* Preserve existing feed lines without interpreting them. */ }
      kept.push(line);
    }
    for (const row of rows) if (!seen.has(row.id)) kept.push(JSON.stringify(JSON.parse(row.message_json)));
    await replaceAtomic(target, kept.length ? `${kept.join("\n")}\n` : "");
  }

  private async reconcileExports(): Promise<void> {
    const rows = this.db.prepare("SELECT seq, message_json FROM hub_messages ORDER BY seq ASC").all() as unknown as StoredRow[];
    for (const row of rows) {
      const message = JSON.parse(row.message_json) as StoredMessage;
      try { await this.exportMessage(row.seq, message); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    if (rows.length) await this.exportFeed();
    this.db.prepare("UPDATE hub_messages SET export_state='posted' WHERE export_state='pending_export'").run();
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!columns.some((entry) => entry.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }

  private async reconcileReports(): Promise<void> {
    const rows = this.db.prepare("SELECT agent, relative_path, content_sha256, state FROM hub_reports").all() as Array<{ agent: Agent; relative_path: string; content_sha256: string; state: string }>;
    const known = new Set(rows.map((row) => `${row.agent.toLowerCase()}/${row.relative_path.split("/").at(-1)}`));
    for (const row of rows) {
      try {
        const content = await this.readText(row.relative_path);
        const hash = createHash("sha256").update(content, "utf8").digest("hex");
        if (hash !== row.content_sha256 || row.state === "pending") this.db.prepare("UPDATE hub_reports SET content_sha256=?, state='posted' WHERE agent=? AND relative_path=?").run(hash, row.agent, row.relative_path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        this.db.prepare("DELETE FROM hub_reports WHERE agent=? AND relative_path=?").run(row.agent, row.relative_path);
      }
    }
    for (const agent of AGENTS) {
      const dir = await this.checkedHubPath(`04_REPORTS/${agent.toLowerCase()}`, false);
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (!entry.isFile() || known.has(`${agent.toLowerCase()}/${entry.name}`)) continue;
        const taskId = entry.name.match(/^(TASK-[A-Z0-9][A-Z0-9-]{0,39})-.+\.md$/i)?.[1];
        if (!taskId) continue;
        const relativePath = `${dirRefForAgent(agent)}/${entry.name}`;
        const content = await this.readText(relativePath);
        const hash = createHash("sha256").update(content, "utf8").digest("hex");
        this.db.prepare("INSERT OR IGNORE INTO hub_reports (agent, task_id, relative_path, created_at, content_sha256, state) VALUES (?, ?, ?, ?, ?, 'posted')")
          .run(agent, taskId, relativePath, new Date().toISOString(), hash);
      }
    }
  }
}

function dirRefForAgent(agent: Agent): string { return `04_REPORTS/${agent.toLowerCase()}`; }
