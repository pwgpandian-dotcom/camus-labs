// Desktop wrapper: first run asks for your server URL, then opens it in an app window.
// Change the URL later from the app menu: File > Change server.
const { app, BrowserWindow, Menu, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const cfgFile = () => path.join(app.getPath('userData'), 'config.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch { return {}; } };
let win;

function open() {
  const { serverUrl } = readCfg();
  if (serverUrl) win.loadURL(serverUrl);
  else win.loadFile(path.join(__dirname, 'setup.html'));
}

app.whenReady().then(() => {
  win = new BrowserWindow({
    width: 1366, height: 860, title: 'POS Admin',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  // links to other sites open in the normal browser, not inside the app
  win.webContents.setWindowOpenHandler(({ url }) => {
    const { serverUrl } = readCfg();
    if (serverUrl && url.startsWith(serverUrl)) return { action: 'allow' };
    if (url === 'about:blank') return { action: 'allow' }; // receipt print window
    shell.openExternal(url); return { action: 'deny' };
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'File', submenu: [
      { label: 'Change server…', click: () => { fs.rmSync(cfgFile(), { force: true }); open(); } },
      { role: 'reload' }, { type: 'separator' }, { role: 'quit' } ] },
    { label: 'View', submenu: [{ role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] },
  ]));
  ipcMain.handle('save-server', (_e, url) => {
    const clean = String(url).trim().replace(/\/+$/, '');
    if (!/^https?:\/\//.test(clean)) throw new Error('URL must start with http:// or https://');
    fs.mkdirSync(path.dirname(cfgFile()), { recursive: true });
    fs.writeFileSync(cfgFile(), JSON.stringify({ serverUrl: clean }));
    open();
  });
  open();
});
app.on('window-all-closed', () => app.quit());
