import { contextBridge, ipcRenderer } from 'electron';
import type { MagiSettings, MagiSnapshot } from './types';

export interface MagiApi {
  getSnapshot: () => Promise<MagiSnapshot>;
  refresh: () => Promise<MagiSnapshot>;
  createProject: (name: string, rootPath: string) => Promise<MagiSnapshot>;
  selectProject: (projectId: string) => Promise<MagiSnapshot>;
  submitPrompt: (originalPrompt: string) => Promise<MagiSnapshot>;
  planPrompt: (promptId: string) => Promise<MagiSnapshot>;
  approveAndRunPlan: (promptId: string) => Promise<MagiSnapshot>;
  submitFeedback: (promptId: string, feedback: string, taskId?: string | null) => Promise<MagiSnapshot>;
  freeIdleRam: () => Promise<MagiSnapshot>;
  getBalthasarPacket: (promptId: string) => Promise<string>;
  applyBalthasarPlan: (promptId: string, rawJson: string) => Promise<{ ok: boolean; errors: string[]; snapshot?: MagiSnapshot }>;
  resolveApproval: (
    approvalId: string,
    decision: 'APPROVED' | 'DECLINED' | 'FEEDBACK',
    feedback?: string
  ) => Promise<MagiSnapshot>;
  requestTaskWorktree: (taskId: string, agent: 'melchior' | 'casper') => Promise<MagiSnapshot>;
  backupDatabase: () => Promise<{ path: string; snapshot: MagiSnapshot }>;
  clearProjectMemory: () => Promise<MagiSnapshot>;
  saveSettings: (settings: Partial<MagiSettings>) => Promise<MagiSnapshot>;
  readHubReport: (fullPath: string) => Promise<string>;
  updateHubTask: (taskId: string, patch: { status?: string; assignedAgent?: string }) => Promise<MagiSnapshot>;
  toggleOpenCodeServer: () => Promise<MagiSnapshot>;
  runOpenCodePrompt: (title: string, prompt: string, mode?: 'plan' | 'build') => Promise<{
    ok: boolean;
    sessionId?: string;
    status?: number;
    responseText?: string;
    reportPath?: string;
    error?: string;
    snapshot: MagiSnapshot;
  }>;
  runCodexPrompt: (title: string, prompt: string) => Promise<{
    ok: boolean;
    outputText?: string;
    reportPath?: string;
    error?: string;
    snapshot: MagiSnapshot;
  }>;
  runBalthasarPrompt: (title: string, prompt: string, mode?: 'plan' | 'auto' | 'accept-edits') => Promise<{
    ok: boolean;
    outputText?: string;
    reportPath?: string;
    error?: string;
    snapshot: MagiSnapshot;
  }>;
  openAntigravity: (promptId?: string) => Promise<{ ok: boolean; note: string }>;
  toggleMcpHub: () => Promise<MagiSnapshot>;
  getTaskContextSlice: (taskId: string) => Promise<string>;
  verifySystem: () => Promise<{ ok: boolean; summary: string; snapshot: MagiSnapshot }>;
  onSnapshotUpdate: (cb: (snap: MagiSnapshot) => void) => () => void;
  openPath: (targetPath: string) => Promise<void>;
  emergencyStopAll: () => Promise<{ stopped: number; note: string }>;
}

const api: MagiApi = {
  getSnapshot: () => ipcRenderer.invoke('magi:get-snapshot'),
  refresh: () => ipcRenderer.invoke('magi:refresh'),
  createProject: (name, rootPath) => ipcRenderer.invoke('magi:create-project', { name, rootPath }),
  selectProject: (projectId) => ipcRenderer.invoke('magi:select-project', projectId),
  submitPrompt: (originalPrompt) => ipcRenderer.invoke('magi:submit-prompt', originalPrompt),
  planPrompt: (promptId) => ipcRenderer.invoke('magi:plan-prompt', promptId),
  approveAndRunPlan: (promptId) => ipcRenderer.invoke('magi:approve-and-run', promptId),
  submitFeedback: (promptId, feedback, taskId) =>
    ipcRenderer.invoke('magi:submit-feedback', { promptId, feedback, taskId }),
  freeIdleRam: () => ipcRenderer.invoke('magi:free-idle-ram'),
  getBalthasarPacket: (promptId) => ipcRenderer.invoke('magi:get-balthasar-packet', promptId),
  applyBalthasarPlan: (promptId, rawJson) => ipcRenderer.invoke('magi:apply-balthasar-plan', { promptId, rawJson }),
  resolveApproval: (approvalId, decision, feedback) =>
    ipcRenderer.invoke('magi:resolve-approval', { approvalId, decision, feedback }),
  requestTaskWorktree: (taskId, agent) => ipcRenderer.invoke('magi:request-worktree', { taskId, agent }),
  backupDatabase: () => ipcRenderer.invoke('magi:backup-db'),
  clearProjectMemory: () => ipcRenderer.invoke('magi:clear-memory'),
  saveSettings: (settings) => ipcRenderer.invoke('magi:save-settings', settings),
  readHubReport: (fullPath) => ipcRenderer.invoke('magi:read-report', fullPath),
  updateHubTask: (taskId, patch) => ipcRenderer.invoke('magi:update-hub-task', { taskId, patch }),
  toggleOpenCodeServer: () => ipcRenderer.invoke('magi:toggle-opencode'),
  runOpenCodePrompt: (title, prompt, mode) => ipcRenderer.invoke('magi:run-opencode-prompt', { title, prompt, mode }),
  runCodexPrompt: (title, prompt) => ipcRenderer.invoke('magi:run-codex-prompt', { title, prompt }),
  runBalthasarPrompt: (title, prompt, mode) => ipcRenderer.invoke('magi:run-balthasar-prompt', { title, prompt, mode }),
  openAntigravity: (promptId) => ipcRenderer.invoke('magi:open-antigravity', promptId),
  toggleMcpHub: () => ipcRenderer.invoke('magi:toggle-mcp-hub'),
  getTaskContextSlice: (taskId) => ipcRenderer.invoke('magi:get-context-slice', taskId),
  verifySystem: () => ipcRenderer.invoke('magi:verify-system'),
  onSnapshotUpdate: (cb) => {
    const handler = (_evt: unknown, snap: MagiSnapshot) => cb(snap);
    ipcRenderer.on('magi:snapshot-updated', handler);
    return () => ipcRenderer.removeListener('magi:snapshot-updated', handler);
  },
  openPath: (targetPath) => ipcRenderer.invoke('magi:open-path', targetPath),
  emergencyStopAll: () => ipcRenderer.invoke('magi:stop-all')
};

contextBridge.exposeInMainWorld('magiApi', api);
