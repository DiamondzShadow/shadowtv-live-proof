// Sandboxed preload, bundled by build.mjs: the SmartSpectra bridge plus one small bridge of our own.
import '@smartspectra/node-sdk/preload';
import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('screeningRoom', {
  config: (): Promise<{ apiKey: string; startLink: string }> => ipcRenderer.invoke('screening:config'),
  // Bluetooth watch chooser: the main process lists heart-rate devices; the viewer picks one (or none).
  onWatchList: (cb: (devices: { id: string; name: string }[]) => void) => {
    ipcRenderer.removeAllListeners('watch:list');
    ipcRenderer.on('watch:list', (_e, devices: { id: string; name: string }[]) => cb(devices));
  },
  pickWatch: (id: string) => ipcRenderer.send('watch:pick', typeof id === 'string' ? id : ''),
});
