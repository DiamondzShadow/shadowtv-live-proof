// ShadowTV Screening Room, main process.
// Owns the SmartSpectra session (bindSmartSpectraIpc) and opens one sandboxed window. The window may use the camera
// and reach only the Screening Room server named in the join link; nothing else.

const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const { homedir } = require('node:os');
const { join } = require('node:path');

// Packaged app: the SmartSpectra native runtime ships as an extra resource at resources/smartspectra/ (a .dylib/.dll
// can't be loaded from inside app.asar). Point the SDK at it BEFORE requiring the SDK (the require loads it). Set
// unconditionally, so an environment variable can't redirect a shipped app to another library.
if (app.isPackaged) {
  const LIB = { darwin: 'libsmartspectra_capi.dylib', win32: 'smartspectra_capi.dll', linux: 'libsmartspectra_capi.so' }[process.platform];
  if (LIB) process.env.SMARTSPECTRA_CAPI_PATH = join(process.resourcesPath, 'smartspectra', LIB);
  // Windows: load it the way the SDK's own resolver does, so its dependent DLLs are found next to it (and in system
  // folders) rather than in the working directory or PATH. The SDK's later load then binds to this module.
  if (process.platform === 'win32' && LIB) {
    const k32 = require('koffi').load('kernel32.dll');
    const LoadLibraryExW = k32.func('__stdcall', 'LoadLibraryExW', 'void *', ['str16', 'void *', 'uint32_t']);
    const LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR = 0x100;
    const LOAD_LIBRARY_SEARCH_DEFAULT_DIRS = 0x1000;
    if (!LoadLibraryExW(process.env.SMARTSPECTRA_CAPI_PATH, null, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS)) {
      throw new Error('The SmartSpectra runtime could not be loaded');
    }
  }
}
const { bindSmartSpectraIpc } = require('@smartspectra/node-sdk/main');

// Build check (CI): launch the packaged app with SCREENING_ROOM_SELFTEST=1 to prove the native runtime loads, then exit.
if (process.env.SCREENING_ROOM_SELFTEST === '1') {
  try {
    const { SmartSpectraSDK } = require('@smartspectra/node-sdk');
    SmartSpectraSDK.availableCameras(); // needs the native library; no camera or key required
    const msg = `SELFTEST OK: SmartSpectra runtime loaded from ${process.env.SMARTSPECTRA_CAPI_PATH || '(package)'}`;
    if (process.env.SCREENING_ROOM_SELFTEST_OUT) writeFileSync(process.env.SCREENING_ROOM_SELFTEST_OUT, msg + '\n');
    console.log(msg);
    app.exit(0);
  } catch (e) {
    const msg = `SELFTEST FAILED: ${e && e.message}`;
    if (process.env.SCREENING_ROOM_SELFTEST_OUT) writeFileSync(process.env.SCREENING_ROOM_SELFTEST_OUT, msg + '\n');
    console.error(msg);
    app.exit(1);
  }
}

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
    title: 'Screening Room · ShadowTV',
    webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);
  // Links open in the browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  bindSmartSpectraIpc(win);
  // Watch / heart strap: Web Bluetooth asks us to pick a device. The window shows the list (heart-rate devices only,
  // as the page's request filters them) and sends back the one the viewer chose; nothing is picked automatically.
  let pickWatch = null;
  let listed = new Set();
  win.webContents.on('select-bluetooth-device', (event, devices, callback) => {
    event.preventDefault();
    pickWatch = callback;
    listed = new Set(devices.map((d) => d.deviceId));
    win.webContents.send('watch:list', devices.map((d) => ({ id: d.deviceId, name: d.deviceName })));
  });
  ipcMain.removeAllListeners('watch:pick');
  ipcMain.on('watch:pick', (e, id) => {
    if (e.sender !== win.webContents || e.senderFrame !== win.webContents.mainFrame || !pickWatch) return;
    const cb = pickWatch;
    pickWatch = null;
    // only a device from the list just shown; anything else cancels
    cb(typeof id === 'string' && listed.has(id) ? id : '');
  });
  win.on('close', () => { if (pickWatch) { const cb = pickWatch; pickWatch = null; try { cb(''); } catch {} } });
  win.loadFile(join(__dirname, 'index.html'));
}

if (process.env.SCREENING_ROOM_SELFTEST !== '1') app.whenReady().then(() => {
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
