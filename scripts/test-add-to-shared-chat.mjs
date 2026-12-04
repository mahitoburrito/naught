// "Add to a shared chat", end to end on real parts: the sharing service, a
// real desktop server and a real terminal session. A teammate's note travels
// sharing service -> desktop -> the chat's terminal, shows up in the desktop's
// recorded timeline, and stops the moment access is removed.
// Run: npm run build:electron && node --test scripts/test-add-to-shared-chat.mjs
import { seedSharedChat } from './fixtures/shared-chat.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
const require = createRequire(import.meta.url);
const { LocalSessionChat } = require('../dist/electron/server/services/localSessionChat.js');

test('a note added to a shared chat reaches its terminal and timeline; a private chat and a removed teammate are refused', { timeout: 40000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'pane-add-shared-'));
  await mkdir(join(root, 'project'), { recursive: true });
  const listener = createServer(); await new Promise(r => listener.listen(0, '127.0.0.1', r)); const port = listener.address().port; await new Promise(r => listener.close(r));
  const base = `http://localhost:${port}`; let logs = '';
  // The desktop server needs Electron's Node for its terminal module.
  const electron = resolve('node_modules/.bin/electron');
  const child = spawn(electron, ['-e', `require(${JSON.stringify(resolve('dist/electron/server/index.js'))}).startServer()`], { cwd: resolve('.'), env: { PATH: process.env.PATH, HOME: join(root, 'home'), SHELL: '/bin/zsh', TERM: 'xterm-256color', ELECTRON_RUN_AS_NODE: '1', PORT: String(port), LAUNCH_CWD: join(root, 'project'), OPENUI_QUIET: '1', OPENUI_DATA_DIR: join(root, 'desktop'), OPENUI_MULTIPLAYER_DIR: join(root, 'unused-accounts'), OPENUI_RUNNERS_DIR: join(root, 'runners'), OPENUI_CONNECTIONS_DIR: join(root, 'connections') } });
  child.stdout.on('data', data => logs += data); child.stderr.on('data', data => logs += data);
  const desktop = (path, method = 'GET', body) => fetch(base + path, { method, headers: { Origin: base, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(8000) });
  let gateway;
  try {
    for (let tries = 0; ; tries++) { try { if ((await desktop('/api/config')).ok) break; } catch {} if (tries > 150) throw new Error('Desktop did not start\n' + logs); await new Promise(r => setTimeout(r, 100)); }
    // A real terminal session stands in for the agent. It sits in an empty
    // scratch folder with a scratch home, so the typed note can do nothing.
    const created = await (await desktop('/api/sessions', 'POST', { agentId: 'shell', agentName: 'Shell', command: '/bin/cat', cwd: join(root, 'project'), nodeId: 'node-shared', customName: 'Launch plan' })).json();
    assert.ok(created.sessionId, JSON.stringify(created).slice(0, 200));
    const other = await (await desktop('/api/sessions', 'POST', { agentId: 'shell', agentName: 'Shell', command: '/bin/cat', cwd: join(root, 'project'), nodeId: 'node-private', customName: 'Private notes' })).json();
    const prompts = async id => (await (await desktop(`/api/recordings?sessionId=${id}`)).json()).events.filter(event => event.type === 'prompt').map(event => event.text).reverse();

    const dummy = { close() {}, health: async () => ({ ready: true }) };
    const localChat = new LocalSessionChat(port);
    gateway = await startMultiplayer({ directory: join(root, 'accounts'), port: 0, sandbox: dummy, localChat });
    const password = 'Only test accounts here';
    const register = async (name, owner = false) => gateway.store.register({ name, username: name.toLowerCase(), password, token: owner ? await readFile(gateway.store.setupFile, 'utf8') : gateway.store.invite(name).token }, owner);
    const ash = await register('Ash', true), mahit = await register('Mahit');
    const origin = `http://localhost:${gateway.port}`;
    const call = (user, path, method = 'GET', body) => fetch(origin + '/api/multiplayer' + path, { method, headers: { Origin: origin, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    const shared = await seedSharedChat(gateway, ash, localChat, { sourceId: created.sessionId, name: 'Launch plan' });
    assert.equal((await call(ash, `/sessions/${shared.id}/send`, 'POST', { userId: mahit.user.id, message: 'Take a look' })).status, 200);
    // Mahit sees exactly one chat, the shared one, and may add to it.
    const visible = await (await call(mahit, '/sessions')).json();
    assert.deepEqual(visible.map(item => [item.name, item.area]), [['Launch plan', 'shared']]);

    const note = 'From Mahit: Can you look at this?\n\nContext from "Fix signup":\nUser:\nWhy is signup slow?\n\nAssistant:\nThe token check runs twice.';
    assert.equal((await call(mahit, `/sessions/${shared.id}/prompt`, 'POST', { text: note, attachments: [] })).status, 200);
    const flat = text => text.replace(/\s+/g, ' ').trim();
    for (let tries = 0; (await prompts(created.sessionId)).length < 1; tries++) { if (tries > 80) throw new Error('The note never reached the desktop chat\n' + logs.slice(-800)); await new Promise(r => setTimeout(r, 50)); }
    assert.deepEqual(await prompts(created.sessionId), [flat(note)]);
    // The owner can add to the same chat, and the other chat was never touched.
    assert.equal((await call(ash, `/sessions/${shared.id}/prompt`, 'POST', { text: 'From Ash: Thanks, shipping it.', attachments: [] })).status, 200);
    for (let tries = 0; (await prompts(created.sessionId)).length < 2; tries++) { if (tries > 80) throw new Error('The second note never arrived'); await new Promise(r => setTimeout(r, 50)); }
    assert.deepEqual(await prompts(created.sessionId), [flat(note), 'From Ash: Thanks, shipping it.']);
    assert.deepEqual(await prompts(other.sessionId), []);
    // The text really was typed into the chat's terminal.
    const terminal = new WebSocket(`ws://localhost:${port}/ws?sessionId=${created.sessionId}`, { headers: { Origin: base } });
    let output = ''; terminal.on('message', data => { try { const message = JSON.parse(data); if (message.type === 'output') output += message.data; } catch {} }); terminal.on('error', () => {});
    // The terminal colours each typed character; compare the plain text.
    const plain = () => output.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');
    for (let tries = 0; !plain().includes('From Ash: Thanks, shipping it.'); tries++) { if (tries > 60) break; await new Promise(r => setTimeout(r, 50)); }
    terminal.close();
    assert.ok(plain().includes('From Ash: Thanks, shipping it.') && plain().includes('From Mahit: Can you look at this?'), 'the terminal shows both notes: ' + JSON.stringify(plain().slice(-300)));
    // Removing Mahit ends it at once.
    assert.equal((await call(ash, `/sessions/${shared.id}/shares/${mahit.user.id}`, 'DELETE')).status, 200);
    assert.equal((await call(mahit, `/sessions/${shared.id}/prompt`, 'POST', { text: 'From Mahit: one more', attachments: [] })).status, 403);
    await new Promise(r => setTimeout(r, 300));
    assert.equal((await prompts(created.sessionId)).length, 2);
  } finally {
    try { await gateway?.close(); } catch {}
    if (child.exitCode === null) { const end = once(child, 'exit'); child.kill('SIGTERM'); await Promise.race([end, new Promise(r => setTimeout(r, 3000))]); if (child.exitCode === null) child.kill('SIGKILL'); }
    await rm(root, { recursive: true, force: true });
  }
});
