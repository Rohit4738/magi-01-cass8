import { app, BrowserWindow, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { MagiDatabase } from './database';
import { detectEnvironment } from './detector';
import { getGitOverview } from './gitManager';
import { readHubMessages, readHubReports, readHubTasks } from './hubSync';
import { getTelemetrySample } from './sysmon';
import type { AgentUnitState, MagiSnapshot } from './types';

const DEFAULT_HUB_ROOT = 'D:\\rohit1\\MAGI\\hub';

let mainWindow: BrowserWindow | null = null;
let db: MagiDatabase | null = null;
let activeProjectId: string | null = null;
let cachedEnv: Awaited<ReturnType<typeof detectEnvironment>> | null = null;

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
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

  if (!cachedEnv || forceDetect) {
    cachedEnv = await detectEnvironment(magiRoot);
  }

  const projects = db.listProjects();
  const activeId = activeProjectId ?? projects[0]?.id ?? null;
  const prompts = activeId ? db.listPrompts(activeId) : [];
  const tasks = readHubTasks(hubRoot);
  const messages = readHubMessages(hubRoot);
  const reports = readHubReports(hubRoot);

  const helperFound = cachedEnv.toolchains.some((t) => t.name === 'Win32 Helper' && t.found);
  const telemetry = getTelemetrySample(helperFound);
  const gitOverview = await getGitOverview(magiRoot);

  const findActiveTask = (agent: string) =>
    tasks.find((t) => t.assignedAgent === agent && (t.status === 'Running' || t.status === 'Assigned'));

  const bTask = findActiveTask('BALTHASAR');
  const cTask = findActiveTask('CASPER');
  const mTask = findActiveTask('MELCHIOR');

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
      binary: cachedEnv.balthasar
    },
    {
      id: 'CASPER',
      codeName: 'CASPER-3',
      rank: 2,
      role: 'Research, QA & Co-Dev (OpenCode)',
      connection: cachedEnv.casper.found ? 'READY' : 'MISSING',
      quotaState: 'N/A',
      quotaDetail: 'N/A (Unmetered / awaiting Phase 2 serve poller)',
      activeTaskId: cTask?.id ?? null,
      activeTaskTitle: cTask?.title ?? null,
      binary: cachedEnv.casper
    }
  ];

  return {
    hubRoot,
    dbPath: db.dbPath,
    projects,
    activeProjectId: activeId,
    prompts,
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
      dirtyCount: gitOverview.dirtyCount
    },
    lastRefreshedAt: new Date().toISOString()
  };
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#090b0f',
    title: 'MAGI // Multi-Agent Generative Intelligence',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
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
  ipcMain.handle('magi:open-path', async (_evt, targetPath: string) => {
    if (fs.existsSync(targetPath)) {
      await shell.openPath(targetPath);
    }
  });
  ipcMain.handle('magi:stop-all', () => {
    db?.logAudit('USER', 'EMERGENCY_STOP_ALL', 'Stop All invoked (0 live child processes in Phase 1)');
    return { stopped: 0, note: 'No active child processes running yet (Phase 2 attaches live adapters).' };
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  db?.close();
  if (process.platform !== 'darwin') app.quit();
});
