import { app, BrowserWindow, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { WorkspaceActivityTracker } from './activityTracker';
import { OpenCodeAdapter } from './adapters/opencodeAdapter';
import { buildTaskContextSlice } from './contextSlicer';
import { MagiDatabase } from './database';
import { detectEnvironment } from './detector';
import { createTaskWorktree, getGitOverview } from './gitManager';
import { readHubMessages, readHubReportContent, readHubReports, readHubTasks, updateHubTask } from './hubSync';
import { HubMcpHost } from './mcpHost';
import { buildBalthasarHandoffPacket, validateBalthasarPlan } from './plannerBridge';
import { getTelemetrySample } from './sysmon';
import { Win32HelperClient } from './win32HelperClient';
import type { AgentUnitState, MagiSettings, MagiSnapshot } from './types';

const exeDir = path.dirname(app.getPath('exe'));
const packagedHub = path.join(exeDir, 'hub');
const devHub = 'D:\\rohit1\\MAGI\\hub';
const DEFAULT_HUB_ROOT = app.isPackaged && fs.existsSync(packagedHub) ? packagedHub : devHub;

// Keep all Chromium/Electron userData & caches on D: drive
const electronDataDir = path.join(DEFAULT_HUB_ROOT, '.magi-runtime', 'electron-userdata');
fs.mkdirSync(electronDataDir, { recursive: true });
app.setPath('userData', electronDataDir);

let mainWindow: BrowserWindow | null = null;
let db: MagiDatabase | null = null;
let helperClient: Win32HelperClient | null = null;
let openCodeAdapter: OpenCodeAdapter | null = null;
let mcpHost: HubMcpHost | null = null;
let activityTracker: WorkspaceActivityTracker | null = null;
let hubWatchers: fs.FSWatcher[] = [];
let activeProjectId: string | null = null;
let cachedEnv: Awaited<ReturnType<typeof detectEnvironment>> | null = null;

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

function getActiveHubRoot(): string {
  if (!db) return DEFAULT_HUB_ROOT;
  const projects = db.listProjects();
  const active = projects.find((p) => p.id === activeProjectId) ?? projects[0];
  if (active) {
    activeProjectId = active.id;
    return active.hubPath;
  }
  return DEFAULT_HUB_ROOT;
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
        codexCliOverride: currentSettings.codexCliOverride
      });
    } catch {
      if (!cachedEnv) {
        cachedEnv = {
          balthasar: { agent: 'BALTHASAR', name: 'Google Antigravity', found: false, path: null, version: null, mode: 'Handoff', detail: 'Detection error' },
          casper: { agent: 'CASPER', name: 'OpenCode CLI', found: false, path: null, version: null, mode: 'serve', detail: 'Detection error' },
          melchior: { agent: 'MELCHIOR', name: 'OpenAI Codex CLI', found: false, path: null, version: null, mode: 'app-server', detail: 'Detection error' },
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
  const gitOverview = await getGitOverview(magiRoot);

  const findActiveTask = (agent: string) =>
    tasks.find((t) => t.assignedAgent === agent && (t.status === 'Running' || t.status === 'Assigned'));

  const bTask = findActiveTask('BALTHASAR');
  const cTask = findActiveTask('CASPER');
  const mTask = findActiveTask('MELCHIOR');

  const casperQuota = openCodeAdapter?.isRunning()
    ? openCodeAdapter.getQuota()
    : { state: 'N/A' as const, detail: 'OpenCode server standby' };

  const agents: AgentUnitState[] = [
    {
      id: 'MELCHIOR',
      codeName: 'MELCHIOR-1',
      rank: 3,
      role: 'Implementation Developer (Codex)',
      connection: cachedEnv.melchior.found ? 'READY' : 'MISSING',
      quotaState: 'N/A',
      quotaDetail: cachedEnv.melchior.found ? 'N/A (Codex CLI quota not exposed)' : 'CLI not resolved',
      activeTaskId: mTask?.id ?? null,
      activeTaskTitle: mTask?.title ?? null,
      activeTaskStatus: mTask?.status ?? null,
      isExecuting: Boolean(activityTracker?.isRecentlyActive('MELCHIOR')),
      binary: cachedEnv.melchior
    },
    {
      id: 'BALTHASAR',
      codeName: 'BALTHASAR-2',
      rank: 1,
      role: 'Lead Architect & Coordinator (Antigravity)',
      connection: cachedEnv.balthasar.found ? 'HANDOFF_ONLY' : 'MISSING',
      quotaState: 'N/A',
      quotaDetail: 'Handoff / SDK bridge (Phase 2)',
      activeTaskId: bTask?.id ?? null,
      activeTaskTitle: bTask?.title ?? null,
      activeTaskStatus: bTask?.status ?? null,
      isExecuting: Boolean(activityTracker?.isRecentlyActive('BALTHASAR')),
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
      activeTaskId: cTask?.id ?? null,
      activeTaskTitle: cTask?.title ?? null,
      activeTaskStatus: cTask?.status ?? null,
      isExecuting: Boolean(openCodeAdapter?.isTurnRunning() || activityTracker?.isRecentlyActive('CASPER')),
      binary: cachedEnv.casper
    }
  ];

  return {
    hubRoot,
    dbPath: db.dbPath,
    projects,
    activeProjectId: activeId,
    prompts,
    approvals,
    auditLog,
    settings: currentSettings,
    tasks,
    messages,
    reports,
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

app.whenReady().then(() => {
  db = new MagiDatabase(DEFAULT_HUB_ROOT);

  ipcMain.handle('magi:get-snapshot', () => buildSnapshot(false));
  ipcMain.handle('magi:refresh', () => buildSnapshot(true));
  ipcMain.handle('magi:create-project', (_evt, payload: { name: string; rootPath: string }) => {
    if (!db) throw new Error('DB missing');
    const created = db.createProject(payload.name, payload.rootPath);
    activeProjectId = created.id;
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:select-project', (_evt, projectId: string) => {
    if (!db) throw new Error('DB missing');
    db.touchProject(projectId);
    activeProjectId = projectId;
    return buildSnapshot(false);
  });
  ipcMain.handle('magi:submit-prompt', (_evt, originalPrompt: string) => {
    if (!db) throw new Error('DB missing');
    const projects = db.listProjects();
    const targetId = activeProjectId ?? projects[0]?.id;
    if (!targetId) throw new Error('No active project');
    db.createPrompt(targetId, originalPrompt.trim());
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
  ipcMain.handle('magi:resolve-approval', async (_evt, payload: { approvalId: string; decision: 'APPROVED' | 'DECLINED' }) => {
    if (!db) throw new Error('DB missing');
    const projects = db.listProjects();
    const targetId = activeProjectId ?? projects[0]?.id;
    const item = targetId ? db.listApprovals(targetId).find((a) => a.id === payload.approvalId) : undefined;
    const resolved = db.resolveApproval(payload.approvalId, payload.decision);

    if (resolved && payload.decision === 'APPROVED' && item?.kind === 'gitWorktree') {
      const magiRoot = path.dirname(getActiveHubRoot());
      const agent = item.agent.toLowerCase() === 'casper' ? 'casper' : 'melchior';
      await createTaskWorktree(magiRoot, agent, item.taskId);
      db.logAudit('SYSTEM', 'WORKTREE_CREATED', `Created ${agent}/${item.taskId} worktree`);
    }
    return buildSnapshot(false);
  });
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
      if (!openCodeAdapter?.isRunning()) {
        const snapshot = await buildSnapshot(false);
        return { ok: false, error: 'Start OpenCode server first', snapshot };
      }
      const magiRoot = path.dirname(getActiveHubRoot());
      const pushNow = () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          void buildSnapshot(false).then((snap) => mainWindow?.webContents.send('magi:snapshot-updated', snap));
        }
      };

      try {
        db?.logAudit('CASPER', 'OPENCODE_RUN_START', payload.title);
        const runPromise = openCodeAdapter.runPrompt({
          title: payload.title,
          directory: magiRoot,
          mode: payload.mode ?? 'plan',
          prompt: payload.prompt
        });
        pushNow(); // Immediately show CASPER-3 blinking while real turn executes
        const res = await runPromise;
        await openCodeAdapter.pollQuota(magiRoot);
        db?.logAudit('CASPER', 'OPENCODE_RUN_DONE', `Session ${res.sessionId} (HTTP ${res.status})`);
        const snapshot = await buildSnapshot(false);
        return { ok: res.status >= 200 && res.status < 300, sessionId: res.sessionId, status: res.status, snapshot };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'OpenCode run failed';
        db?.logAudit('CASPER', 'OPENCODE_RUN_ERR', msg);
        const snapshot = await buildSnapshot(false);
        return { ok: false, error: msg, snapshot };
      }
    }
  );
  ipcMain.handle('magi:toggle-mcp-hub', async () => {
    const hubRoot = getActiveHubRoot();
    const magiRoot = path.dirname(hubRoot);
    if (!mcpHost) {
      mcpHost = new HubMcpHost(magiRoot, hubRoot, db!.dbPath);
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
    openCodeAdapter?.stopServer();
    const killed = helperClient ? await helperClient.killAll() : 0;
    db?.logAudit('USER', 'EMERGENCY_STOP_ALL', `Stop All invoked (helper=${Boolean(helperClient)}, res=${killed})`);
    return {
      stopped: killed,
      note: helperClient
        ? 'Stopped OpenCode server & executed Win32 TerminateJobObject(all:true).'
        : 'Stopped OpenCode server (no Win32 helper active).'
    };
  });

  createWindow();

  let watchTimer: NodeJS.Timeout | null = null;
  const triggerHubPush = () => {
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        void buildSnapshot(false).then((snap) => mainWindow?.webContents.send('magi:snapshot-updated', snap));
      }
    }, 150);
  };
  for (const rel of [
    path.join('02_TASKS', 'items'),
    path.join('03_MESSAGES', 'outbox', 'casper'),
    path.join('03_MESSAGES', 'outbox', 'melchior'),
    path.join('03_MESSAGES', 'outbox', 'balthasar')
  ]) {
    const watchDir = path.join(DEFAULT_HUB_ROOT, rel);
    if (fs.existsSync(watchDir)) {
      hubWatchers.push(fs.watch(watchDir, triggerHubPush));
    }
  }

  activityTracker = new WorkspaceActivityTracker(12_000);
  activityTracker.start(path.dirname(DEFAULT_HUB_ROOT), triggerHubPush);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  activityTracker?.stop();
  for (const w of hubWatchers) w.close();
  hubWatchers = [];
  mcpHost?.stop();
  openCodeAdapter?.stopServer();
  void helperClient?.shutdown();
  db?.close();
  if (process.platform !== 'darwin') app.quit();
});
