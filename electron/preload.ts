import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { Api } from '../shared/api';

/** Subscribes to a main-process channel; the returned function unsubscribes. */
function listen<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: IpcRendererEvent, payload: T) => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const api: Api = {
  info: () => ipcRenderer.invoke('app:info'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  chooseFiles: () => ipcRenderer.invoke('files:choose'),
  chooseFolder: () => ipcRenderer.invoke('folder:choose'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (settings) => ipcRenderer.invoke('settings:save', settings),
  countPromptTokens: (vocabulary) => ipcRenderer.invoke('settings:count', vocabulary),
  addToQueue: (files) => ipcRenderer.invoke('queue:add', files),
  cancelItem: (id) => ipcRenderer.invoke('queue:cancel', id),
  retryItem: (id) => ipcRenderer.invoke('queue:retry', id),
  removeItem: (id) => ipcRenderer.invoke('queue:remove', id),
  resumeQueue: () => ipcRenderer.invoke('queue:resume'),
  getQueue: () => ipcRenderer.invoke('queue:get'),
  onQueue: (listener) => listen('queue:changed', listener),
  onJobEvent: (listener) => listen('job:event', listener),
  openProject: (id) => ipcRenderer.invoke('project:open', id),
  lastProject: () => ipcRenderer.invoke('project:last'),
  saveEdits: (id, edits) => ipcRenderer.invoke('project:save', id, edits),
  exportProject: (id, format) => ipcRenderer.invoke('project:export', id, format),
  copyText: (text) => ipcRenderer.invoke('clipboard:copy', text),
  history: () => ipcRenderer.invoke('history:list'),
  removeProject: (id) => ipcRenderer.invoke('history:remove', id),
};

contextBridge.exposeInMainWorld('api', api);
