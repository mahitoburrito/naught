import { seedSharedChat } from './fixtures/shared-chat.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn) { for (let i = 0; i < 100; i++) { if (fn()) return; await delay(20); } throw new Error('Timed out'); }
test('shared native chat uses the same conversation; all recipients can prompt, other files and sessions stay closed', { timeout: 15000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openui-same-chat-'));
  const conversation = [{ id: 'first', role: 'user', text: 'Fix login' }];
  let goal = { objective: 'Finish the shared login fix', status: 'active', tokenBudget: 50000, tokensUsed: 12000, timeUsedSeconds: 125, hostSecret: 'DO_NOT_FORWARD' };
  const requests = [], sockets = [];
  const imageId = '11111111-1111-1111-1111-111111111111.png';
  const host = createServer(async (req, res) => {
    requests.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/sessions') return res.end(JSON.stringify([{ sessionId: 'native', agentId: 'codex', agentName: 'Codex', customName: 'Fix login', status: 'idle' }, { sessionId: 'secret', agentId: 'codex', customName: 'Private notes' }]));
    if (req.url === '/api/sessions/native/messages') return res.end(JSON.stringify({ state: 'ready', available: true, messages: conversation, goal, goalState: 'live', startupPrompt: { text: 'Host-only approval' } }));
    if (req.url === '/api/sessions/native/prompt') { let body = ''; for await (const chunk of req) body += chunk; const value = JSON.parse(body); await delay(20); conversation.push({ id: String(conversation.length), role: 'user', text: value.text }); return res.end('{"ok":true}'); }
    if (req.url === `/api/sessions/native/images/${imageId}`) { res.setHeader('Content-Type', 'image/png'); return res.end('scoped image'); }
    res.statusCode = 404; res.end('{}');
  });
  host.listen(0, '127.0.0.1'); await once(host, 'listening');
  const sandbox = { async create() { throw new Error('Must not create another agent'); }, close() {}, async health() { return { ready: true }; }, async remove() {} };
  const runtime = await startMultiplayer({ port: 0, directory, localPort: host.address().port, sandbox });
  const base = `http://localhost:${runtime.port}`;
  const { store } = runtime;
  const ash = await store.register({ username: 'ash', name: 'Ash', password: 'test password for chat', token: await readFile(store.setupFile, 'utf8') }, true);
  const mahit = await store.register({ username: 'mahit', name: 'Mahit', password: 'test password for chat', token: store.invite('Mahit').token }, false);
  const guest = await store.register({ username: 'guest', name: 'Guest', password: 'test password for chat', token: store.invite('Guest').token }, false);
  async function api(user, path, method = 'GET', body) {
    const response = await fetch(base + '/api/multiplayer' + path, { method, headers: { Origin: base, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  }
  async function socket(user, id, chat = true) {
    const ws = new WebSocket(base.replace('http', 'ws') + `/ws?sessionId=${id}${chat ? '&chat=1' : ''}`, { headers: { Origin: base, Cookie: `openui_multiplayer=${user.token}` } });
    sockets.push(ws); const messages = []; ws.on('message', data => messages.push(JSON.parse(data))); ws.on('error', () => {});
    await once(ws, 'open'); return { ws, messages };
  }
  try {
    assert.deepEqual((await api(mahit, '/sessions')).data, []);
    assert.equal((await api(mahit, '/local-sessions/native/share', 'POST', { userId: guest.user.id })).status, 403);
    assert.equal((await api(ash, '/local-sessions/native/share', 'POST', { userId: mahit.user.id })).status, 409, 'standalone gateway cannot expose a local terminal');
    const { LocalSessionChat } = await import('../dist/electron/server/services/localSessionChat.js');
    const { id } = await seedSharedChat(runtime, ash, new LocalSessionChat(host.address().port));
    assert.equal((await api(ash, `/sessions/${id}/send`, 'POST', { userId: mahit.user.id })).status, 200);
    const list = (await api(mahit, '/sessions')).data;
    assert.equal(list.length, 1); assert.equal(list[0].name, 'Fix login'); assert.equal(list[0].sourceSessionId, undefined);
    const history = (await api(mahit, `/sessions/${id}/messages`)).data;
    assert.deepEqual(history.messages, conversation); assert.equal(history.startupPrompt, undefined); assert.equal(history.canPrompt, true);
    assert.equal(history.goal.objective, goal.objective); assert.equal(history.goal.tokensUsed, 12000); assert.equal(history.goalState, 'live');
    assert.equal(history.goal.hostSecret, undefined);
    const goalUrl = `${base}/api/multiplayer/sessions/${id}/messages`, goalHeaders = { Cookie: `openui_multiplayer=${mahit.token}` };
    const firstGoal = await fetch(goalUrl, { headers: goalHeaders }), goalEtag = firstGoal.headers.get('etag');
    assert.equal((await fetch(goalUrl, { headers: { ...goalHeaders, 'If-None-Match': goalEtag } })).status, 304);
    goal = { ...goal, tokensUsed: 21000, status: 'paused' };
    const changedGoal = await fetch(goalUrl, { headers: { ...goalHeaders, 'If-None-Match': goalEtag } });
    assert.equal(changedGoal.status, 200); assert.equal((await changedGoal.json()).goal.status, 'paused');
    assert.equal((await api(guest, `/sessions/${id}/messages`)).status, 404);
    assert.equal((await api(mahit, '/sessions/secret/messages')).status, 404);
    assert.equal((await api(mahit, `/sessions/${id}/files`)).status, 404);
    assert.equal((await api(mahit, `/sessions/${id}/input`, 'POST', { text: 'raw command' })).status, 404);
    await assert.rejects(socket(mahit, id, false), /403/);
    const ashChat = await socket(ash, id), mahitChat = await socket(mahit, id);
    await until(() => mahitChat.messages.some(message => message.type === 'ready'));
    const prompt = { type: 'chat-input', requestId: 'mahit-one', data: 'Add a loading state' };
    mahitChat.ws.send(JSON.stringify(prompt)); mahitChat.ws.send(JSON.stringify(prompt));
    ashChat.ws.send(JSON.stringify({ type: 'chat-input', requestId: 'ash-one', data: 'Keep the current colors' }));
    await until(() => mahitChat.messages.some(message => message.type === 'chat-input-accepted') && ashChat.messages.some(message => message.type === 'chat-input-accepted'));
    assert.equal(conversation.length, 3, 'both prompts reach original conversation once');
    assert.ok(conversation.some(message => message.text === 'Add a loading state'));
    assert.ok(conversation.some(message => message.text === 'Keep the current colors'));
    assert.ok(!mahitChat.messages.some(message => message.type === 'output'), 'no raw terminal replay');
    assert.deepEqual((await api(ash, `/sessions/${id}/messages`)).data.messages, (await api(mahit, `/sessions/${id}/messages`)).data.messages);
    // Old stored "view" grants follow the new rule too: visible means promptable.
    store.state.grants[id].sharedWith[mahit.user.id] = 'view'; store.save();
    assert.equal((await api(mahit, `/sessions/${id}/prompt`, 'POST', { text: 'One shared permission' })).status, 200);
    // "Add to a shared chat": the exact message Pane sends when someone adds a
    // note and another chat's conversation. It reaches the same conversation
    // whole, both ways, and both people see it.
    const added = 'From Mahit: Can you look at this?\n\nContext from "Fix signup":\nUser:\nWhy is signup slow?\n\nAssistant:\nThe token check runs twice.';
    assert.equal((await api(mahit, `/sessions/${id}/prompt`, 'POST', { text: added, attachments: [] })).status, 200);
    assert.equal(conversation.at(-1).text, added);
    const fromOwner = 'From Ash: ' + 'x'.repeat(11990);
    assert.equal(fromOwner.length, 12000);
    assert.equal((await api(ash, `/sessions/${id}/prompt`, 'POST', { text: fromOwner, attachments: [] })).status, 200);
    assert.equal(conversation.at(-1).text, fromOwner);
    assert.ok((await api(ash, `/sessions/${id}/messages`)).data.messages.some(message => message.text === added));
    assert.ok((await api(mahit, `/sessions/${id}/messages`)).data.messages.some(message => message.text === fromOwner));
    // One character over the limit is refused, and a private chat cannot be reached at all.
    assert.equal((await api(mahit, `/sessions/${id}/prompt`, 'POST', { text: fromOwner + 'y', attachments: [] })).status, 400);
    assert.notEqual((await api(mahit, '/sessions/mp-not-shared/prompt', 'POST', { text: added, attachments: [] })).status, 200);
    const rawChat = await socket(mahit, id); const closed = once(rawChat.ws, 'close'); rawChat.ws.send(JSON.stringify({ type: 'input', data: '\r' })); assert.equal((await closed)[0], 1008);
    const image = await fetch(`${base}/api/multiplayer/sessions/${id}/images/${imageId}`, { headers: { Cookie: `openui_multiplayer=${mahit.token}` } }); assert.equal(image.status, 200);
    const revoked = once(mahitChat.ws, 'close');
    await api(ash, `/sessions/${id}/shares/${mahit.user.id}`, 'DELETE'); assert.equal((await revoked)[0], 1008);
    assert.equal((await api(mahit, `/sessions/${id}/prompt`, 'POST', { text: 'After revoke' })).status, 403);
    assert.equal((await api(mahit, `/sessions/${id}/messages`)).status, 404);
    assert.deepEqual((await api(mahit, '/notifications')).data, []);
    assert.ok(!requests.some(path => path.includes('secret')), 'private host session is never fetched');
    assert.equal((await api(ash, `/sessions/${id}`, 'DELETE')).status, 200);
    assert.equal(conversation.length, 6, 'unsharing never deletes original history');
  } finally { sockets.forEach(ws => ws.terminate()); await runtime.close(); await new Promise(resolve => host.close(resolve)); await rm(directory, { recursive: true, force: true }); }
});
