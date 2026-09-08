// An actual Electron renderer/main-process run with disposable accounts,
// scripted model replies and native account/read using fake credentials only.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
import { SeedRPC, offline } from './fixtures/native-sign-in.mjs';

const repo = resolve(import.meta.dirname, '..'), root = await mkdtemp(join(tmpdir(), 'openui-run-here-ui-'));
const exec = promisify(execFile), sandbox = new MultiplayerSandbox(), sourceId = `mp-${randomUUID()}`;
const prefs = { theme: 'light', fontSize: 14, instructions: 'Disposable local UI project', model: '' };
const provider = { id: 'ui_fixture', requiresOpenaiAuth: true, settings: { name: 'Offline desktop test', base_url: 'http://127.0.0.1:48100/v1', wire_api: 'responses', requires_openai_auth: true } };
const freePort = async () => { const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise(r => s.close(r)); return p; };
const port = await freePort(), debugPort = await freePort(), base = `http://localhost:${port}`;
const artifacts = resolve(process.env.OPENUI_TEST_ARTIFACTS || join(root, 'evidence')); await mkdir(artifacts, { recursive: true });
const project = join(root, 'Mahit project'); await mkdir(project); await writeFile(join(project, 'plan.md'), 'My chosen local project.');
let gateway, seed, child, socket, logs = '';
const ids = new Set([sourceId]);
async function until(label, fn, timeout = 60000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 150)); } throw new Error(label); }
try {
  await sandbox.create(sourceId, prefs);
  await exec('docker', ['exec', '--user=1000:1000', sourceId, 'node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'gateway-fake-ui-login'}));"]);
  await offline(sourceId, 'Our original answer stays in this chat.');
  seed = new SeedRPC(sourceId); await seed.initialize();
  const started = await seed.request('thread/start', { cwd: '/workspace', modelProvider: provider.id, config: { [`model_providers.${provider.id}`]: provider.settings }, sandbox: 'workspace-write', approvalPolicy: 'never' });
  const turn = await seed.request('turn/start', { threadId: started.thread.id, input: [{ type: 'text', text: 'Keep our original idea.' }] });
  await until('Source turn did not finish', () => seed.events.some(e => e.method === 'turn/completed' && e.params.turn.id === turn.turn.id));
  await seed.close(); seed = undefined;
  gateway = await startMultiplayer({ port: 0, directory: join(root, 'gateway'), sandbox, nativeRunners: true });
  const password = 'Only a disposable desktop login';
  const ash = await gateway.store.register({ username: 'ash', name: 'Ash', password, token: await readFile(gateway.store.setupFile, 'utf8') }, true);
  const mahit = await gateway.store.register({ username: 'mahit', name: 'Mahit', password, token: gateway.store.invite('Mahit').token }, false);
  gateway.store.grant(sourceId, ash.user.id, ash.user.id, 'Shared plan', 'codex'); gateway.store.state.grants[sourceId].sharedWith[mahit.user.id] = 'view'; gateway.store.save();
  const nativeFixture = join(root, 'native.cjs');
  // Hooks exist only in this disposable test entry point. Production IPC still
  // receives IDs only; the real native chooser's explanation is asserted.
  await writeFile(nativeFixture, `const {app,dialog}=require('electron');
const fs=require('fs'),path=require('path'),cp=require('child_process'),util=require('util'),exec=util.promisify(cp.execFile);
const repo=${JSON.stringify(repo)},root=${JSON.stringify(root)};app.setPath('userData',path.join(root,'profile'));
(async()=>{const {offline}=await import(${JSON.stringify(new URL('./fixtures/native-sign-in.mjs', import.meta.url).href)});
dialog.showOpenDialog=async(_window,options)=>{if(!options.message.includes('read and edit this folder')||options.properties.join(',')!=='openDirectory')throw Error('Missing native folder scope');fs.appendFileSync(path.join(root,'picker-calls'),'picked\\n');return{canceled:false,filePaths:[${JSON.stringify(project)}]}};
const modulePath=path.join(repo,'dist/electron/server/services/desktopLocalRunners.js'),runner=require(modulePath),Base=runner.DesktopLocalRunners;
runner.DesktopLocalRunners=class extends Base{constructor(options){super({...options,provider:${JSON.stringify(provider)},createLogin:async({containerId,proxyIP,runnerId})=>{fs.appendFileSync(path.join(root,'runner-ids'),runnerId+'\\n');await exec('docker',['exec','--user=1000:1000',runnerId,'node','-e',"const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'mahit-fake-ui-login'}));"]);await exec('docker',['exec','--user=0',runnerId,'iptables','-I','OUTPUT','1','!','-o','lo','-j','DROP']);return new(require(path.join(repo,'dist/electron/server/services/nativeCodexLogin.js')).NativeCodexLogin)({containerId,proxyIP})},afterCreateWorkspace:async id=>{fs.appendFileSync(path.join(root,'runner-ids'),id+'\\n');await offline(id,'Mahit continued here.',true)}})}};
const prbe=require(path.join(repo,'dist/electron/electron/prbe.js'));prbe.initPRBE=()=>{};prbe.cleanupPRBE=()=>{};
require(path.join(repo,'dist/electron/electron/main.js'));
})().catch(e=>{console.error(e.message);app.exit(1)});`, { mode: 0o600 });
  const env = { ...process.env, PORT: String(port), VITE_PORT: String(port), OPENUI_MULTIPLAYER_PORT: String(gateway.port), OPENUI_DATA_DIR: join(root, 'data'), OPENUI_CONTROL_DIR: join(root, 'control'), OPENUI_MULTIPLAYER_DIR: join(root, 'local-gateway'), OPENUI_NATIVE_SYNC_DIR: join(root, 'sync'), OPENUI_CONNECTIONS_DIR: join(root, 'connections'), OPENUI_RUNNERS_DIR: join(root, 'runners'), LAUNCH_CWD: root, OPENUI_DISABLE_AUTO_UPDATE: 'true', OPENUI_LINK_SCHEME: 'openui-run-here-test', PRBE_API_KEY: '' }; delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [nativeFixture, `--remote-debugging-port=${debugPort}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const stream of [child.stdout, child.stderr]) stream.on('data', b => logs += b);
  let page;
  await until('Native renderer did not open', async () => { try { page = (await fetch(`http://localhost:${debugPort}/json/list`).then(r => r.json())).find(p => p.type === 'page' && p.url.startsWith(base)); return !!page; } catch { return false; } });
  socket = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => socket.once('open', r));
  let sequence = 0; const pending = new Map();
  socket.on('message', bytes => { const m = JSON.parse(bytes), p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(m.error) : p.resolve(m.result); } });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error('Desktop command timed out')); }, 15000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
  await until('Native page did not finish loading', async () => { try { return await evaluate(`location.origin===${JSON.stringify(base)} && document.readyState==='complete' && !!window.electronAPI`); } catch { return false; } });
  assert.equal(await evaluate(`fetch('/api/multiplayer/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'mahit',password:${JSON.stringify(password)}})}).then(r=>r.status)`), 200);
  await evaluate(`localStorage.setItem('openui-desktop-ui-state',JSON.stringify({...JSON.parse(localStorage.getItem('openui-desktop-ui-state')||'{}'),appearanceMode:'light',sessionListOpen:false}));location.reload()`);
  await until('Signed-in local canvas did not load', async () => { try { return await evaluate(`!!window.electronAPI && document.documentElement.dataset.theme==='light'`); } catch { return false; } });
  await evaluate(`location.hash='session=${sourceId}'`);
  await until('Shared chat did not open', () => evaluate(`!!document.querySelector('textarea[aria-label="Message Codex"]') && document.body.innerText.includes('Keep our original idea.')`));
  assert.equal(await evaluate(`fetch('/api/desktop-connections').then(r=>r.json()).then(x=>x.active)`), null, 'starts on the embedded local gateway');
  await evaluate(`document.querySelector('button[aria-label="Session options"]').click()`);
  const menu = await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].map(x=>x.textContent)`); assert.deepEqual(menu, ['Run here']);
  await writeFile(join(artifacts, 'run-here-menu.png'), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
  await evaluate(`document.querySelector('[role="menuitem"]').click()`);
  await until('Native Run here did not complete', async () => {
    const state = await evaluate(`window.electronAPI.invoke('runner:state',{sessionId:${JSON.stringify(sourceId)},accountId:${JSON.stringify(mahit.user.id)}})`);
    if (state?.phase === 'error') throw new Error(state.message); return state?.phase === 'ready';
  }, 90000);
  assert.equal(await readFile(join(root, 'picker-calls'), 'utf8'), 'picked\n');
  assert.equal(await evaluate(`fetch('/api/multiplayer/me').then(r=>r.json()).then(x=>x.user.id)`), mahit.user.id, 'native cookie adoption preserves Mahit');
  assert.equal(await sandbox.inspectRunner(sourceId), null);
  await until('Same chat did not survive native adoption', () => evaluate(`!!document.querySelector('textarea[aria-label="Message Codex"]') && document.body.innerText.includes('Keep our original idea.')`));
  await evaluate(`document.querySelector('textarea[aria-label="Message Codex"]').focus()`); await cdp('Input.insertText', { text: 'Save a change in my chosen folder.' });
  await until('Composer did not reconnect after the move', () => evaluate(`!document.querySelector('button[aria-label="Send message"]').disabled`));
  await evaluate(`document.querySelector('button[aria-label="Send message"]').click()`);
  await until('Local agent reply did not appear', () => evaluate(`document.body.innerText.includes('Mahit continued here.')`));
  assert.match(await readFile(join(project, 'plan.md'), 'utf8'), /saved in my own project/);
  await writeFile(join(artifacts, 'run-here-local-chat.png'), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
  const result = { localCookieAdopted: true, nativeMenu: menu, samePublicSession: sourceId, sameNativeThread: started.thread.id, selectedProjectWritten: true, initialFolderChoices: 1, provider: 'scripted loopback; fake login; no paid requests', limitations: ['One Mac with isolated containers', 'Native folder dialog selection is scripted', 'No real provider device-code login tested'] };
  await writeFile(join(artifacts, 'run-here-desktop-evidence.json'), JSON.stringify(result, null, 2)); console.log(JSON.stringify(result));
} catch (error) { await writeFile(join(artifacts, 'run-here-desktop-failure.log'), logs); throw error; }
finally {
  socket?.close(); if (child?.exitCode === null) { child.kill('SIGTERM'); await new Promise(r => { const timer = setTimeout(() => { child.kill('SIGKILL'); r(); }, 5000); child.once('exit', () => { clearTimeout(timer); r(); }); }); }
  await seed?.close(); await gateway?.close();
  try { for (const id of (await readFile(join(root, 'runner-ids'), 'utf8')).trim().split('\n')) if (/^mp-[a-f0-9-]{36}$/.test(id)) ids.add(id); } catch {}
  for (const id of ids) await sandbox.remove(id);
  if (process.env.OPENUI_TEST_ARTIFACTS) await rm(root, { recursive: true, force: true });
}
