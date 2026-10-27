// Integration test of our Electron browser IPC with an isolated test window.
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
const {runPaneBrowser}=require("../dist/electron/server/services/paneBrowser.js");
const { registerBrowserViewIpc, destroyBrowserView } = require('../dist/electron/electron/browserView.js');
let server, window;
async function run() {
  await app.whenReady();
  let releaseSlow, slowRequests = 0;
  server = createServer((request, response) => {
    if (request.url === '/slow') {
      slowRequests++;
      releaseSlow = () => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Slow page</title><p>Ready</p>'); };
      return;
    }
    if (request.url === '/redirect') { response.writeHead(302, { Location: '/second' }); response.end(); return; }
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end(`<title>${request.url}</title><p>Browser test</p><input aria-label="Test field"><button onclick="this.textContent='Clicked successfully'">Test button</button>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  window = new BrowserWindow({ show: true, width: 900, height: 600 });
  const states = [];
  window.webContents.send = (channel, state) => { if (channel === 'browser:state') states.push(state); if(channel==='browser:agent-open') void handlers.get('browser:open')({},state); };
  registerBrowserViewIpc(window);
  const call = (name, ...args) => handlers.get(`browser:${name}`)({ sender: window.webContents }, ...args);
  await call('setBounds', { x: 100, y: 50, width: 500, height: 400 });
  const slowOpen = call('open', `${base}/slow`);
  await until(() => releaseSlow);
  const loadingView = window.contentView.children.find(child => child.webContents);
  assert.equal(loadingView.getVisible(), false, 'blank page must stay behind the loading panel');
  await call('hide');
  releaseSlow();
  await slowOpen;
  assert.equal(loadingView.getVisible(), false, 'a late load must not reopen a closed panel');
  await call('open', `${base}/slow`);
  assert.equal(loadingView.getVisible(), true);
  assert.equal(slowRequests, 1, 'reopening a ready page must not reload it');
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
  await runPaneBrowser({action:'open',url:base+'/controls',label:'Test agent',sessionId:'test'});
  await until(()=>!states.at(-1).loading);
  let page=await runPaneBrowser({action:'read',label:'Test agent',sessionId:'test'});
  if(!page.locked) {
  const button=page.page.elements.find(e=>e.label==='Test button');assert.ok(button);console.log('Browser fixture viewport:',JSON.stringify({viewport:page.viewport,button}));
  await runPaneBrowser({action:'click',x:button.x,y:button.y,sessionId:'test'});
  await new Promise(resolve=>setTimeout(resolve,100));
  page=await runPaneBrowser({action:'read',sessionId:'test'});assert.match(page.page.text,/Clicked successfully/);
  const field=page.page.elements.find(e=>e.label==='Test field');
  await runPaneBrowser({action:'click',x:field.x,y:field.y,sessionId:'test'});
  await runPaneBrowser({action:'type',text:'Pane test',sessionId:'test'});
  const native=window.contentView.children.find(child=>child.webContents);
  assert.equal(await native.webContents.executeJavaScript('document.querySelector("input").value'),'Pane test');
  console.log('Browser agent input passed: read, click, and type.');
  const shot=await runPaneBrowser({action:'screenshot',sessionId:'test'});assert.ok(shot.png.length>100);
  await assert.rejects(runPaneBrowser({action:'click',x:2,y:2,sessionId:'other'}),/Another agent/);
  await call('hide');await assert.rejects(runPaneBrowser({action:'read',sessionId:'test'}),/closed or covered/);
  } else console.log('SKIP browser input and screenshots: computer is locked. Open/read still verified.');
  const offline = createServer();
  await new Promise(resolve => offline.listen(0, '127.0.0.1', resolve));
  const offlinePort = offline.address().port;
  await new Promise(resolve => offline.close(resolve));
  const failed = await call('open', `http://127.0.0.1:${offlinePort}/`);
  assert.equal(failed.ok, false);
  assert.ok(states.at(-1).error);
  assert.equal(loadingView.getVisible(), false, 'failed pages must stay hidden');
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(loadingView.getVisible(), false, 'failed pages must not flash back into view');
  await call('open', `${base}/recovered`);
  assert.equal(states.at(-1).error, '');
  assert.equal(states.at(-1).title, '/recovered');
  const recoveredView = window.contentView.children.find(child => child.webContents);
  recoveredView.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', `http://127.0.0.1:${offlinePort}/`, true);
  assert.equal(recoveredView.getVisible(), true);
  assert.equal((await runPaneBrowser({action:'status'})).url, `${base}/recovered`);
  assert.equal((await runPaneBrowser({action:'status'})).error, '');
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
