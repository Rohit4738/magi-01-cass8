import { app, BrowserWindow, clipboard, ipcMain, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { WorkspaceActivityTracker } from './activityTracker';
import { BalthasarRunner } from './adapters/balthasarRunner';
import { CodexRunner } from './adapters/codexRunner';
import { OpenCodeAdapter } from './adapters/opencodeAdapter';
import { AutoOrchestrator } from './autoOrchestrator';
import { buildTaskContextSlice } from './contextSlicer';
import { MagiDatabase } from './database';
import { detectEnvironment } from './detector';
import { createTaskWorktree, getGitOverview } from './gitManager';
import {
  ensureHubInitialized,
  readHubMessages,
  readHubReportContent,
  readHubReports,
  readHubTasks,
  recordAgentExchange,
  updateHubTask
} from './hubSync';
import { HubMcpHost } from './mcpHost';
import { buildBalthasarHandoffPacket, validateBalthasarPlan } from './plannerBridge';
import { getTelemetrySample } from './sysmon';
import { Win32HelperClient } from './win32HelperClient';
import type { AgentUnitState, MagiSettings, MagiSnapshot } from './types';

const exeDir = path.dirname(app.getPath('exe'));
const packagedHub = path.join(exeDir, 'hub');
const devHub = 'D:\\rohit1\\MAGI\\hub';
const DEFAULT_HUB_ROOT = app.isPackaged && fs.existsSync(packagedHub) ? packagedHub : devHub;

// Keep all Chromium/Electron userData & caches on D: drive & constrain renderer JS memory
const electronDataDir = path.join(DEFAULT_HUB_ROOT, '.magi-runtime', 'electron-userdata');
fs.mkdirSync(electronDataDir, { recursive: true });
app.setPath('userData', electronDataDir);
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=192');
app.commandLine.appendSwitch('disable-http-cache');

let mainWindow: BrowserWindow | null = null;
let db: MagiDatabase | null = null;
let helperClient: Win32HelperClient | null = null;
let openCodeAdapter: OpenCodeAdapter | null = null;
let codexRunner: CodexRunner | null = null;
const balthasarRunner = new BalthasarRunner(null);
let autoOrchestrator: AutoOrchestrator | null = null;
let mcpHost: HubMcpHost | null = null;
let mcpHostHubRoot: string | null = null;
let activityTracker: WorkspaceActivityTracker | null = null;
let hubWatchers: fs.FSWatcher[] = [];
let watchedHubRoot: string | null = null;
let watchTimer: NodeJS.Timeout | null = null;
let pushThrottleTimer: NodeJS.Timeout | null = null;
let activeProjectId: string | null = null;
let cachedEnv: Awaited<ReturnType<typeof detectEnvironment>> | null = null;
let cachedGit: { root: string; ts: number; data: Awaited<ReturnType<typeof getGitOverview>> } | null = null;

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function getActiveProjectRecord() {
  if (!db) return undefined;
  const projects = db.listProjects();
  const active = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  if (active) activeProjectId = active.id;
  return active;
}

function getActiveHubRoot(): string {
  return getActiveProjectRecord()?.hubPath ?? DEFAULT_HUB_ROOT;
}

function pushSnapshotToRenderer(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (pushThrottleTimer) return;
  pushThrottleTimer = setTimeout(() => {
    pushThrottleTimer = null;
    if (mainWindow && !mainWindow.isDestroyed()) {
      void buildSnapshot(false).then((snap) => mainWindow?.webContents.send('magi:snapshot-updated', snap));
    }
  }, 260);
}

function makeToolLogger(agent: 'BALTHASAR' | 'CASPER' | 'MELCHIOR', projectId: string, taskId: string) {
  return (ev: { tool: string; command: string; status: 'RUNNING' | 'DONE' | 'ERROR'; detail: string }) => {
    db?.recordCommandLog({
      projectId,
      taskId,
      agent,
      tool: ev.tool,
      command: ev.command,
      status: ev.status,
      detail: ev.detail
    });
    pushSnapshotToRenderer();
  };
}

function scheduleSnapshotPush(): void {
  if (watchTimer) clearTimeout(watchTimer);
  watchTimer = setTimeout(pushSnapshotToRenderer, 150);
}

async function bindActiveProjectHub(forceRebind = false): Promise<void> {
  const active = getActiveProjectRecord();
  const hubRoot = active?.hubPath ?? DEFAULT_HUB_ROOT;
  const magiRoot = path.dirname(hubRoot);
  if (active) {
    ensureHubInitialized(hubRoot, active.name, active.rootPath);
  }

  if (mcpHost && mcpHostHubRoot && mcpHostHubRoot !== hubRoot) {
    const wasRunning = mcpHost.getStatus().running;
    mcpHost.stop();
    mcpHost = null;
    mcpHostHubRoot = null;
    if (wasRunning && db) {
      mcpHost = new HubMcpHost(magiRoot, hubRoot, db.dbPath);
      mcpHostHubRoot = hubRoot;
      try {
        await mcpHost.start();
      } catch (err) {
        db.logAudit('SYSTEM', 'MCP_HUB_ERR', err instanceof Error ? err.message : 'MCP rebind failed');
      }
    }
  }

  if (watchedHubRoot === hubRoot && !forceRebind) return;
  watchedHubRoot = hubRoot;

  for (const w of hubWatchers) w.close();
  hubWatchers = [];
  activityTracker?.stop();

  for (const rel of [
    path.join('02_TASKS', 'items'),
    path.join('03_MESSAGES', 'outbox', 'casper'),
    path.join('03_MESSAGES', 'outbox', 'melchior'),
    path.join('03_MESSAGES', 'outbox', 'balthasar'),
    path.join('04_REPORTS', 'casper'),
    path.join('04_REPORTS', 'melchior'),
    path.join('04_REPORTS', 'balthasar')
  ]) {
    const watchDir = path.join(hubRoot, rel);
    if (fs.existsSync(watchDir)) {
      hubWatchers.push(fs.watch(watchDir, scheduleSnapshotPush));
    }
  }

  activityTracker = new WorkspaceActivityTracker(12_000);
  activityTracker.start(magiRoot, scheduleSnapshotPush);
}

async function buildSnapshot(forceDetect = false): Promise<MagiSnapshot> {
  if (!db) throw new Error('Database not initialized');
  const hubRoot = getActiveHubRoot();
  const magiRoot = path.dirname(hubRoot);

  const currentSettings = db.getSettings();

  if (!cachedEnv || forceDetect) {
    try {
      cachedEnv = await detectEnvironment(magiRoot, {
        openCodeCliOverride: currentSettings.openCodeCliOverride,
        codexCliOverride: currentSettings.codexCliOverride,
        agyCliOverride: currentSettings.agyCliOverride
      });
      balthasarRunner.setCliPath(cachedEnv.agyCliPath);
      if (cachedEnv.agyCliPath && (forceDetect || balthasarRunner.getQuota().state === 'N/A')) {
        void balthasarRunner.pollUsage().then(() => pushSnapshotToRenderer());
      }
    } catch {
      if (!cachedEnv) {
        cachedEnv = {
          balthasar: { agent: 'BALTHASAR', name: 'Google Antigravity', found: false, path: null, version: null, mode: 'Handoff', detail: 'Detection error' },
          casper: { agent: 'CASPER', name: 'OpenCode CLI', found: false, path: null, version: null, mode: 'serve', detail: 'Detection error' },
          melchior: { agent: 'MELCHIOR', name: 'OpenAI Codex CLI', found: false, version: null, path: null, mode: 'app-server', detail: 'Detection error' },
          agyCliPath: null,
          antigravityAppPath: null,
          toolchains: []
        };
      }
    }
  }

  const projects = db.listProjects();
  const activeId = activeProjectId ?? projects[0]?.id ?? null;
  const prompts = activeId ? db.listPrompts(activeId) : [];
  const approvals = activeId ? db.listApprovals(activeId) : [];
  const auditLog = db.listAuditLog(15);
  const tasks = readHubTasks(hubRoot);
  const messages = readHubMessages(hubRoot);
  const reports = readHubReports(hubRoot);

  const helperEntry = cachedEnv.toolchains.find((t) => t.name === 'Win32 Helper');
  const helperFound = Boolean(helperEntry?.found && helperEntry.path);
  if (helperFound && helperEntry?.path && !helperClient) {
    try {
      helperClient = new Win32HelperClient(helperEntry.path);
      await helperClient.start();
    } catch {
      helperClient = null;
    }
  }
  const telemetry = helperClient?.getLatestTelemetry() ?? getTelemetrySample(helperFound);
  const nowMs = Date.now();
  if (!cachedGit || cachedGit.root !== magiRoot || forceDetect || nowMs - cachedGit.ts > 8000) {
    cachedGit = { root: magiRoot, ts: nowMs, data: await getGitOverview(magiRoot) };
  }
  const gitOverview = cachedGit.data;

  const casperQuota = openCodeAdapter?.isRunning()
    ? openCodeAdapter.getQuota()
    : { state: 'N/A' as const, detail: currentSettings.lowRamMode ? 'Auto-unloaded (Low-RAM)' : 'OpenCode server standby' };

  const balthasarQuota = cachedEnv.agyCliPath
    ? balthasarRunner.getQuota()
    : { state: 'N/A' as const, detail: 'Install agy CLI for auto-control (or Handoff Mode)' };
  const pipeState = autoOrchestrator?.getState();
  const appRamMb = Math.round(
    app.getAppMetrics().reduce((sum, m) => sum + (m.memory?.workingSetSize ?? 0), 0) / 1024
  );

  const unitTaskFor = (unit: 'BALTHASAR' | 'CASPER' | 'MELCHIOR', liveRunning: boolean) => {
    if (pipeState?.active && pipeState.currentAgent === unit) {
      return {
        id: pipeState.currentTaskId ?? pipeState.promptId,
        title: pipeState.currentTaskTitle ?? pipeState.detail,
        status: pipeState.phaseActionLabel ?? pipeState.stage
      };
    }
    if (pipeState?.active && pipeState.currentAgent !== unit) {
      return { id: null, title: null, status: null };
    }
    if (liveRunning) {
      const runningTask = tasks.find((t) => t.assignedAgent === unit && t.status === 'Running');
      return {
        id: runningTask?.id ?? 'MANUAL-RUN',
        title: runningTask?.title ?? 'Running interactive command',
        status: 'Running'
      };
    }
    return { id: null, title: null, status: null };
  };

  const bUnit = unitTaskFor('BALTHASAR', balthasarRunner.isExecuting());
  const cUnit = unitTaskFor('CASPER', Boolean(openCodeAdapter?.isTurnRunning()));
  const mUnit = unitTaskFor('MELCHIOR', Boolean(codexRunner?.isExecuting()));

  const agents: AgentUnitState[] = [
    {
      id: 'MELCHIOR',
      codeName: 'MELCHIOR-1',
      rank: 3,
      role: 'Implementation Developer (Codex)',
      connection: cachedEnv.melchior.found ? 'READY' : 'MISSING',
      quotaState: 'N/A',
      quotaDetail: cachedEnv.melchior.found ? 'Codex CLI connected' : 'CLI not resolved',
      activeTaskId: mUnit.id,
      activeTaskTitle: mUnit.title,
      activeTaskStatus: mUnit.status,
      isExecuting: Boolean(codexRunner?.isExecuting() || (pipeState?.active && pipeState.currentAgent === 'MELCHIOR')),
      ramMb: codexRunner?.getPid() ? 1 : null,
      binary: cachedEnv.melchior
    },
    {
      id: 'BALTHASAR',
      codeName: 'BALTHASAR-2',
      rank: 1,
      role: 'Lead Architect & Coordinator (Antigravity)',
      connection: cachedEnv.agyCliPath ? 'READY' : cachedEnv.balthasar.found ? 'HANDOFF_ONLY' : 'MISSING',
      quotaState: balthasarQuota.state,
      quotaDetail: balthasarQuota.detail,
      activeTaskId: bUnit.id,
      activeTaskTitle: bUnit.title,
      activeTaskStatus: bUnit.status,
      isExecuting: Boolean(balthasarRunner.isExecuting() || (pipeState?.active && pipeState.currentAgent === 'BALTHASAR')),
      ramMb: balthasarRunner.getPid() ? 1 : null,
      binary: cachedEnv.balthasar
    },
    {
      id: 'CASPER',
      codeName: 'CASPER-3',
      rank: 2,
      role: 'Research, QA & Co-Dev (OpenCode)',
      connection: cachedEnv.casper.found ? 'READY' : 'MISSING',
      quotaState: casperQuota.state,
      quotaDetail: casperQuota.detail,
      activeTaskId: cUnit.id,
      activeTaskTitle: cUnit.title,
      activeTaskStatus: cUnit.status,
      isExecuting: Boolean(openCodeAdapter?.isTurnRunning() || (pipeState?.active && pipeState.currentAgent === 'CASPER')),
      ramMb: openCodeAdapter?.getPid() ? 1 : null,
      binary: cachedEnv.casper
    }
  ];

  const commandLog = activeId ? db.listCommandLog(activeId, 60) : [];

  return {
    hubRoot,
    dbPath: db.dbPath,
    projects,
    activeProjectId: activeId,
    prompts,
    approvals,
    auditLog,
    commandLog,
    settings: currentSettings,
    tasks,
    messages: messages.slice(0, 45),
    reports: reports.slice(0, 35),
    agents,
    toolchains: cachedEnv.toolchains,
    telemetry,
    git: {
      isGitRepo: gitOverview.isGitRepo,
      currentBranch: gitOverview.currentBranch,
      worktreeCount: gitOverview.worktrees.length,
      dirtyCount: gitOverview.dirtyCount,
      changedFiles: gitOverview.changedFiles,
      recentCommits: gitOverview.recentCommits
    },
    openCodeRunning: Boolean(openCodeAdapter?.isRunning()),
    mcpHub: mcpHost?.getStatus() ?? { running: false, url: null, port: null },
    pipeline: pipeState ?? {
      active: false,
      stage: 'IDLE',
      promptId: null,
      plannerUsed: null,
      currentTaskId: null,
      currentTaskTitle: null,
      currentAgent: null,
      phaseActionLabel: null,
      completedTasks: 0,
      totalTasks: 0,
      reviewCycle: 0,
      detail: 'MAGI Autonomous Pipeline standby.',
      finalReportPath: null,
      error: null
    },
    appRamMb,
    dbHealth: db.quickCheck(),
    lastRefreshedAt: new Date().toISOString()
  };
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 960,
    minHeight: 640,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#07090d',
    title: 'MAGI // Multi-Agent Generative Intelligence',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error(`Renderer failed to load (${code}): ${desc}`);
    mainWindow?.show();
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void mainWindow.loadURL(devServerUrl);
  } else {
    const indexHtml = path.join(__dirname, '..', 'dist', 'index.html');
    void mainWindow.loadFile(indexHtml);
  }
}

