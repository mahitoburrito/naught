// Integration test of our Electron browser IPC with an isolated, hidden window.
// It never loads the user's app state or starts an agent session.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const temporary = mkdtempSync(join(tmpdir(), 'openui-browser-check-'));
app.setPath('userData', temporary);
app.setName('OpenUI browser check');
const handlers = new Map();
const originalHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (name, handler) => { handlers.set(name, handler); originalHandle(name, handler); };
const { registerBrowserViewIpc, destroyBrowserView } = require('../dist/electron/electron/browserView.js');
let server, window;
async function run() {
  await app.whenReady();
  server = createServer((request, response) => {
    if (request.url === '/redirect') { response.writeHead(302, { Location: '/second' }); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<title>${request.url}</title><p>Browser test</p>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  window = new BrowserWindow({ show: false, width: 900, height: 600 });
  const states = [];
  window.webContents.send = (channel, state) => { if (channel === 'browser:state') states.push(state); };
  registerBrowserViewIpc(window);
  const call = (name, ...args) => handlers.get(`browser:${name}`)({ sender: window.webContents }, ...args);
  await call('setBounds', { x: 100, y: 50, width: 500, height: 400 });
  assert.equal((await call('open', `${base}/first`)).ok, true);
  assert.equal(states.at(-1).title, '/first');
  assert.equal((await call('open', 'javascript:alert(1)')).ok, false);
  await call('navigate', `${base}/redirect`);
  assert.equal(states.at(-1).url, `${base}/second`);
  assert.equal(states.at(-1).canGoBack, true);
  await call('back');
  await until(() => states.at(-1).url === `${base}/first` && !states.at(-1).loading);
  await call('forward');
  await until(() => states.at(-1).url === `${base}/second` && !states.at(-1).loading);
  const offline = createServer();
  await new Promise(resolve => offline.listen(0, '127.0.0.1', resolve));
  const offlinePort = offline.address().port;
  await new Promise(resolve => offline.close(resolve));
  const failed = await call('open', `http://127.0.0.1:${offlinePort}/`);
  assert.equal(failed.ok, false);
  assert.ok(states.at(-1).error);
  await call('open', `${base}/recovered`);
  assert.equal(states.at(-1).error, '');
  assert.equal(states.at(-1).title, '/recovered');
  await call('reload');
  await until(() => states.at(-1).title === '/recovered' && !states.at(-1).loading);
  assert.equal((await call('setBounds', { x: NaN, y: 0, width: 0, height: 0 })).ok, false);
  await call('hide');
  assert.equal((await call('open', `${base}/recovered`)).ok, true);
  console.log('Browser integration passed: open, redirects, back, forward, failure, recovery, reload, reopen, and invalid bounds.');
}
async function until(predicate) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error('Browser state timed out'); await new Promise(resolve => setTimeout(resolve, 20)); }
}
run().then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) {
  destroyBrowserView();
  window?.destroy();
  server?.close();
  app.exit(code);
}
process.on('exit', () => { try { rmSync(temporary, { recursive: true, force: true }); } catch {} });
setTimeout(() => { console.error('Browser test timed out'); finish(1); }, 25000).unref();
