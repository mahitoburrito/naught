import { seedSharedChat } from './fixtures/shared-chat.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';

test('native server uses a remote chat without importing a host terminal; restart, switching and revocation keep the right account', { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'openui-remote-desktop-')), conversation = [{ id: 'first', role: 'user', text: 'Keep the current UI' }];
  const dummy = { close() {}, health: async () => ({ ready: true }) };
  const localChat = { info: async id => id === 'native' ? { sessionId: id, name: 'Shared design', agent: 'codex', status: 'idle' } : undefined, messages: async () => ({ state: 'ready', messages: conversation, working: false }), prompt: async (_id, text) => { conversation.push({ id: String(conversation.length), role: 'user', text }); } };
  const remote = await startMultiplayer({ directory: join(root, 'remote'), port: 0, sandbox: dummy, localChat });
  const local = await startMultiplayer({ directory: join(root, 'local-accounts'), port: 0, sandbox: { ...dummy } });
  const password = 'Only test accounts here';
  const register = async (server, name, owner = false) => server.store.register({ name, username: name.toLowerCase(), password, token: owner ? await readFile(server.store.setupFile, 'utf8') : server.store.invite(name).token }, owner);
  const ash = await register(remote, 'Ash', true), mahit = await register(remote, 'Mahit'), localUser = await register(local, 'Local', true);
  const origin = `http://localhost:${remote.port}`;
  const ownerCall = async (path, method, body) => fetch(origin + '/api/multiplayer' + path, { method, headers: { Origin: origin, Cookie: `openui_multiplayer=${ash.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const shared = await seedSharedChat(remote, ash, localChat, { name: 'Shared design' });
  await ownerCall(`/sessions/${shared.id}/send`, 'POST', { userId: mahit.user.id });
  const listener = createServer(); await new Promise(r => listener.listen(0, '127.0.0.1', r)); const port = listener.address().port; await new Promise(r => listener.close(r));
  const base = `http://localhost:${port}`, sockets = []; let child, logs = '';
  const start = () => {
    const code = `const { DesktopConnections } = require('./dist/electron/server/services/desktopConnections.js'); const { configureDesktopConnections, startServer } = require('./dist/electron/server/index.js'); configureDesktopConnections(new DesktopConnections(process.env.OPENUI_CONNECTIONS_DIR)); startServer();`;
    child = spawn(process.execPath, ['-e', code], { cwd: resolve('.'), env: { ...process.env, PORT: String(port), OPENUI_DATA_DIR: join(root, 'desktop'), OPENUI_CONTROL_DIR: join(root, 'control'), OPENUI_CONNECTIONS_DIR: join(root, 'connections'), OPENUI_MULTIPLAYER_DIR: join(root, 'local-accounts'), OPENUI_MULTIPLAYER_PORT: String(local.port), LAUNCH_CWD: root, OPENUI_QUIET: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', data => logs += data); child.stderr.on('data', data => logs += data);
  };
  const stop = async () => { if (child && child.exitCode === null) { const end = once(child, 'exit'); child.kill('SIGTERM'); await end; } };
  const until = async condition => { for (let i = 0; i < 100; i++) { try { if (await condition()) return; } catch {} await new Promise(r => setTimeout(r, 50)); } throw new Error('Desktop test timed out\n' + logs); };
  const api = (path, method = 'GET', body, headers = {}) => fetch(base + path, { method, headers: { Origin: base, Cookie: `openui_multiplayer=${localUser.token}`, 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const connect = async path => {
    const ws = new WebSocket(base.replace('http', 'ws') + path, { headers: { Origin: base, Cookie: `openui_multiplayer=${ash.token}` } });
    const messages = []; ws.on('message', data => messages.push(JSON.parse(data))); ws.on('error', () => {}); sockets.push(ws); await once(ws, 'open'); return { ws, messages };
  };
  try {
    start(); await until(async () => (await api('/api/config')).ok);
    assert.equal((await api('/api/desktop-connections/open', 'POST', { origin }, { Origin: 'https://untrusted.test' })).status, 403);
    await api('/api/desktop-connections/open', 'POST', { origin, item: shared.id });
    assert.equal((await api('/api/multiplayer/me')).status, 401, 'local account cookie is ignored for remote work');
    const login = await api('/api/multiplayer/login', 'POST', { username: 'mahit', password });
    assert.equal(login.status, 200); assert.equal(login.headers.has('set-cookie'), false);
    assert.equal((await (await api('/api/multiplayer/me')).json()).user.id, mahit.user.id);
    assert.deepEqual(await (await api('/api/sessions')).json(), [], 'remote chat did not become a local host terminal');
    const stream = await connect(`/ws?multiplayer=1&sessionId=${shared.id}&chat=1`);
    await until(() => stream.messages.some(value => value.type === 'ready'));
    stream.ws.send(JSON.stringify({ type: 'chat-input', requestId: 'one', data: 'Mahit prompted from his desktop' }));
    await until(() => conversation.some(value => value.text === 'Mahit prompted from his desktop'));
    assert.equal((await (await api(`/api/multiplayer/sessions/${shared.id}/messages`)).json()).messages.length, 2);
    const changed = once(stream.ws, 'close'); await api('/api/desktop-connections/select', 'POST', { id: null });
    assert.equal((await changed)[0], 1012);
    assert.equal((await (await api('/api/multiplayer/me')).json()).user.id, localUser.user.id);
    await api('/api/desktop-connections/open', 'POST', { origin, item: shared.id });
    await stop(); start(); await until(async () => (await api('/api/config')).ok);
    assert.equal((await (await api('/api/multiplayer/me')).json()).user.id, mahit.user.id, 'restart keeps remote login separate');
    const resumed = await connect(`/ws?multiplayer=1&sessionId=${shared.id}&chat=1`); await until(() => resumed.messages.some(value => value.type === 'ready'));
    const revoked = once(resumed.ws, 'close'); await ownerCall(`/sessions/${shared.id}/shares/${mahit.user.id}`, 'DELETE'); assert.equal((await revoked)[0], 1008);
    assert.equal((await api(`/api/multiplayer/sessions/${shared.id}/prompt`, 'POST', { text: 'After revoke' })).status, 403);
    assert.equal(conversation.length, 2);
    await assert.rejects(connect('/ws?multiplayer=1&not-an-openui-stream=1'));
    assert.equal((await api('/api/config')).status, 200, 'bad stream paths cannot crash the desktop');
  } finally { for (const ws of sockets) ws.terminate(); await stop(); await remote.close(); await local.close(); await rm(root, { recursive: true, force: true }); }
});
