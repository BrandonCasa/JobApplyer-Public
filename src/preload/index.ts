import { contextBridge, ipcRenderer } from 'electron';
import type { Api, Command, SessionName, Snapshot } from '../shared/contracts';

const api: Api = {
  snapshot: () => ipcRenderer.invoke('snapshot') as Promise<Snapshot>,
  command: (command: Command) => ipcRenderer.invoke('command', command) as Promise<Snapshot>,
  preview: (session: SessionName) =>
    ipcRenderer.invoke('preview', session) as Promise<string | null>,
  subscribe: (callback: (snapshot: Snapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: Snapshot) => callback(snapshot);
    ipcRenderer.on('state', listener);
    return () => ipcRenderer.removeListener('state', listener);
  },
};
contextBridge.exposeInMainWorld('jobapplyer', api);
