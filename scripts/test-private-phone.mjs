// Real HTTPS -> phone-sized unprivileged browser -> account-bound source socket
// -> actual local Codex PTY. Model replies alone are scripted and loopback-only.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { localProcessInspector } from '../dist/electron/server/services/localCodexIdentity.js';
const repo = resolve(import.meta.dirname, '..'), root = await mkdtemp(join(tmpdir(), 'openui-private-phone-'));
const artifacts = resolve(process.env.OPENUI_TEST_ARTIFACTS || join(root, 'evidence')); await mkdir(artifacts, { recursive: true });
const localId = `local-${randomUUID()}`, nodeId = 'original-node', password = randomBytes(32).toString('base64url');
const originalProject = join(root, 'Original private project'), directory = join(root, 'ash'); await mkdir(originalProject); await mkdir(directory);
await writeFile(join(originalProject, 'private.txt'), 'Only the owner can ask this local chat about this file.');
const children = [], sockets = [];
const runtime = await startMultiplayer({ port: 0, directory: join(root, 'gateway'), clientDist: join(repo, 'client/dist'), sandbox: { close() {}, health: async () => ({ ready: true }) } });
const origin = `http://localhost:${runtime.port}`;
const ash = await runtime.store.register({ token: await readFile(runtime.store.setupFile, 'utf8'), username: 'ash-phone-test', name: 'Ash', password }, true);
const mahit = await runtime.store.register({ token: runtime.store.invite('Mahit').token, username: 'mahit-phone-test', name: 'Mahit', password: randomBytes(32).toString('base64url') }, false);
async function until(label, fn, timeout = 45000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 100)); } throw Error(label); }
async function freePort() { const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const port = s.address().port; await new Promise(r => s.close(r)); return port; }
function launch(role, fixture, env, debugPort) {
  const child = spawn(join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [join(repo, 'scripts/fixtures', fixture), `--remote-debugging-port=${debugPort}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { role, child, logs: '' }; children.push(state);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => state.logs += chunk);
  return state;
}
async function browser(state, debugPort, match) {
  let page;
  await until(state.role + ' browser did not open', async () => { if (state.child.exitCode !== null) throw Error(state.logs); try { page = (await fetch(`http://localhost:${debugPort}/json/list`).then(r => r.json())).find(p => p.type === 'page' && match(p.url)); return !!page; } catch { return false; } });
  const ws = new WebSocket(page.webSocketDebuggerUrl); sockets.push(ws); await new Promise(r => ws.once('open', r)); let next = 0; const pending = new Map();
  ws.on('message', raw => { const m = JSON.parse(raw), p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(m.error) : p.resolve(m.result); } });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++next, timer = setTimeout(() => { pending.delete(id); reject(Error(method + ' timed out')); }, 15000); pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw Error(JSON.stringify(r.exceptionDetails)); return r.result.value; };
  const snap = async name => writeFile(join(artifacts, name + '.png'), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
  return Object.assign(state, { cdp, evaluate, snap });
}
try {
  const port = await freePort(), debugPort = await freePort(), localGateway = await freePort(), desktopOrigin = `http://localhost:${port}`;
  const config = join(root, 'desktop.json');
  await writeFile(config, JSON.stringify({ repo, root, role: 'ash', localId, nodeId, originalProject, selectedProject: originalProject, codex: process.env.OPENUI_TEST_CODEX_BINARY || 'codex' }), { mode: 0o600 });
  const env = { ...process.env, OPENUI_TEST_DESKTOP_CONFIG: config, PORT: String(port), VITE_PORT: String(port), OPENUI_MULTIPLAYER_PORT: String(localGateway), OPENUI_DATA_DIR: join(directory, 'data'), OPENUI_CONTROL_DIR: join(directory, 'control'), OPENUI_MULTIPLAYER_DIR: join(directory, 'gateway'), OPENUI_NATIVE_SYNC_DIR: join(directory, 'sync'), OPENUI_CONNECTIONS_DIR: join(directory, 'connections'), OPENUI_RUNNERS_DIR: join(directory, 'runners'), LAUNCH_CWD: directory, OPENUI_DISABLE_AUTO_UPDATE: 'true', OPENUI_LINK_SCHEME: 'openui-private-phone-test', PRBE_API_KEY: '' }; delete env.ELECTRON_RUN_AS_NODE;
  const desktop = await browser(launch('desktop', 'local-share-desktop.cjs', env, debugPort), debugPort, url => url.startsWith(desktopOrigin));
  const localApi = async (path, method = 'GET', body) => {
    const r = await fetch(desktopOrigin + path, { method, headers: { Origin: desktopOrigin, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, data: await r.json() };
  };
  assert.equal((await localApi('/api/desktop-connections/open', 'POST', { origin })).status, 200);
  assert.equal((await localApi('/api/multiplayer/login', 'POST', { username: ash.user.username, password })).status, 200);
  await until('desktop canvas missing', () => desktop.evaluate(`document.readyState==='complete'&&!!document.querySelector('[data-id="${nodeId}"]')`));
  await desktop.evaluate(`document.querySelector('[data-id="${nodeId}"] > .relative').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}))`);
  await until('original desktop chat missing', async () => { try { return await desktop.evaluate(`document.body.innerText.includes('Our original local answer.')`); } catch { return false; } });
  let mirrored;
  await until('private source did not register automatically', () => { mirrored = Object.entries(runtime.store.state.grants).find(([, grant]) => grant.sourceSessionId === localId); return !!mirrored; });
  const [id, grant] = mirrored;
  assert.equal(grant.localMirror, true); assert.equal(grant.localSessionId, localId); assert.deepEqual(grant.sharedWith, {}); assert.equal(grant.pendingShares, undefined);
  assert.equal(runtime.store.canAccess(mahit.user, id), false); assert.deepEqual(runtime.store.notifications(mahit.user), []);
  assert.equal(await desktop.evaluate(`document.querySelectorAll('textarea[aria-label="Message Codex"]').length`), 1);
  await desktop.snap('original-desktop-unchanged');
  const phoneLink = await localApi('/api/multiplayer/phone-link', 'POST', { sessionId: id }); assert.equal(phoneLink.status, 200, JSON.stringify(phoneLink.data));
  const url = phoneLink.data.url, publicOrigin = new URL(url).origin;
  assert.match(publicOrigin, /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/); assert.equal(phoneLink.data.temporary, true);
  await writeFile(join(artifacts, 'phone-link-qr.png'), Buffer.from(phoneLink.data.qr.split(',')[1], 'base64'));
  await until('HTTPS gateway did not become reachable', async () => { try { return (await fetch(publicOrigin + '/api/multiplayer/status', { signal: AbortSignal.timeout(3000) })).ok; } catch { return false; } });
  assert.equal((await fetch(publicOrigin + '/api/multiplayer/sessions')).status, 401);
  const phonePort = await freePort(), phoneConfig = join(root, 'phone.json'); await writeFile(phoneConfig, JSON.stringify({ url, profile: join(root, 'phone-profile') }));
  const phoneEnv = { ...process.env, OPENUI_TEST_PHONE_CONFIG: phoneConfig }; delete phoneEnv.ELECTRON_RUN_AS_NODE;
  const phone = await browser(launch('phone', 'phone-browser.cjs', phoneEnv, phonePort), phonePort, value => value.startsWith(publicOrigin));
  await phone.cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await until('phone sign-in form missing', () => phone.evaluate(`!!document.querySelector('input[name="password"]')`));
  assert.equal(await phone.evaluate(`typeof window.electronAPI`), 'undefined');
  for (const [name, value] of [['username', ash.user.username], ['password', password]]) {
    await phone.evaluate(`document.querySelector('input[name="${name}"]').focus()`); await phone.cdp('Input.insertText', { text: value });
  }
  await phone.evaluate(`document.querySelector('form button').click()`);
  await until('phone did not open the same private chat', () => phone.evaluate(`document.body.innerText.includes('Our original local answer.')&&!!document.querySelector('textarea[aria-label="Message Codex"]')`));
  await phone.snap('private-chat-on-phone');
  const bounds = await phone.evaluate(`(()=>{const r=document.querySelector('.mp-session-pane').getBoundingClientRect();return {width:innerWidth,height:innerHeight,left:r.left,right:r.right,top:r.top,bottom:r.bottom}})()`);
  assert.equal(bounds.width, 390); assert.ok(bounds.left >= 0 && bounds.right <= 390 && bounds.top >= 0 && bounds.bottom <= bounds.height + 1, JSON.stringify(bounds));
  await phone.evaluate(`document.querySelector('textarea[aria-label="Message Codex"]').focus()`); await phone.cdp('Input.insertText', { text: 'AFTER_CANCEL This is my private phone reply.' });
  await until('phone composer did not enable', () => phone.evaluate(`!document.querySelector('button[aria-label="Send message"]').disabled`)); await phone.evaluate(`document.querySelector('button[aria-label="Send message"]').click()`);
  await until('phone reply did not reach the actual local Codex', async () => await phone.evaluate(`document.body.innerText.includes('The original chat still works after cancelling.')`) && await desktop.evaluate(`document.body.innerText.includes('This is my private phone reply.')`));
  await phone.snap('phone-and-native-agent-live');
  await phone.evaluate('location.reload()');
  await until('phone reload lost its own login or chat', async () => { try { return await phone.evaluate(`document.body.innerText.includes('This is my private phone reply.')&&!!document.querySelector('textarea[aria-label="Message Codex"]')`); } catch { return false; } });
  const forbidden = await phone.evaluate(`fetch('/api/files/read?path=/etc/passwd').then(r=>r.status)`); assert.equal(forbidden, 404);
  assert.equal(runtime.store.canAccess(mahit.user, id), false); assert.deepEqual(runtime.store.notifications(mahit.user), []);
  assert.equal(await readFile(join(root, 'outside-requests'), 'utf8').catch(() => ''), '');
  const evidence = { publicHttps: true, phoneViewport: '390x844', unprivilegedBrowser: true, originalCodexPty: true, privateChatAutomaticAfterSignIn: true, desktopUiPreserved: true, noPeerAccessOrNotification: true, phonePromptReachesOriginalAgent: true, phoneReloadKeepsLoginAndChat: true, rawFileApiUnavailable: true, qrHasAddressOnly: true, limits: ['Phone viewport on Chromium, not a physical iPhone', 'Temporary Cloudflare test link', 'Scripted loopback model replies'] };
  await writeFile(join(artifacts, 'private-phone.json'), JSON.stringify(evidence, null, 2)); console.log(JSON.stringify(evidence));
} catch (error) {
  for (const child of children) if (child.snap) { try { await child.snap(child.role + '-failure'); await writeFile(join(artifacts, child.role + '-failure.txt'), await child.evaluate('document.body.innerText')); } catch {} }
  throw error;
} finally {
  for (const ws of sockets) ws.close();
  for (const state of children) {
    await writeFile(join(artifacts, state.role + '.log'), state.logs);
    if (state.child.exitCode === null) { state.child.kill('SIGTERM'); await new Promise(resolve => { const timer = setTimeout(() => { state.child.kill('SIGKILL'); resolve(); }, 5000); state.child.once('exit', () => { clearTimeout(timer); resolve(); }); }); }
  }
  const owned = JSON.parse(await readFile(join(directory, 'source-processes.json'), 'utf8').catch(() => '[]'));
  for (const saved of owned.reverse()) { const now = (await localProcessInspector.processes()).find(row => row.pid === saved.pid && row.started === saved.started); if (now && !now.state.includes('Z')) process.kill(now.pid, 'SIGKILL'); }
  await runtime.close();
  if (process.env.OPENUI_TEST_ARTIFACTS) await rm(root, { recursive: true, force: true });
}
