// Sandboxed preload, bundled by build.mjs: the SmartSpectra bridge plus one small bridge of our own.
import '@smartspectra/node-sdk/preload';
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('screeningRoom', {
  config: (): Promise<{ apiKey: string; startLink: string }> => ipcRenderer.invoke('screening:config'),
});
