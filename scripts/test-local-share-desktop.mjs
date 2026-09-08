// Full original local chat -> Share button -> private native setup -> two
// installed-UI instances, using disposable PTYs, accounts and scripted models.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { localProcessInspector } from '../dist/electron/server/services/localCodexIdentity.js';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
const exec = promisify(execFile), repo = resolve(import.meta.dirname, '..');
const root = await mkdtemp(join(tmpdir(), 'openui-local-share-ui-'));
const artifacts = resolve(process.env.OPENUI_TEST_ARTIFACTS || join(root, 'evidence')); await mkdir(artifacts, { recursive: true });
const localId = `local-${randomUUID()}`, nodeId = 'original-node', password = 'Only disposable UI accounts';
const originalProject = join(root, 'Original project'), selectedProject = join(root, 'Chosen project'), mahitProject = join(root, 'Mahit project');
await mkdir(originalProject); await mkdir(selectedProject); await mkdir(mahitProject); await writeFile(join(mahitProject, 'plan.md'), 'Mahit starts in his own project.'); await writeFile(join(selectedProject, 'plan.md'), 'Only the selected project.'); await writeFile(join(originalProject, 'private.txt'), 'Unshared original file.');
const mahitOriginalProject = join(root, 'Mahit original private project'), mahitSharedProject = join(root, 'Mahit newly shared project');
await mkdir(mahitOriginalProject); await mkdir(mahitSharedProject); await writeFile(join(mahitOriginalProject, 'private.txt'), 'Mahit keeps this private.'); await writeFile(join(mahitSharedProject, 'plan.md'), 'Mahit selects only this project.');
const provider = { id: 'share_ui_fixture', requiresOpenaiAuth: true, settings: { name: 'Only a loopback model', base_url: 'http://127.0.0.1:48100/v1', wire_api: 'responses', requires_openai_auth: true } };
const freePort = async () => { const s = createServer(); await new Promise(r => s.listen(0, '127.0.0.1', r)); const port = s.address().port; await new Promise(r => s.close(r)); return port; };
const desktops = [], sockets = [];
async function until(label, fn, timeout = 60000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 150)); } throw Error(label); }
async function desktop(role) {
  const directory = join(root, role); await mkdir(directory);
  const port = await freePort(), debugPort = await freePort(), gatewayPort = await freePort(), origin = `http://localhost:${port}`;
  const config = join(directory, 'config.json');
  await writeFile(config, JSON.stringify({ repo, root, role, localId, nodeId, originalProject: role === 'ash' ? originalProject : mahitOriginalProject, selectedProject, provider, codex: process.env.OPENUI_TEST_CODEX_BINARY || 'codex' }), { mode: 0o600 });
  const env = { ...process.env, OPENUI_TEST_DESKTOP_CONFIG: config, PORT: String(port), VITE_PORT: String(port), OPENUI_MULTIPLAYER_PORT: String(gatewayPort), OPENUI_DATA_DIR: join(directory, 'data'), OPENUI_CONTROL_DIR: join(directory, 'control'), OPENUI_MULTIPLAYER_DIR: join(directory, 'gateway'), OPENUI_NATIVE_SYNC_DIR: join(directory, 'sync'), OPENUI_CONNECTIONS_DIR: join(directory, 'connections'), OPENUI_RUNNERS_DIR: join(directory, 'runners'), LAUNCH_CWD: directory, OPENUI_DISABLE_AUTO_UPDATE: 'true', OPENUI_LINK_SCHEME: 'openui-local-share-test', PRBE_API_KEY: '' }; delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [join(repo, 'scripts/fixtures/local-share-desktop.cjs'), `--remote-debugging-port=${debugPort}`], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  const state = { child, role, logs: '', directory, origin, debugPort, gatewayOrigin: `http://localhost:${gatewayPort}` }; desktops.push(state);
  for (const stream of [child.stdout, child.stderr]) stream.on('data', value => state.logs += value);
  let page;
  await until(role + ' renderer did not open', async () => { if (child.exitCode !== null) throw Error(state.logs); try { page = (await fetch(`http://localhost:${debugPort}/json/list`).then(r => r.json())).find(p => p.type === 'page' && p.url.startsWith(origin)); return !!page; } catch { return false; } });
  const socket = new WebSocket(page.webSocketDebuggerUrl); sockets.push(socket); await new Promise(r => socket.once('open', r));
  let sequence = 0; const pending = new Map();
  socket.on('message', bytes => { const msg = JSON.parse(bytes), item = pending.get(msg.id); if (item) { pending.delete(msg.id); clearTimeout(item.timer); msg.error ? item.reject(msg.error) : item.resolve(msg.result); } });
  const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error(role + ' desktop command timed out: ' + method)); }, 15000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const api = (path, method = 'GET', body) => evaluate(`fetch(${JSON.stringify('/api/multiplayer' + path)},{method:${JSON.stringify(method)},headers:{'Content-Type':'application/json'},body:${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))}}).then(async r=>({status:r.status,data:await r.json()}))`);
  const snap = async name => writeFile(join(artifacts, name + '.png'), Buffer.from((await cdp('Page.captureScreenshot')).data, 'base64'));
  const reload = async settings => { await evaluate(`localStorage.setItem('openui-desktop-ui-state',JSON.stringify(${JSON.stringify({ appearanceMode: 'light', sessionListOpen: false, diffAutoOpen: false, ...settings })}));location.reload()`); await until(role + ' renderer reload', async () => { try { return await evaluate(`document.readyState==='complete'&&!!window.electronAPI`); } catch { return false; } }); };
  await until(role + ' desktop preload and canvas', () => evaluate(`location.origin===${JSON.stringify(origin)}&&document.readyState==='complete'&&!!window.electronAPI&&!!document.querySelector('[data-id="${nodeId}"]')`));
  return Object.assign(state, { evaluate, api, cdp, snap, reload });
}
try {
  const ash = await desktop('ash');
  assert.equal((await ash.api('/status')).data.protectedLocalSharing, true);
  const token = (await readFile(join(ash.directory, 'gateway/setup-key'), 'utf8')).trim();
  const setup = await ash.api('/setup', 'POST', { username: 'ash', name: 'Ash', password, token }); assert.equal(setup.status, 200); const ashId = setup.data.user.id;
  const invite = await ash.api('/invites', 'POST', { name: 'Mahit' }); assert.equal(invite.status, 201);
  const mahit = await desktop('mahit');
  assert.equal(await mahit.evaluate(`fetch('/api/desktop-connections/open',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({origin:${JSON.stringify(ash.gatewayOrigin)}})}).then(r=>r.status)`), 200);
  const accepted = await mahit.api('/accept', 'POST', { username: 'mahit', name: 'Mahit', password, token: invite.data.token }); assert.equal(accepted.status, 200);
  assert.equal((await mahit.api('/preferences', 'PUT', { theme: 'dark', fontSize: 18, instructions: '', model: '' })).status, 200);
  await mahit.reload({ appearanceMode: 'dark' });
  await ash.reload({ viewMode: 'focus', focusedSessionIds: [nodeId], workspaceViews: { [nodeId]: 'chat' } });
  await until('Original local conversation did not open', () => ash.evaluate(`!!document.querySelector('button[aria-label="Share session"]')&&document.body.innerText.includes('Our original local answer.')`));
  assert.ok((await mahit.api('/sessions')).data.every(row => row.ownerId === accepted.data.user.id && row.area === 'private'));
  assert.equal(await ash.evaluate(`document.documentElement.dataset.theme`), 'light');
  assert.equal(await mahit.evaluate(`document.documentElement.dataset.theme`), 'dark');
  assert.equal((await ash.api('/me')).data.preferences.theme, 'light');
  assert.equal((await mahit.api('/me')).data.preferences.fontSize, 18);
  await ash.snap('original-local-chat');
  const clickShare = async () => {
    await ash.evaluate(`document.querySelector('button[aria-label="Share session"]').click()`);
    await until('Share modal missing', () => ash.evaluate(`!!document.querySelector('[role="dialog"] .mp-send-form')`));
    assert.equal(await ash.evaluate(`document.querySelectorAll('[role="dialog"] select').length`), 1);
    await ash.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(b=>b.textContent==='Share').click()`);
  };
  await clickShare();
  await until('Native project picker did not open', async () => (await readFile(join(root, 'picker-calls'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length === 1);
  assert.ok((await mahit.api('/sessions')).data.every(row => row.ownerId === accepted.data.user.id && row.area === 'private'));  assert.deepEqual((await mahit.api('/notifications')).data, []);
  const pending = (await ash.api('/sessions')).data.find(row => row.preparingShare); assert.ok(pending); const id = pending.id;
  assert.equal(pending.area, 'private'); await ash.snap('private-preparation');
  await writeFile(join(root, 'ash/picker-result'), 'cancel');
  await until('Cancelled setup state did not settle', async () => (await ash.evaluate(`window.electronAPI.invoke('runner:state',{sessionId:${JSON.stringify(id)},accountId:${JSON.stringify(ashId)}})`))?.phase === 'cancelled');
  await until('Cancelling setup lost the original conversation', () => ash.evaluate(`document.body.innerText.includes('Our original local answer.')&&!!document.querySelector('button[aria-label="Share session"]')`), 10000);
  assert.deepEqual((await mahit.api('/notifications')).data, []);
  await ash.snap('cancelled-chat-usable');
  // The composer button may require text before it enables.
  const prompt = async (view, text) => {
    await view.evaluate(`document.querySelector('textarea[aria-label="Message Codex"]').focus()`); await view.cdp('Input.insertText', { text });
    await until('Message button did not enable', () => view.evaluate(`!document.querySelector('button[aria-label="Send message"]').disabled`)); await view.evaluate(`document.querySelector('button[aria-label="Send message"]').click()`);
  };
  await prompt(ash, 'AFTER_CANCEL keep our local conversation.');
  await until('Original chat did not accept a prompt after cancellation', () => ash.evaluate(`document.body.innerText.includes('The original chat still works after cancelling.')`));
  await clickShare();
  await until('Second Share did not reopen native setup', async () => (await readFile(join(root, 'picker-calls'), 'utf8')).split('\n').filter(Boolean).length === 2);
  assert.deepEqual((await mahit.api('/notifications')).data, []);
  await writeFile(join(root, 'ash/picker-result'), selectedProject);
  await until('Share did not finish native setup', async () => { const state = await ash.evaluate(`window.electronAPI.invoke('runner:state',{sessionId:${JSON.stringify(id)},accountId:${JSON.stringify(ashId)}})`); if (state?.phase === 'error') throw Error(state.message); return state?.phase === 'ready'; }, 90000);
  await until('Recipient was not notified', async () => (await mahit.api('/notifications')).data.length === 1);
  await until('Mahit inbox alert missing', () => mahit.evaluate(`document.body.innerText.includes('Ash sent you a session')`));
  await mahit.evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Open').click()`);
  await until('Mahit did not receive the original conversation', () => mahit.evaluate(`document.body.innerText.includes('Our original local answer.')&&document.body.innerText.includes('The original chat still works after cancelling.')&&!!document.querySelector('textarea[aria-label="Message Codex"]')`));
  await prompt(mahit, 'Mahit continues and saves plan.md.');
  await until('Both desktops did not receive the shared reply', async () => await ash.evaluate(`document.body.innerText.includes('The shared agent kept our conversation.')`) && await mahit.evaluate(`document.body.innerText.includes('The shared agent kept our conversation.')`));
  assert.match(await readFile(join(selectedProject, 'plan.md'), 'utf8'), /saved in my own project/);
  assert.equal(await readFile(join(originalProject, 'private.txt'), 'utf8'), 'Unshared original file.');
  const move = (await ash.api(`/sessions/${id}/move`)).data;
  const native = JSON.parse((await exec('docker', ['exec', '--user=1000:1000', move.runnerId, 'cat', '/home/node/.openui-codex-runner.json'])).stdout);
  const seesOriginal = (await exec('docker', ['exec', '--user=1000:1000', move.runnerId, 'node', '-e', "console.log(require('fs').existsSync(process.argv[1]))", join(originalProject, 'private.txt')])).stdout.trim();
  assert.equal(seesOriginal, 'false', 'shared agent cannot read the original host project');
  assert.equal(native.nativeId, JSON.parse(await readFile(join(root, 'ash/source-identity.json'), 'utf8')).nativeId);
  assert.equal(await readFile(join(root, 'ash/source-exited'), 'utf8'), 'yes');
  await ash.snap('ash-shared-chat'); await mahit.snap('mahit-shared-chat');
  await writeFile(join(selectedProject, 'plan.md'), 'Ash keeps his own project after the handoff.');
  await mahit.evaluate(`document.querySelector('button[aria-label="Session options"]').click()`);
  await mahit.evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(item=>item.textContent==='Run here').click()`);
  await until('Mahit local project picker missing', async () => (await readFile(join(root, 'picker-calls'), 'utf8')).split('\n').filter(Boolean).length === 3);
  await writeFile(join(root, 'mahit/picker-result'), mahitProject);
  await until('Mahit did not continue on his own computer', async () => { const state = await mahit.evaluate(`window.electronAPI.invoke('runner:state',{sessionId:${JSON.stringify(id)},accountId:${JSON.stringify(accepted.data.user.id)}})`); if (state?.phase === 'error') throw Error(state.message); return state?.phase === 'ready'; }, 90000);
  const mahitMove = (await mahit.api(`/sessions/${id}/move`)).data; assert.notEqual(mahitMove.runnerId, move.runnerId);
  const mahitNative = JSON.parse((await exec('docker', ['exec', '--user=1000:1000', mahitMove.runnerId, 'cat', '/home/node/.openui-codex-runner.json'])).stdout);
  assert.equal(mahitNative.nativeId, native.nativeId);
  await prompt(ash, 'Ash sends the next change to the same chat on Mahit.');
  await until('Mahit local project did not receive the shared prompt', async () => (await readFile(join(mahitProject, 'plan.md'), 'utf8')).includes('saved in my own project'));
  assert.equal(await readFile(join(selectedProject, 'plan.md'), 'utf8'), 'Ash keeps his own project after the handoff.');
  await until('Mahit view missed the next live message', () => mahit.evaluate(`document.body.innerText.includes('Ash sends the next change to the same chat on Mahit.')`));
  await mahit.snap('mahit-own-project'); await ash.snap('ash-view-after-mahit-move');
  await mahit.reload({ appearanceMode: 'dark' }); await mahit.evaluate(`location.hash='session=${id}'`);
  await until('Recipient reconnect lost history', () => mahit.evaluate(`document.body.innerText.includes('The shared agent kept our conversation.')`));
  assert.equal((await mahit.api('/notifications')).data.length, 1);
  // Reverse direction: a member publishes an ORIGINAL local PTY through the
  // remote connection. Both desktops intentionally use the same raw local ID.
  await mahit.evaluate(`location.hash=''`);
  await mahit.reload({ appearanceMode: 'dark', viewMode: 'focus', focusedSessionIds: [nodeId], workspaceViews: { [nodeId]: 'chat' } });
  await until('Mahit original chat did not open', () => mahit.evaluate(`document.body.innerText.includes('Mahit has his own original idea.')&&!!document.querySelector('button[aria-label="Share session"]')`));
  await mahit.evaluate(`document.querySelector('button[aria-label="Share session"]').click()`);
  await until('Mahit share picker missing', () => mahit.evaluate(`!!document.querySelector('[role="dialog"] .mp-send-form')`));
  await mahit.evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(b=>b.textContent==='Share').click()`);
  let reverse;
  await until('Mahit local chat was not published privately', async () => { reverse = (await mahit.api('/sessions')).data.find(row => row.preparingShare); return !!reverse; });
  assert.notEqual(reverse.id, id); assert.equal(reverse.sourceSessionId, localId);
  assert.equal((await ash.api('/sessions')).data.some(row => row.id === reverse.id), false);
  assert.equal((await ash.api('/notifications')).data.some(row => row.sessionId === reverse.id), false);
  await until('Mahit source transcript did not route to his own desktop', () => mahit.evaluate(`document.body.innerText.includes('Mahit has his own original idea.')`));
  await mahit.snap('mahit-original-private-share');
  await writeFile(join(root, 'mahit/picker-result'), mahitSharedProject);
  await until('Mahit original share did not finish', async () => { const state = await mahit.evaluate(`window.electronAPI.invoke('runner:state',{sessionId:${JSON.stringify(reverse.id)},accountId:${JSON.stringify(accepted.data.user.id)}})`); if (state?.phase === 'error') throw Error(state.message); return state?.phase === 'ready'; }, 90000);
  await until('Ash missed Mahit invitation', async () => (await ash.api('/notifications')).data.some(row => row.sessionId === reverse.id));
  await ash.evaluate(`location.hash='session=${reverse.id}'`);
  await until('Ash did not get Mahit original history', () => ash.evaluate(`document.body.innerText.includes('Mahit has his own original idea.')&&!!document.querySelector('textarea[aria-label="Message Codex"]')`));
  await prompt(ash, 'Ash continues Mahit original chat and saves plan.md.');
  await until('Mahit original share did not edit only the selected project', async () => (await readFile(join(mahitSharedProject, 'plan.md'), 'utf8')).includes('saved in my own project'));
  await until('Mahit original chat missed the live reply', () => mahit.evaluate(`document.body.innerText.includes('Ash continues Mahit original chat and saves plan.md.')`));
  assert.equal(await readFile(join(mahitOriginalProject, 'private.txt'), 'utf8'), 'Mahit keeps this private.');
  const reverseMove = (await mahit.api(`/sessions/${reverse.id}/move`)).data;
  const reverseNative = JSON.parse((await exec('docker', ['exec', '--user=1000:1000', reverseMove.runnerId, 'cat', '/home/node/.openui-codex-runner.json'])).stdout);
  assert.equal(reverseNative.nativeId, JSON.parse(await readFile(join(root, 'mahit/source-identity.json'), 'utf8')).nativeId);
  assert.equal(await readFile(join(root, 'mahit/source-exited'), 'utf8'), 'yes');
  assert.equal(await mahit.evaluate(`document.querySelectorAll('textarea[aria-label="Message Codex"]').length`), 1, 'the retired original is not left open behind the continuing chat');
  await mahit.snap('mahit-original-shared-and-live'); await ash.snap('ash-uses-mahit-original-chat');
  assert.equal((await mahit.api('/automation/local', 'POST', { scopes: ['read', 'share'] })).status, 200);
  const tool = await exec(process.execPath, ['-e', "require('./bin/openui-multiplayer-tools.cjs').call('openui_send_session',{with:'ash',message:'Explicit agent resend of my existing chat.'}).then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.message);process.exitCode=1;})"], { cwd: repo, env: { ...process.env, OPENUI_MULTIPLAYER_IDENTITY: join(mahit.directory, 'gateway/tool-identity.json'), OPENUI_MULTIPLAYER_SESSION_ID: '', OPENUI_SESSION_ID: localId }, timeout: 65000 });
  assert.equal(JSON.parse(tool.stdout).id, reverse.id, 'actual local agent tool reuses the member original session through its desktop');
  assert.equal((await mahit.api('/sessions')).data.filter(row => row.sourceSessionId === localId).length, 1);
  assert.equal(await readFile(join(root, 'outside-requests'), 'utf8').catch(() => ''), '');
  const evidence = { memberAgentSendUsesSameChat: true, memberSharesOwnOriginalChat: true, collidingLocalIdsStayOnOwnComputer: true, reverseSharePrivateUntilReady: true, source: 'real local Codex PTY', desktops: 2, actualShareButton: true, personalViewsIndependent: true, originalHostProjectNotMounted: true, privateUntilNativeReady: true, cancelPreservesConversation: true, repeatedShareReusesChat: true, bothDesktopChatsStayLive: true, originalNativeIdPreserved: true, recipientMovesSameChatToOwnProject: true, ownerKeepsPromptingAfterRecipientMove: true, chosenProjectEdited: true, reconnectWithoutNewInvite: true, provider: 'loopback replies and disposable login', limits: ['One Mac', 'Folder picker result and provider sign-in scripted'] };
  await writeFile(join(artifacts, 'local-share-desktop.json'), JSON.stringify(evidence, null, 2)); console.log(JSON.stringify(evidence));
  if (process.env.KEEP_TEST_PREVIEW === '1') {
    const preview = { root, artifacts, parentPid: process.pid, sessionId: reverse.id, desktops: desktops.map(view => ({ role: view.role, origin: view.origin, gatewayOrigin: view.gatewayOrigin, debugPort: view.debugPort, pid: view.child.pid })), projects: { ash: selectedProject, mahit: mahitSharedProject } };
    await writeFile('/tmp/openui-reciprocal-share-live-preview.json', JSON.stringify(preview, null, 2));
    console.log('Verified two-desktop preview is ready.');
    await new Promise(resolve => { process.once('SIGTERM', resolve); process.once('SIGINT', resolve); });
  }
} catch (error) {
  for (const view of desktops) if (view.evaluate) {
    try {
      await view.snap(view.role + '-failure');
      const state = await view.evaluate(`({text:document.body.innerText,inputs:[...document.querySelectorAll('textarea')].map(t=>({label:t.getAttribute('aria-label'),value:t.value,disabled:t.disabled})),buttons:[...document.querySelectorAll('button[aria-label="Send message"]')].map(b=>({disabled:b.disabled}))})`);
      await writeFile(join(artifacts, view.role + '-failure.json'), JSON.stringify(state, null, 2));
    } catch {}
  }
  throw error;
} finally {
  try { const identity = JSON.parse(await readFile(join(root, 'ash/source-identity.json'), 'utf8')); await writeFile(join(artifacts, 'source-transcript.jsonl'), await readFile(identity.path)); } catch {}
  for (const socket of sockets) socket.close();
  for (const desktop of desktops) {
    await writeFile(join(artifacts, desktop.role + '-desktop.log'), desktop.logs);
    if (desktop.child.exitCode === null) { desktop.child.kill('SIGTERM'); await new Promise(resolve => { const timer = setTimeout(() => { desktop.child.kill('SIGKILL'); resolve(); }, 5000); desktop.child.once('exit', () => { clearTimeout(timer); resolve(); }); }); }
  }
  const owned = (await Promise.all(desktops.map(desktop => readFile(join(desktop.directory, 'source-processes.json'), 'utf8').then(JSON.parse).catch(() => [])))).flat();
  for (const saved of owned.reverse()) { const now = (await localProcessInspector.processes()).find(row => row.pid === saved.pid && row.started === saved.started); if (now && !now.state.includes('Z')) process.kill(now.pid, 'SIGKILL'); }
  await until('Disposable source processes did not exit', async () => { const rows = await localProcessInspector.processes(); return owned.every(saved => !rows.some(now => now.pid === saved.pid && now.started === saved.started && !now.state.includes('Z'))); }, 5000);
  const sandbox = new MultiplayerSandbox();
  const ids = new Set((await readFile(join(root, 'runner-ids'), 'utf8').catch(() => '')).trim().split('\n'));
  for (const id of ids) if (/^mp-[a-f0-9-]{36}$/.test(id)) { await sandbox.remove(id); assert.equal(await sandbox.inspectRunner(id), null); }
  sandbox.close();
  if (process.env.OPENUI_TEST_ARTIFACTS) await rm(root, { recursive: true, force: true });
}
