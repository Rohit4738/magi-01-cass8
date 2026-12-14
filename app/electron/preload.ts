import { contextBridge, ipcRenderer } from 'electron';
import type { MagiSnapshot } from './types';

export interface MagiApi {
  getSnapshot: () => Promise<MagiSnapshot>;
  refresh: () => Promise<MagiSnapshot>;
  createProject: (name: string, rootPath: string) => Promise<MagiSnapshot>;
  selectProject: (projectId: string) => Promise<MagiSnapshot>;
  submitPrompt: (originalPrompt: string) => Promise<MagiSnapshot>;
  openPath: (targetPath: string) => Promise<void>;
  emergencyStopAll: () => Promise<{ stopped: number; note: string }>;
}

const api: MagiApi = {
  getSnapshot: () => ipcRenderer.invoke('magi:get-snapshot'),
  refresh: () => ipcRenderer.invoke('magi:refresh'),
  createProject: (name, rootPath) => ipcRenderer.invoke('magi:create-project', { name, rootPath }),
  selectProject: (projectId) => ipcRenderer.invoke('magi:select-project', projectId),
  submitPrompt: (originalPrompt) => ipcRenderer.invoke('magi:submit-prompt', originalPrompt),
  openPath: (targetPath) => ipcRenderer.invoke('magi:open-path', targetPath),
  emergencyStopAll: () => ipcRenderer.invoke('magi:stop-all')
};

contextBridge.exposeInMainWorld('magiApi', api);
