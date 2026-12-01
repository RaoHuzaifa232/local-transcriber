import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { Api, JobEvent } from '../shared/api';

const api: Api = {
  info: () => ipcRenderer.invoke('app:info'),
  pathForFile: (file) => webUtils.getPathForFile(file),
  chooseFile: () => ipcRenderer.invoke('file:choose'),
  transcribe: (file, model) => ipcRenderer.invoke('job:start', file, model),
  cancel: () => ipcRenderer.invoke('job:cancel'),
  onJobEvent: (listener) => {
    const handler = (_event: IpcRendererEvent, jobEvent: JobEvent) => listener(jobEvent);
    ipcRenderer.on('job:event', handler);
    return () => ipcRenderer.off('job:event', handler);
  },
  openProject: (id) => ipcRenderer.invoke('project:open', id),
  lastProject: () => ipcRenderer.invoke('project:last'),
  saveEdits: (id, edits) => ipcRenderer.invoke('project:save', id, edits),
  exportProject: (id, format) => ipcRenderer.invoke('project:export', id, format),
};

contextBridge.exposeInMainWorld('api', api);