async function ensureOpenCodeRunning(): Promise<OpenCodeAdapter | null> {
  if (!cachedEnv) await buildSnapshot(true);
  if (openCodeAdapter?.isRunning()) return openCodeAdapter;
  const cliPath = cachedEnv?.casper.path;
  if (!cliPath) return null;
  openCodeAdapter = new OpenCodeAdapter(cliPath);
  await openCodeAdapter.startServer();
  await openCodeAdapter.pollQuota(path.dirname(getActiveHubRoot())).catch(() => {});
  return openCodeAdapter;
}

async function ensureMcpHubRunning(): Promise<void> {
  const hubRoot = getActiveHubRoot();
  const magiRoot = path.dirname(hubRoot);
  ensureHubInitialized(hubRoot, getActiveProjectRecord()?.name ?? 'MAGI', magiRoot);
  if (mcpHost && mcpHostHubRoot !== hubRoot) {
    mcpHost.stop();
    mcpHost = null;
    mcpHostHubRoot = null;
  }
  if (!mcpHost) {
    mcpHost = new HubMcpHost(magiRoot, hubRoot, db!.dbPath);
    mcpHostHubRoot = hubRoot;
  }
  if (!mcpHost.getStatus().running) {
    await mcpHost.start();
  }
}

app.whenReady().then(() => {
  db = new MagiDatabase(DEFAULT_HUB_ROOT);
  autoOrchestrator = new AutoOrchestrator({
    db: () => db!,
    getBalthasar: () => balthasarRunner,
    getCodex: () => {
      const cliPath = cachedEnv?.melchior.path;
      if (!cliPath) return null;
      if (!codexRunner) codexRunner = new CodexRunner(cliPath);
      return codexRunner;
    },
    ensureOpenCode: ensureOpenCodeRunning,
    unloadIdleOpenCode: () => {
      if (openCodeAdapter?.isRunning() && !openCodeAdapter.isTurnRunning()) {
        openCodeAdapter.stopServer();
        db?.logAudit('SYSTEM', 'LOW_RAM_UNLOAD', 'Stopped idle opencode serve to free RAM');
        pushSnapshotToRenderer();
      }
    },
    ensureMcpHub: ensureMcpHubRunning,
    getSettings: () => db!.getSettings(),
    pushSnapshot: pushSnapshotToRenderer
  });

  ipcMain.handle('magi:get-snapshot', () => buildSnapshot(false));
  ipcMain.handle('magi:refresh', () => buildSnapshot(true));
  ipcMain.handle('magi:create-project', async (_evt, payload: { name: string; rootPath: string }) => {
    if (!db) throw new Error('DB missing');
    const created = db.createProject(payload.name, payload.rootPath);
    activeProjectId = created.id;
    await bindActiveProjectHub(true);
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:select-project', async (_evt, projectId: string) => {
    if (!db) throw new Error('DB missing');
    db.touchProject(projectId);
    activeProjectId = projectId;
    await bindActiveProjectHub(true);
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:submit-prompt', async (_evt, originalPrompt: string) => {
    if (!db) throw new Error('DB missing');
    if (!cachedEnv) await buildSnapshot(true);
    const active = getActiveProjectRecord();
    if (!active) throw new Error('No active project');
    const created = db.createPrompt(active.id, originalPrompt.trim());
    if (autoOrchestrator && !autoOrchestrator.isRunning()) {
      void autoOrchestrator.planPrompt(active, created.id);
    }
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:plan-prompt', async (_evt, promptId: string) => {
    if (!db) throw new Error('DB missing');
    if (!cachedEnv) await buildSnapshot(true);
    const active = getActiveProjectRecord();
    if (!active) throw new Error('No active project');
    if (autoOrchestrator && !autoOrchestrator.isRunning()) {
      void autoOrchestrator.planPrompt(active, promptId);
    }
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:approve-and-run', async (_evt, promptId: string) => {
    if (!db) throw new Error('DB missing');
    if (!cachedEnv) await buildSnapshot(true);
    const active = getActiveProjectRecord();
    if (!active) throw new Error('No active project');
    for (const apr of db.listApprovals(active.id)) {
      if (apr.status === 'PENDING' && apr.kind === 'planApproval' && apr.taskId === promptId) {
        db.resolveApproval(apr.id, 'APPROVED');
      }
    }
    if (autoOrchestrator && !autoOrchestrator.isRunning()) {
      void autoOrchestrator.executeApprovedPlan(active, promptId);
    }
    return buildSnapshot(false);
  });
  ipcMain.handle(
    'magi:submit-feedback',
    async (_evt, payload: { promptId: string; taskId?: string | null; feedback: string }) => {
      if (!db) throw new Error('DB missing');
      if (!cachedEnv) await buildSnapshot(true);
      const active = getActiveProjectRecord();
      if (!active) throw new Error('No active project');
      const feedback = payload.feedback.trim();
      if (!feedback) return buildSnapshot(false);
      if (autoOrchestrator && !autoOrchestrator.isRunning()) {
        void autoOrchestrator.applyUserFeedback(active, payload.promptId, feedback, payload.taskId);
      }
      return buildSnapshot(false);
    }
  );
  ipcMain.handle('magi:free-idle-ram', async () => {
    if (openCodeAdapter?.isRunning() && !openCodeAdapter.isTurnRunning()) {
      openCodeAdapter.stopServer();
    }
    if (!balthasarRunner.isExecuting()) {
      balthasarRunner.stop();
    }
    db?.logAudit('USER', 'FREE_IDLE_RAM', 'Unloaded idle OpenCode/agent processes');
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:get-balthasar-packet', (_evt, promptId: string) => {
    if (!db) throw new Error('DB missing');
    const projects = db.listProjects();
    const proj = projects.find((p) => p.id === activeProjectId) ?? projects[0];
    if (!proj) throw new Error('No active project');
    const prompt = db.listPrompts(proj.id).find((p) => p.id === promptId);
    if (!prompt) throw new Error('Prompt not found');
    return buildBalthasarHandoffPacket(proj.name, proj.rootPath, prompt.originalPrompt);
  });
  ipcMain.handle(
    'magi:apply-balthasar-plan',
    async (_evt, payload: { promptId: string; rawJson: string }) => {
      if (!db) throw new Error('DB missing');
      const result = validateBalthasarPlan(payload.rawJson);
      if (!result.valid || !result.plan) {
        return { ok: false, errors: result.errors };
      }

      const hubRoot = getActiveHubRoot();
      const itemsDir = path.join(hubRoot, '02_TASKS', 'items');
      fs.mkdirSync(itemsDir, { recursive: true });
      for (const task of result.plan.tasks) {
        const taskPath = path.join(itemsDir, `${task.id}.json`);
        if (!fs.existsSync(taskPath)) {
          fs.writeFileSync(
            taskPath,
            JSON.stringify(
              {
                ...task,
                priority: task.priority ?? 'medium',
                status: 'Ready'
              },
              null,
              2
            ),
            'utf-8'
          );
        }
      }

      db.approvePromptPlan(payload.promptId, result.plan.improvedPrompt);
      const snapshot = await buildSnapshot(false);
      return { ok: true, errors: [], snapshot };
    }
  );
  ipcMain.handle(
    'magi:resolve-approval',
    async (
      _evt,
      payload: { approvalId: string; decision: 'APPROVED' | 'DECLINED' | 'FEEDBACK'; feedback?: string }
    ) => {
      if (!db) throw new Error('DB missing');
      const active = getActiveProjectRecord();
      const targetId = active?.id;
      const item = targetId ? db.listApprovals(targetId).find((a) => a.id === payload.approvalId) : undefined;
      const resolved = db.resolveApproval(payload.approvalId, payload.decision, payload.feedback);

      if (resolved && item) {
        if (payload.decision === 'APPROVED' && item.kind === 'gitWorktree') {
          const magiRoot = path.dirname(getActiveHubRoot());
          const agent = item.agent.toLowerCase() === 'casper' ? 'casper' : 'melchior';
          await createTaskWorktree(magiRoot, agent, item.taskId);
          db.logAudit('SYSTEM', 'WORKTREE_CREATED', `Created ${agent}/${item.taskId} worktree`);
        } else if (item.kind === 'planApproval' && active) {
          if (payload.decision === 'APPROVED' && autoOrchestrator && !autoOrchestrator.isRunning()) {
            void autoOrchestrator.executeApprovedPlan(active, item.taskId);
          } else if (payload.decision === 'DECLINED') {
            db.updatePromptStatus(item.taskId, 'FAILED');
          } else if (
            payload.decision === 'FEEDBACK' &&
            payload.feedback?.trim() &&
            autoOrchestrator &&
            !autoOrchestrator.isRunning()
          ) {
            void autoOrchestrator.applyUserFeedback(active, item.taskId, payload.feedback.trim());
          }
        }
      }
      return buildSnapshot(false);
    }
  );
  ipcMain.handle('magi:request-worktree', (_evt, payload: { taskId: string; agent: 'melchior' | 'casper' }) => {
    if (!db) throw new Error('DB missing');
    const projects = db.listProjects();
    const targetId = activeProjectId ?? projects[0]?.id;
    if (!targetId) throw new Error('No active project');
    db.createApproval(
      targetId,
      payload.taskId,
      payload.agent.toUpperCase(),
      'gitWorktree',
      `Create isolated git worktree .worktrees/${payload.agent}/${payload.taskId}`
    );
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:backup-db', async () => {
    if (!db) throw new Error('DB missing');
    const backupDir = path.join(getActiveHubRoot(), '.magi-runtime', 'backups');
    const destPath = db.backupDatabase(backupDir);
    const snapshot = await buildSnapshot(false);
    return { path: destPath, snapshot };
  });
  ipcMain.handle('magi:clear-memory', () => {
    if (!db) throw new Error('DB missing');
    const projects = db.listProjects();
    const targetId = activeProjectId ?? projects[0]?.id;
    if (!targetId) throw new Error('No active project');
    db.clearProjectMemory(targetId);
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:save-settings', async (_evt, next: Partial<MagiSettings>) => {
    if (!db) throw new Error('DB missing');
    const saved = db.saveSettings(next);
    if (helperClient?.isRunning()) {
      await helperClient.sendCommand({ cmd: 'telemetry.stop' }, 2000);
      await helperClient.sendCommand(
        { cmd: 'telemetry.start', intervalMs: saved.telemetryIntervalMs, includeGpu: true, includeProcesses: true },
        2000
      );
    }
    return buildSnapshot(true);
  });
  ipcMain.handle('magi:read-report', (_evt, fullPath: string) => {
    return readHubReportContent(getActiveHubRoot(), fullPath);
  });
  ipcMain.handle(
    'magi:update-hub-task',
    (_evt, payload: { taskId: string; patch: { status?: string; assignedAgent?: string } }) => {
      const updated = updateHubTask(getActiveHubRoot(), payload.taskId, payload.patch);
      db?.logAudit('USER', 'TASK_UPDATED', `${updated.id} -> ${updated.assignedAgent} (${updated.status})`);
      return buildSnapshot(false);
    }
  );
  ipcMain.handle('magi:toggle-opencode', async () => {
    if (!cachedEnv) await buildSnapshot(true);
    const cliPath = cachedEnv?.casper.path;
    if (openCodeAdapter?.isRunning()) {
      openCodeAdapter.stopServer();
      db?.logAudit('USER', 'OPENCODE_STOPPED', 'Stopped opencode serve');
    } else if (cliPath) {
      openCodeAdapter = new OpenCodeAdapter(cliPath);
      await openCodeAdapter.startServer();
      const magiRoot = path.dirname(getActiveHubRoot());
      await openCodeAdapter.pollQuota(magiRoot);
      db?.logAudit('USER', 'OPENCODE_STARTED', 'Started opencode serve and polled quota');
    }
    return buildSnapshot(false);
  });
  ipcMain.handle(
    'magi:run-opencode-prompt',
    async (_evt, payload: { title: string; prompt: string; mode?: 'plan' | 'build' }) => {
      if (!cachedEnv) await buildSnapshot(true);
      if (!openCodeAdapter?.isRunning()) {
        if (!cachedEnv?.casper.path) {
          const snapshot = await buildSnapshot(false);
          return { ok: false, error: 'OpenCode CLI not found on this machine', snapshot };
        }
        openCodeAdapter = new OpenCodeAdapter(cachedEnv.casper.path);
        await openCodeAdapter.startServer();
      }
      const active = getActiveProjectRecord();
      const hubRoot = getActiveHubRoot();
      const magiRoot = path.dirname(hubRoot);

      try {
        db?.logAudit('CASPER', 'OPENCODE_RUN_START', payload.title);
        const runPromise = openCodeAdapter.runPrompt({
          title: payload.title,
          directory: magiRoot,
          mode: payload.mode ?? 'plan',
          prompt: payload.prompt,
          onToolEvent: makeToolLogger('CASPER', active?.id ?? 'MAGI', payload.title)
        });
        pushSnapshotToRenderer();
        const res = await runPromise;
        await openCodeAdapter.pollQuota(magiRoot);

        const ok = res.status >= 200 && res.status < 300;
        let reportPath: string | undefined;
        if (ok) {
          reportPath = recordAgentExchange(hubRoot, {
            projectId: active?.id ?? 'MAGI',
            taskId: payload.title.slice(0, 32) || 'CASPER-RUN',
            sender: 'CASPER',
            recipient: 'BALTHASAR',
            type: 'OPENCODE_RUN',
            summary: (res.responseText || `OpenCode session ${res.sessionId} completed (HTTP ${res.status})`).slice(0, 220),
            reportTitle: `CASPER Run: ${payload.title}`,
            reportBody: res.responseText || `(Session ${res.sessionId} completed with HTTP ${res.status})`
          });
        }
        db?.logAudit('CASPER', 'OPENCODE_RUN_DONE', `Session ${res.sessionId} (HTTP ${res.status})`);
        const snapshot = await buildSnapshot(false);
        return {
          ok,
          sessionId: res.sessionId,
          status: res.status,
          responseText: res.responseText,
          reportPath,
          error: ok ? undefined : `OpenCode returned HTTP ${res.status}`,
          snapshot
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'OpenCode run failed';
        db?.logAudit('CASPER', 'OPENCODE_RUN_ERR', msg);
        const snapshot = await buildSnapshot(false);
        return { ok: false, error: msg, snapshot };
      }
    }
  );
  ipcMain.handle('magi:run-codex-prompt', async (_evt, payload: { title: string; prompt: string }) => {
    if (!cachedEnv) await buildSnapshot(true);
    const cliPath = cachedEnv?.melchior.path;
    if (!cliPath) {
      const snapshot = await buildSnapshot(false);
      return { ok: false, error: 'Codex CLI not resolved on this machine', snapshot };
    }
    const active = getActiveProjectRecord();
    const hubRoot = getActiveHubRoot();
    const magiRoot = path.dirname(hubRoot);
    codexRunner = new CodexRunner(cliPath);

    try {
      db?.logAudit('MELCHIOR', 'CODEX_RUN_START', payload.title);
      const runPromise = codexRunner.runPrompt(
        magiRoot,
        payload.prompt,
        240_000,
        undefined,
        makeToolLogger('MELCHIOR', active?.id ?? 'MAGI', payload.title)
      );
      pushSnapshotToRenderer();
      const res = await runPromise;

      let reportPath: string | undefined;
      if (res.ok || res.outputText) {
        reportPath = recordAgentExchange(hubRoot, {
          projectId: active?.id ?? 'MAGI',
          taskId: payload.title.slice(0, 32) || 'MELCHIOR-RUN',
          sender: 'MELCHIOR',
          recipient: 'BALTHASAR',
          type: 'IMPL_REPORT',
          summary: (res.outputText || res.error || 'Codex run completed').slice(0, 220),
          reportTitle: `MELCHIOR Run: ${payload.title}`,
          reportBody: res.outputText || res.error || '(No output text)'
        });
      }
      db?.logAudit(
        'MELCHIOR',
        res.ok ? 'CODEX_RUN_DONE' : 'CODEX_RUN_ERR',
        res.ok ? `Codex completed (${res.eventsCount} events)` : res.error ?? 'Codex failed'
      );
      const snapshot = await buildSnapshot(false);
      return { ok: res.ok, outputText: res.outputText, reportPath, error: res.error, snapshot };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Codex run failed';
      db?.logAudit('MELCHIOR', 'CODEX_RUN_ERR', msg);
      const snapshot = await buildSnapshot(false);
      return { ok: false, error: msg, snapshot };
    }
  });
  ipcMain.handle(
    'magi:run-balthasar-prompt',
    async (_evt, payload: { title: string; prompt: string; mode?: 'plan' | 'auto' | 'accept-edits' }) => {
      if (!cachedEnv) await buildSnapshot(true);
      if (!balthasarRunner.isAvailable()) {
        const snapshot = await buildSnapshot(false);
        return { ok: false, error: 'Antigravity CLI (agy.exe) not resolved', snapshot };
      }
      const active = getActiveProjectRecord();
      const hubRoot = getActiveHubRoot();
      const magiRoot = path.dirname(hubRoot);
      try {
        db?.logAudit('BALTHASAR', 'AGY_RUN_START', payload.title);
        const runPromise = balthasarRunner.runPrompt(magiRoot, payload.prompt, {
          mode: payload.mode ?? 'plan',
          disableSlashCommands: (payload.mode ?? 'plan') === 'plan',
          onToolEvent: makeToolLogger('BALTHASAR', active?.id ?? 'MAGI', payload.title)
        });
        pushSnapshotToRenderer();
        const res = await runPromise;
        void balthasarRunner.pollUsage().catch(() => {});
        let reportPath: string | undefined;
        if (res.ok || res.outputText) {
          reportPath = recordAgentExchange(hubRoot, {
            projectId: active?.id ?? 'MAGI',
            taskId: payload.title.slice(0, 32) || 'BALTHASAR-RUN',
            sender: 'BALTHASAR',
            recipient: 'ALL',
            type: 'STATUS_UPDATE',
            summary: (res.outputText || res.error || 'BALTHASAR run completed').slice(0, 220),
            reportTitle: `BALTHASAR Run: ${payload.title}`,
            reportBody: res.outputText || res.error || '(No output text)'
          });
        }
        const snapshot = await buildSnapshot(false);
        return { ok: res.ok, outputText: res.outputText, reportPath, error: res.error, snapshot };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'BALTHASAR run failed';
        const snapshot = await buildSnapshot(false);
        return { ok: false, error: msg, snapshot };
      }
    }
  );
  ipcMain.handle('magi:open-antigravity', async (_evt, promptId?: string) => {
    if (!db) throw new Error('DB missing');
    if (!cachedEnv) await buildSnapshot(true);
    const active = getActiveProjectRecord();
    if (!active) return { ok: false, note: 'No active project attached.' };

    ensureHubInitialized(active.hubPath, active.name, active.rootPath);
    let copiedPacket = false;
    if (promptId) {
      const prompt = db.listPrompts(active.id).find((p) => p.id === promptId);
      if (prompt) {
        const packet = buildBalthasarHandoffPacket(active.name, active.rootPath, prompt.originalPrompt);
        clipboard.writeText(packet);
        copiedPacket = true;
      }
    }

    const agyExe = cachedEnv?.antigravityAppPath;
    if (agyExe && fs.existsSync(agyExe)) {
      spawn(agyExe, [active.rootPath], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
      db.logAudit('BALTHASAR', 'OPEN_ANTIGRAVITY', `Opened ${active.rootPath}${copiedPacket ? ' (packet copied)' : ''}`);
      return {
        ok: true,
        note: copiedPacket
          ? 'Handoff packet copied to clipboard & Antigravity launched on project workspace.'
          : 'Antigravity launched on project workspace.'
      };
    }

    await shell.openPath(active.rootPath);
    return {
      ok: true,
      note: copiedPacket
        ? 'Handoff packet copied & workspace folder opened (Antigravity.exe path not detected).'
        : 'Opened project folder (Antigravity.exe path not detected).'
    };
  });
  ipcMain.handle('magi:toggle-mcp-hub', async () => {
    const hubRoot = getActiveHubRoot();
    const magiRoot = path.dirname(hubRoot);
    ensureHubInitialized(hubRoot, getActiveProjectRecord()?.name ?? 'MAGI', magiRoot);
    if (mcpHost && mcpHostHubRoot !== hubRoot) {
      mcpHost.stop();
      mcpHost = null;
      mcpHostHubRoot = null;
    }
    if (!mcpHost) {
      mcpHost = new HubMcpHost(magiRoot, hubRoot, db!.dbPath);
      mcpHostHubRoot = hubRoot;
    }
    if (mcpHost.getStatus().running) {
      mcpHost.stop();
      db?.logAudit('USER', 'MCP_HUB_STOPPED', 'Stopped magi-hub-mcp');
    } else {
      const st = await mcpHost.start();
      db?.logAudit('USER', 'MCP_HUB_STARTED', `Started magi-hub-mcp on ${st.url ?? '127.0.0.1'}`);
    }
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:get-context-slice', (_evt, taskId: string) => {
    const hubRoot = getActiveHubRoot();
    const task = readHubTasks(hubRoot).find((t) => t.id === taskId);
    if (!task) throw new Error(`Task ${taskId} not found`);
    return buildTaskContextSlice({
      hubRoot,
      task,
      recentMessages: readHubMessages(hubRoot)
    });
  });
  ipcMain.handle('magi:verify-system', async () => {
    const snapshot = await buildSnapshot(true);
    const helperPing = helperClient ? await helperClient.sendCommand({ cmd: 'status' }, 2000) : null;
    const checks = [
      `DB:${snapshot.dbHealth}`,
      `Helper:${helperPing?.ok ? 'OK' : 'OFFLINE'}`,
      `Git:${snapshot.git.isGitRepo ? 'OK' : 'NO_REPO'}`,
      `AgyCLI:${cachedEnv?.agyCliPath ? 'OK' : 'MISSING'}`,
      `OpenCodeCLI:${cachedEnv?.casper.found ? 'OK' : 'MISSING'}`,
      `CodexCLI:${cachedEnv?.melchior.found ? 'OK' : 'MISSING'}`
    ];
    const ok = snapshot.dbHealth === 'ok' && Boolean(helperPing?.ok);
    const summary = checks.join(' | ');
    db?.logAudit('SYSTEM', 'VERIFY_SYSTEM', summary);
    return { ok, summary, snapshot };
  });
  ipcMain.handle('magi:open-path', async (_evt, targetPath: string) => {
    if (fs.existsSync(targetPath)) {
      await shell.openPath(targetPath);
    }
  });
  ipcMain.handle('magi:stop-all', async () => {
    autoOrchestrator?.stop();
    balthasarRunner.stop();
    openCodeAdapter?.stopServer();
    codexRunner?.stop();
    const killed = helperClient ? await helperClient.killAll() : 0;
    db?.logAudit('USER', 'EMERGENCY_STOP_ALL', `Stop All invoked (helper=${Boolean(helperClient)}, res=${killed})`);
    pushSnapshotToRenderer();
    return {
      stopped: killed,
      note: helperClient
        ? 'Stopped pipeline, BALTHASAR/OpenCode/Codex & executed Win32 TerminateJobObject(all:true).'
        : 'Stopped pipeline and BALTHASAR/OpenCode/Codex.'
    };
  });

  createWindow();
  void bindActiveProjectHub(true);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  autoOrchestrator?.stop();
  balthasarRunner.stop();
  activityTracker?.stop();
  for (const w of hubWatchers) w.close();
  hubWatchers = [];
  mcpHost?.stop();
  codexRunner?.stop();
  openCodeAdapter?.stopServer();
  void helperClient?.shutdown();
  db?.close();
  if (process.platform !== 'darwin') app.quit();
});
