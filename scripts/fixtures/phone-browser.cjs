// An unprivileged browser window: no OpenUI preload, local files, or IPC bridge.
const { app, BrowserWindow } = require('electron');
const { readFileSync } = require('node:fs');
const config = JSON.parse(readFileSync(process.env.OPENUI_TEST_PHONE_CONFIG, 'utf8'));
app.setPath('userData', config.profile);
app.whenReady().then(() => {
  const window = new BrowserWindow({ width: 390, height: 844, useContentSize: true, autoHideMenuBar: true, backgroundColor: '#ffffff', webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } });
  window.webContents.setUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1');
  window.loadURL(config.url);
});
app.on('window-all-closed', () => app.quit());
