import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { DesktopConnections, parseDesktopOpenLink } from '../dist/electron/server/services/desktopConnections.js';

test('installed UI connects with its own private per-origin login and preserves server-side privacy', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openui-desktop-connection-'));
  const dummy = () => ({ health: async () => ({ ready: true }), create: async () => {}, close() {} });
  const a = await startMultiplayer({ directory: join(root, 'a'), port: 0, sandbox: dummy() });
  const b = await startMultiplayer({ directory: join(root, 'b'), port: 0, sandbox: dummy() });
  const originA = `http://localhost:${a.port}`, originB = `http://localhost:${b.port}`, directory = join(root, 'desktop');
  const password = 'Disposable desktop login';
  const register = async (server, name, owner = false) => server.store.register({ username: name.toLowerCase(), name, password, token: owner ? await readFile(server.store.setupFile, 'utf8') : server.store.invite(name).token }, owner);
  const request = async (server, user, path, method = 'GET', body) => fetch(`http://localhost:${server.port}/api/multiplayer${path}`, { method, headers: { Origin: `http://localhost:${server.port}`, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  let manager = new DesktopConnections(directory);
  const proxy = (path, method = 'GET', body, headers = {}) => manager.forward('/api/multiplayer' + path, method, new Headers({ 'Content-Type': 'application/json', ...headers }), body === undefined ? undefined : new TextEncoder().encode(JSON.stringify(body)).buffer);
  try {
    const ash = await register(a, 'Ash', true), mahit = await register(a, 'Mahit'), outsider = await register(b, 'Outsider', true);
    const hidden = await (await request(a, ash, '/sessions', 'POST', { name: 'Private Ash work', agent: 'codex' })).json();
    const shared = await (await request(a, ash, '/sessions', 'POST', { name: 'Shared plan', agent: 'codex' })).json();
    await request(a, ash, `/sessions/${shared.id}/send`, 'POST', { userId: mahit.user.id });
    const opened = manager.open({ origin: originA, item: shared.id });
    assert.equal((await proxy('/me', 'GET', undefined, { Cookie: `openui_multiplayer=${ash.token}` })).status, 401, 'local browser login never crosses to a remote connection');
    const login = await proxy('/login', 'POST', { username: 'mahit', password });
    assert.equal(login.status, 200); assert.equal(login.headers.has('set-cookie'), false, 'remote cookie never reaches local browser');
    assert.equal((await (await proxy('/me')).json()).user.id, mahit.user.id);
    const list = await (await proxy('/sessions')).json();
    assert.ok(list.some(item => item.id === shared.id)); assert.ok(!list.some(item => item.id === hidden.id));
    assert.equal((await proxy(`/sessions/${hidden.id}/messages`)).status, 404);
    await proxy('/preferences', 'PUT', { fontSize: 19, theme: 'light', model: '', instructions: '' });
    assert.equal(a.store.user(mahit.user.id).preferences.fontSize, 19);
    assert.notEqual(a.store.user(ash.user.id).preferences.fontSize, 19);
    const snapshot = JSON.stringify(manager.snapshot());
    assert.equal(snapshot.includes(mahit.token), false); assert.equal(snapshot.includes('cookie'), false);
    assert.equal((await stat(join(directory, 'connections.json'))).mode & 0o777, 0o600);
    const publishingAccount = manager.publishingAccount();
    manager.open({ origin: originB });
    await assert.rejects(publishingAccount.request('/native-publish-intents', 'POST', { kind: 'file' }), /sign-in changed/, 'a sharing action cannot jump to another account service');
    assert.equal((await proxy('/me', 'GET', undefined, { Cookie: `openui_multiplayer=${outsider.token}` })).status, 401, 'another origin gets no saved credentials');
    manager.select(opened.active); manager = new DesktopConnections(directory);
    assert.equal((await (await proxy('/me')).json()).user.id, mahit.user.id, 'desktop restart reuses its own login');
    await assert.rejects(manager.forward('/api/files/read?path=/private', 'GET', new Headers()), /Only the OpenUI/);
    await assert.rejects(proxy('/items/publish', 'POST', { path: '/a/local/file', kind: 'file' }), /own computer/);
    await assert.rejects(proxy('/local-sessions/native/share', 'POST', { userId: 'other' }), /own computer/);
    await assert.rejects(proxy('/me', 'GET', undefined, { Authorization: 'Bearer attacker-key' }), /own OpenUI address/);
    const ws = manager.websocket(`/ws?multiplayer=1&updates=1`);
    assert.equal(new URL(ws.url).port, String(a.port)); assert.equal(ws.headers.origin, originA); assert.match(ws.headers.cookie, /^openui_multiplayer=/);
    await proxy('/logout', 'POST');
    assert.equal((await proxy('/me')).status, 401);
    assert.equal(manager.websocket('/ws?multiplayer=1&updates=1').headers.cookie, undefined);
    manager.remove(opened.active); assert.equal(manager.active, null);
    assert.equal(JSON.parse(await readFile(join(directory, 'connections.json'), 'utf8')).connections[opened.active], undefined);
  } finally { await a.close(); await b.close(); await rm(root, { recursive: true, force: true }); }
});

test('a late login response cannot replace a newer login or restore a removed connection', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openui-desktop-login-race-')), pending = [];
  const server = createServer(async (req, res) => { for await (const _ of req) {} pending.push(res); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://localhost:${server.address().port}`, manager = new DesktopConnections(root);
  const waitFor = async n => { for (let i = 0; i < 100 && pending.length < n; i++) await new Promise(r => setTimeout(r, 10)); assert.equal(pending.length, n); };
  const send = (index, token) => { pending[index].writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': `openui_multiplayer=${token}; Path=/; HttpOnly; Max-Age=3600` }); pending[index].end('{}'); };
  try {
    manager.open({ origin });
    const old = manager.forward('/api/multiplayer/login', 'POST', new Headers()); await waitFor(1);
    const latest = manager.forward('/api/multiplayer/login', 'POST', new Headers()); await waitFor(2);
    send(1, 'b'.repeat(43)); await latest; send(0, 'a'.repeat(43)); await old;
    assert.equal(manager.websocket('/ws?multiplayer=1&updates=1').headers.cookie, 'openui_multiplayer=' + 'b'.repeat(43));
    const removed = manager.forward('/api/multiplayer/login', 'POST', new Headers()); await waitFor(3);
    manager.remove(manager.active.id); send(2, 'c'.repeat(43)); await removed;
    assert.deepEqual(manager.snapshot().connections, []);
    const id = 'mp-00000000-0000-0000-0000-000000000000';
    assert.deepEqual(parseDesktopOpenLink(`openui://open?origin=${encodeURIComponent(origin)}&item=${id}`), { origin, item: id });
    for (const bad of [`openui://open?origin=https://x.test&path=/private`, `openui://open?origin=https://x.test&origin=https://y.test`, `openui://shell?origin=https://x.test`, `openui://open?origin=https://user:password@x.test`, `openui://open?origin=https://x.test&item=../../private`]) assert.throws(() => parseDesktopOpenLink(bad));
  } finally { await new Promise(resolve => server.close(resolve)); await rm(root, { recursive: true, force: true }); }
});
