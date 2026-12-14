// ShadowTV Screening Room, main process.
// Owns the SmartSpectra session (bindSmartSpectraIpc) and opens one sandboxed window. The window may use the camera
// and reach only the Screening Room server named in the join link; nothing else.

const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const { readFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');
const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

/** The SmartSpectra key: SMARTSPECTRA_API_KEY, or the line in ~/.smartspectra.env. */
function apiKey() {
  if (process.env.SMARTSPECTRA_API_KEY) return process.env.SMARTSPECTRA_API_KEY;
  try {
    const m = readFileSync(join(homedir(), '.smartspectra.env'), 'utf8').match(/^SMARTSPECTRA_API_KEY=(.+)$/m);
    return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
  } catch {
    return '';
  }
}

/** A join link passed on the command line: `npm start -- https://…/screening/<id>#<code>`. */
const startLink = process.argv.find((a) => /^https:\/\/.+\/screening\/[a-f0-9]{16}#/.test(a)) ?? '';

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0c0b0a',
    title: 'Screening Room · Shadow Live',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);
  // Links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  bindSmartSpectraIpc(win);
  win.loadFile(join(__dirname, 'index.html'));
}

app.whenReady().then(() => {
  // Camera only, and only for our own page.
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb, details) => {
    const url = (details && details.requestingUrl) || (wc && wc.getURL()) || '';
    const types = (details && details.mediaTypes) || [];
    cb(permission === 'media' && types.length === 1 && types[0] === 'video' && url.startsWith('file://'));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');

  ipcMain.handle('screening:config', () => ({ apiKey: apiKey(), startLink }));
  createWindow();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (app.isReady() && BrowserWindow.getAllWindows().length === 0) createWindow(); });
