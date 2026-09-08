import { seedSharedChat } from './fixtures/shared-chat.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i = 0; i < 100; i++) { if (fn()) return; await delay(20); } throw new Error('Timed out'); }

test('ongoing sync announces only visible changes and catches up after reconnect and gateway restart', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openui-sync-'));
  const messages = [{ id: 'first', role: 'user', text: 'Fix login' }];
  const sandbox = { close() {} };
  const localChat = {
    info: async () => ({ sessionId: 'native', name: 'Fix login', agent: 'codex', status: 'idle' }),
    messages: async () => ({ state: 'ready', available: true, messages, working: false }),
    prompt: async (_id, text) => { messages.push({ id: String(messages.length), role: 'user', text }); },
  };
  let runtime = await startMultiplayer({ directory, port: 0, sandbox, localChat });
  const sockets = [];
  const request = (token, path, method = 'GET', body, headers = {}) => fetch(`http://localhost:${runtime.port}/api/multiplayer${path}`, {
    method, headers: { Origin: `http://localhost:${runtime.port}`, Cookie: `openui_multiplayer=${token}`, 'Content-Type': 'application/json', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  async function connect(token, query = 'updates=1') {
    const received = [];
    const ws = new WebSocket(`ws://localhost:${runtime.port}/ws?multiplayer=1&${query}`, { headers: { Origin: `http://localhost:${runtime.port}`, Cookie: `openui_multiplayer=${token}` } });
    sockets.push(ws); ws.on('error', () => {}); ws.on('message', value => received.push(JSON.parse(value.toString())));
    await until(() => received.some(value => value.type === 'ready'));
    return { ws, received, changes: () => received.filter(value => value.type === 'workspace-updated').length };
  }
  try {
    const ash = await runtime.store.register({ token: (await readFile(runtime.store.setupFile, 'utf8')).trim(), username: 'ash', name: 'Ash', password: 'sync test password only' }, true);
    async function member(name) {
      const invite = runtime.store.invite(name);
      return runtime.store.register({ token: invite.token, username: name.toLowerCase(), name, password: 'sync test password only' }, false);
    }
    const mahit = await member('Mahit'), third = await member('Third');
    const id = 'mp-11111111-1111-1111-1111-111111111111';
    await seedSharedChat(runtime, ash, localChat, { id });
    const recipient = await connect(mahit.token), stranger = await connect(third.token);
    const shared = await request(ash.token, `/sessions/${id}/send`, 'POST', { userId: mahit.user.id });
    assert.equal(shared.status, 200);
    await until(() => recipient.changes() === 1);
    assert.deepEqual(recipient.received.at(-1), { type: 'workspace-updated' }, 'pushes carry no transcript or paths');
    assert.equal(stranger.changes(), 0);
    const visible = await (await request(mahit.token, '/sessions')).json();
    assert.equal(visible[0].id, id); assert.equal(visible[0].hostName, 'Ash');
    assert.equal(visible[0].sourceSessionId, undefined);

    runtime.store.grant('private', ash.user.id, ash.user.id, 'Private notes', 'codex');
    runtime.store.preferences(ash.user, { theme: 'dark', fontSize: 18, model: '', instructions: 'Private instruction' });
    await delay(120);
    assert.equal(recipient.changes(), 1, 'private work and preferences do not ring another account');
    assert.equal(stranger.changes(), 0);

    const first = await request(mahit.token, `/sessions/${id}/messages`);
    const etag = first.headers.get('etag'); assert.ok(etag); await first.json();
    assert.equal((await request(mahit.token, `/sessions/${id}/messages`, 'GET', undefined, { 'If-None-Match': etag })).status, 304);
    assert.equal((await request(third.token, `/sessions/${id}/messages`, 'GET', undefined, { 'If-None-Match': etag })).status, 404);

    recipient.ws.close(); await once(recipient.ws, 'close');
    assert.equal((await request(ash.token, `/sessions/${id}/prompt`, 'POST', { text: 'A reply while Mahit is away' })).status, 200);
    const reconnected = await connect(mahit.token);
    const catchup = await request(mahit.token, `/sessions/${id}/messages`, 'GET', undefined, { 'If-None-Match': etag });
    assert.equal(catchup.status, 200); assert.notEqual(catchup.headers.get('etag'), etag);
    assert.equal((await catchup.json()).messages.at(-1).text, 'A reply while Mahit is away');
    assert.equal((await (await request(mahit.token, '/notifications')).json()).length, 1, 'reconnect needs no new invitation');

    const port = runtime.port; await runtime.close();
    runtime = await startMultiplayer({ directory, port, sandbox, localChat });
    await seedSharedChat(runtime, ash, localChat, { id });
    const restored = await connect(mahit.token);
    assert.equal((await (await request(mahit.token, '/sessions')).json())[0].id, id);
    assert.equal((await (await request(mahit.token, `/sessions/${id}/messages`)).json()).messages.length, 2);
    assert.equal((await request(mahit.token, `/sessions/${id}/prompt`, 'POST', { text: 'Mahit keeps working' })).status, 200);
    assert.equal(messages.at(-1).text, 'Mahit keeps working');

    const chat = await connect(mahit.token, `chat=1&sessionId=${id}`);
    const closed = once(chat.ws, 'close');
    assert.equal((await request(ash.token, `/sessions/${id}/shares/${mahit.user.id}`, 'DELETE')).status, 200);
    assert.equal((await closed)[0], 1008);
    await until(() => restored.changes() === 1);
    assert.deepEqual(await (await request(mahit.token, '/sessions')).json(), []);
    assert.deepEqual(await (await request(mahit.token, '/notifications')).json(), []);
    assert.equal((await request(mahit.token, `/sessions/${id}/messages`, 'GET', undefined, { 'If-None-Match': etag })).status, 404, 'revocation beats a cache hit');
    assert.equal((await request(mahit.token, `/sessions/${id}/prompt`, 'POST', { text: 'Must not run' })).status, 403);
    assert.equal(messages.length, 3);
    assert.ok(reconnected.received.some(value => value.type === 'ready'));

    const readOnly = await connect(ash.token);
    const ended = once(readOnly.ws, 'close');
    readOnly.ws.send(JSON.stringify({ type: 'chat-input', data: 'Must not run', requestId: 'bad' }));
    assert.equal((await ended)[0], 1008, 'the update channel cannot run an agent');
    assert.equal(messages.length, 3);
  } finally {
    for (const socket of sockets) socket.terminate();
    await runtime.close(); await rm(directory, { recursive: true, force: true });
  }
});
