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
  let releaseSlow, slowRequests = 0, deadUrl = '';
  server = createServer((request, response) => {
    if (request.url === '/slow') {
      slowRequests++;
      releaseSlow = () => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Slow page</title><p>Ready</p>'); };
      return;
    }
    if (request.url === '/redirect') { response.writeHead(302, { Location: '/second' }); response.end(); return; }
    if (request.url === '/redirect-dead') { response.writeHead(302, { Location: deadUrl }); response.end(); return; }
    if (request.url === '/nocontent') { response.writeHead(204); response.end(); return; }
    if (request.url === '/missing.png') { response.writeHead(404); response.end(); return; }
    if (request.url === '/broken') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Broken page</title><p>Broken</p><script>console.log("hello from page");console.warn("careful now");console.error("boom happened");</script><script>undefinedFunction()</script><img src="/missing.png">'); return; }
    if (request.url === '/never') return; // An asset that never answers.
    if (request.url === '/hang-assets') { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end('<title>Slow assets</title><p>Readable now</p><img src="/never">'); return; }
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
  // PANE_TEST_SKIP_INPUT=1 skips clicks and typing, which macOS drops behind a
  // lock screen that the idle-state check does not always report.
  if(!page.locked && !process.env.PANE_TEST_SKIP_INPUT) {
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
  // Screen sizes: the page becomes phone-sized, clicks follow that size, and "fit" gives the panel back.
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const inner=()=>native.webContents.executeJavaScript('innerWidth');
  const panelWidth=await inner();
  const phone=await runPaneBrowser({action:'resize',preset:'phone',sessionId:'test'});
  assert.deepEqual(phone.viewport,{width:390,height:844});assert.equal(phone.screenSize,'phone');
  await pause(200);assert.equal(await inner(),390);
  await runPaneBrowser({action:'open',url:base+'/phone',sessionId:'test'});await until(()=>states.at(-1).url===`${base}/phone`&&!states.at(-1).loading);
  assert.equal(await inner(),390,'the chosen size stays when the page changes');
  page=await runPaneBrowser({action:'read',sessionId:'test'});
  const phoneButton=page.page.elements.find(e=>e.label==='Test button');assert.ok(phoneButton.x<390);
  await runPaneBrowser({action:'click',x:phoneButton.x,y:phoneButton.y,sessionId:'test'});await pause(100);
  page=await runPaneBrowser({action:'read',sessionId:'test'});assert.match(page.page.text,/Clicked successfully/,'a click lands at the chosen size');
  await assert.rejects(runPaneBrowser({action:'click',x:500,y:10,sessionId:'test'}),/outside the visible page/);
  const custom=await runPaneBrowser({action:'resize',width:800,height:500,sessionId:'test'});
  assert.equal(custom.screenSize,'custom');await pause(200);assert.equal(await inner(),800);
  await assert.rejects(runPaneBrowser({action:'resize',width:10,height:10,sessionId:'test'}),/Choose phone, tablet, desktop or fit/);
  await assert.rejects(runPaneBrowser({action:'resize',preset:'watch',sessionId:'test'}),/Choose phone/);
  assert.equal((await handlers.get('browser:setScreenSize')({},'tablet')).ok,true);await pause(200);assert.equal(await inner(),820);
  assert.equal((await handlers.get('browser:setScreenSize')({},'huge')).ok,false);
  const fit=await runPaneBrowser({action:'resize',preset:'fit',sessionId:'test'});
  assert.equal(fit.screenSize,'fit');await pause(200);assert.equal(await inner(),panelWidth);
  console.log('Browser screen sizes passed: phone, custom, tablet, fit, and clicks at the chosen size.');
  // The console: what a broken page logged, and nothing left over on the next page.
  await runPaneBrowser({action:'open',url:base+'/broken',sessionId:'test'});await until(()=>states.at(-1).url===`${base}/broken`&&!states.at(-1).loading);await pause(300);
  const logged=await runPaneBrowser({action:'console',sessionId:'test'});
  const has=(level,pattern)=>logged.console.some(entry=>entry.level===level&&pattern.test(entry.text));
  assert.ok(has('error',/boom happened/),JSON.stringify(logged.console));
  assert.ok(has('warning',/careful now/));
  assert.ok(logged.console.some(entry=>/hello from page/.test(entry.text)));
  assert.ok(has('error',/undefinedFunction/),'an uncaught error is in the console');
  assert.ok(has('error',/404|missing\.png/),'a file that failed to load is in the console');
  assert.ok(logged.consoleErrors>=3);assert.equal((await runPaneBrowser({action:'status'})).consoleErrors,logged.consoleErrors);
  await assert.rejects(runPaneBrowser({action:'console',sessionId:'other'}),/Another agent/);
  await runPaneBrowser({action:'open',url:base+'/clean',sessionId:'test'});await until(()=>states.at(-1).url===`${base}/clean`&&!states.at(-1).loading);
  assert.deepEqual((await runPaneBrowser({action:'console',sessionId:'test'})).console.filter(entry=>entry.level==='error'),[]);
  console.log('Browser console passed: logs, warnings, errors, uncaught errors, failed files, and a clean start on the next page.');
  await assert.rejects(runPaneBrowser({action:'click',x:2,y:2,sessionId:'other'}),/Another agent/);
  await call('hide');await assert.rejects(runPaneBrowser({action:'read',sessionId:'test'}),/closed or covered/);
  } else console.log('SKIP browser input and screenshots: computer is locked. Open/read still verified.');
  const offline = createServer();
  await new Promise(resolve => offline.listen(0, '127.0.0.1', resolve));
  const offlinePort = offline.address().port;
  await new Promise(resolve => offline.close(resolve));
  deadUrl = `http://127.0.0.1:${offlinePort}/`;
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
  // A link that starts loading but never becomes a page (a download, a mail
  // link, an empty answer) must not leave the panel blank.
  await until(() => recoveredView.getVisible() && !states.at(-1).loading);
  await recoveredView.webContents.executeJavaScript('location.href = "/nocontent"; 0');
  await new Promise(resolve => setTimeout(resolve, 400));
  await until(() => recoveredView.getVisible() && !states.at(-1).loading);
  assert.equal(states.at(-1).url, `${base}/recovered`, 'the page that was showing stays');
  assert.equal(states.at(-1).error, '');
  // A redirect that lands on a dead address reports the failure.
  const redirectedDead = await call('open', `${base}/redirect-dead`);
  assert.equal(redirectedDead.ok, false, 'a failed redirect target must report an error');
  assert.ok(states.at(-1).error);
  assert.equal(recoveredView.getVisible(), false);
  // The size sent with a request applies before the page shows, and a closed
  // dock is silent.
  await call('hide');
  assert.equal(recoveredView.webContents.isAudioMuted(), true, 'a closed dock must not play sound');
  assert.equal((await call('open', `${base}/recovered`, { x: 40, y: 30, width: 320, height: 240 })).ok, true);
  assert.deepEqual(recoveredView.getBounds(), { x: 40, y: 30, width: 320, height: 240 });
  assert.equal(recoveredView.webContents.isAudioMuted(), false);
  // A page whose images never arrive is shown once it can be read, and
  // Stop ends the wait without hiding it.
  const hanging = call('open', `${base}/hang-assets`);
  assert.equal(recoveredView.getVisible(), false);
  await until(() => recoveredView.getVisible());
  assert.equal(states.at(-1).loading, true);
  await call('stop');
  await hanging;
  await until(() => !states.at(-1).loading);
  assert.equal(recoveredView.getVisible(), true);
  assert.equal(states.at(-1).error, '');
  // Closing the browser ends an agent's claim on it.
  destroyBrowserView();
  assert.equal((await runPaneBrowser({action:'status'})).owner, '');
  console.log('Browser integration passed: open, redirects, back, forward, failure, recovery, reload, reopen, invalid bounds, aborted links, failed redirects, sized reopen, slow assets and stop.');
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
setTimeout(() => { console.error('Browser test timed out'); finish(1); }, 40000).unref();
