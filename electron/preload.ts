import { contextBridge, ipcRenderer } from 'electron';
import type { Api } from '../shared/api';

const api: Api = {
  info: () => ipcRenderer.invoke('app:info'),
};

contextBridge.exposeInMainWorld('api', api);
