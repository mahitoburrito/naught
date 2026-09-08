import { seedSharedChat } from './fixtures/shared-chat.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, chmod, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { saveChatImage, readChatImage, resolveChatImages, decorateChatImages, IMAGE_PROMPT_LABEL } from '../dist/electron/server/services/chatAttachments.js';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { once } from 'node:events';
import WebSocket from 'ws';
import { execFile } from 'node:child_process';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const gate = () => { let release; const promise = new Promise(resolve => { release = resolve; }); return { promise, release }; };
async function until(check) { for (let n = 0; n < 100; n++) { if (check()) return; await delay(10); } throw new Error('Timed out waiting for test operation'); }
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'openui-privacy-review-'));
  const calls = [];
  const bridge = {
    async info(sessionId) { calls.push(['info', sessionId]); return { sessionId, name: `Chat ${sessionId}`, agent: 'codex', status: 'idle' }; },
    async messages(sessionId) { calls.push(['messages', sessionId]); return { available: true, state: 'ready', messages: [{ id: 'one', role: 'user', text: `Conversation ${sessionId}` }] }; },
    async prompt(sessionId, text, attachments) { calls.push(['prompt', sessionId, text, attachments]); },
    async image(sessionId, imageId) { calls.push(['image', sessionId, imageId]); return new Response('scoped image', { headers: { 'Content-Type': 'image/png' } }); },
    async upload(sessionId, form) { calls.push(['upload', sessionId]); return { attachment: { id: '11111111-1111-1111-1111-111111111111.png', name: 'test.png', url: 'host-only', filePath: '/private/host/path' } }; },
  };
  const sandbox = { close() {}, async health() { return { ready: true }; }, async create() { throw new Error('Privacy fixture must not start an agent'); }, async remove() { throw new Error('Privacy fixture must not remove an agent'); } };
  const runtime = await startMultiplayer({ port: 0, directory, localChat: bridge, sandbox });
  const base = `http://localhost:${runtime.port}`;
  const owner = await runtime.store.register({ username: 'ash', name: 'Ash', password: 'disposable privacy test', token: await readFile(runtime.store.setupFile, 'utf8') }, true);
  const recipient = await runtime.store.register({ username: 'mahit', name: 'Mahit', password: 'disposable privacy test', token: runtime.store.invite('Mahit').token }, false);
  const outsider = await runtime.store.register({ username: 'outsider', name: 'Outsider', password: 'disposable privacy test', token: runtime.store.invite('Outsider').token }, false);
  async function api(actor, path, method = 'GET', body, extraHeaders = {}) {
    const response = await fetch(`${base}/api/multiplayer${path}`, { method, headers: { Origin: base, Cookie: `openui_multiplayer=${actor.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...extraHeaders }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  }
  const { id } = await seedSharedChat(runtime, owner, bridge);
  const published = await api(owner, `/sessions/${id}/send`, 'POST', { userId: recipient.user.id });
  assert.equal(published.status, 200);
  return { runtime, bridge, calls, base, directory, owner, recipient, outsider, id: published.data.id, api,
    async close() { await runtime.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('outsider cannot read, prompt, upload, reshare, delete, or browse host routes; recipient images remain scoped', { timeout: 10000 }, async () => {
  const f = await fixture();
  try {
    assert.deepEqual((await f.api(f.outsider, '/sessions')).data, []);
    for (const [suffix, method, body, status] of [
      ['/messages', 'GET', undefined, 404], ['/prompt', 'POST', { text: 'Outsider prompt' }, 403],
      ['/input', 'POST', { text: 'Raw input' }, 404], ['/send', 'POST', { userId: f.owner.user.id }, 404],
      ['', 'DELETE', undefined, 404], ['/shares/' + f.outsider.user.id, 'PUT', { permission: 'prompt' }, 404],
      ['/images/11111111-1111-1111-1111-111111111111.png', 'GET', undefined, 404],
      ['/upload-image', 'POST', {}, 404],
    ]) assert.equal((await f.api(f.outsider, `/sessions/${f.id}${suffix}`, method, body)).status, status, suffix);
    assert.equal((await f.api(f.recipient, `/sessions/${f.id}/send`, 'POST', { userId: f.outsider.user.id })).status, 404);
    for (const path of ['/api/sessions', '/api/sessions/native/messages', '/api/files/read?path=/etc/passwd', '/api/multiplayer/sessions/native/messages', '/api/multiplayer/sessions/' + f.id + '/terminal']) {
      const res = await fetch(f.base + path, { headers: { Cookie: `openui_multiplayer=${f.recipient.token}` } }); assert.equal(res.status, 404, path);
    }
    const form = new FormData(); form.append('image', new Blob(['test'], { type: 'image/png' }), 'test.png');
    const image = await fetch(`${f.base}/api/multiplayer/sessions/${f.id}/upload-image`, { method: 'POST', headers: { Origin: f.base, Cookie: `openui_multiplayer=${f.recipient.token}` }, body: form });
    assert.equal(image.status, 200); const { attachment } = await image.json();
    assert.equal(attachment.filePath, ''); assert.equal(attachment.url, `/api/multiplayer/sessions/${f.id}/images/${attachment.id}`);
    assert.equal((await f.api(f.recipient, `/sessions/${f.id}/prompt`, 'POST', { text: 'Image from this chat', attachments: [attachment.id] })).status, 200);
    assert.deepEqual(f.calls.filter(call => call[0] === 'prompt').at(-1), ['prompt', 'native', 'Image from this chat', [attachment.id]]);
    assert.equal((await f.api(f.recipient, `/sessions/${f.id}/prompt`, 'POST', { text: 'Path injection', attachments: ['/etc/passwd'] })).status, 400);
    assert.equal((await f.api(f.recipient, '/notifications')).data.length, 1);
    assert.deepEqual((await f.api(f.outsider, '/notifications')).data, []);
  } finally { await f.close(); }
});

test('share revocation cancels a prompt still waiting in the queue', { timeout: 10000 }, async () => {
  const f = await fixture(), blocked = gate(); let entered = false; const submitted = [];
  f.bridge.prompt = async (_session, text) => { submitted.push(text); if (text === 'First') { entered = true; await blocked.promise; } };
  try {
    const first = f.api(f.owner, `/sessions/${f.id}/prompt`, 'POST', { text: 'First' }); await until(() => entered);
    const queued = f.api(f.recipient, `/sessions/${f.id}/prompt`, 'POST', { text: 'Must not arrive' }); await delay(50);
    assert.equal((await f.api(f.owner, `/sessions/${f.id}/shares/${f.recipient.user.id}`, 'DELETE')).status, 200);
    blocked.release(); assert.equal((await first).status, 200); assert.equal((await queued).status, 403); assert.deepEqual(submitted, ['First']);
  } finally { blocked.release(); await f.close(); }
});

test('logout cancels a prompt still waiting in the queue', { timeout: 10000 }, async () => {
  const f = await fixture(), blocked = gate(); let entered = false; const submitted = [];
  f.bridge.prompt = async (_session, text) => { submitted.push(text); if (text === 'First') { entered = true; await blocked.promise; } };
  try {
    const first = f.api(f.owner, `/sessions/${f.id}/prompt`, 'POST', { text: 'First' }); await until(() => entered);
    const queued = f.api(f.recipient, `/sessions/${f.id}/prompt`, 'POST', { text: 'Must not arrive after logout' }); await delay(50);
    assert.equal((await f.api(f.recipient, '/logout', 'POST')).status, 200);
    blocked.release(); assert.equal((await first).status, 200); const result = await queued;
    assert.ok([401, 403].includes(result.status), `Queued prompt returned ${result.status} after logout`); assert.deepEqual(submitted, ['First']);
  } finally { blocked.release(); await f.close(); }
});

test('revoked agent key cancels a prompt still waiting in the queue', { timeout: 10000 }, async () => {
  const f = await fixture(), blocked = gate(); let entered = false; const submitted = [];
  f.bridge.prompt = async (_session, text) => { submitted.push(text); if (text === 'First') { entered = true; await blocked.promise; } };
  try {
    const { token } = f.runtime.store.issueAutomation(f.recipient.user, ['control']);
    const first = f.api(f.owner, `/sessions/${f.id}/prompt`, 'POST', { text: 'First' }); await until(() => entered);
    const queued = f.api(f.recipient, `/sessions/${f.id}/prompt`, 'POST', { text: 'Must not arrive from disabled key' }, { Authorization: `Bearer ${token}` }); await delay(50);
    assert.equal((await f.api(f.recipient, '/automation', 'DELETE')).status, 200);
    blocked.release(); assert.equal((await first).status, 200); const result = await queued;
    assert.ok([401, 403].includes(result.status), `Queued agent prompt returned ${result.status} after key removal`); assert.deepEqual(submitted, ['First']);
  } finally { blocked.release(); await f.close(); }
});

test('legacy local grants never expose a title, transcript, prompt or notification', async () => {
  const f = await fixture();
  try {
    f.runtime.store.state.grants[f.id].localSessionId = 'native'; f.runtime.store.save();
    assert.equal(f.runtime.store.canAccess(f.recipient.user, f.id), false);
    assert.deepEqual((await f.api(f.recipient, '/sessions')).data, []);
    assert.deepEqual((await f.api(f.recipient, '/notifications')).data, []);
    assert.equal((await f.api(f.recipient, `/sessions/${f.id}/messages`)).status, 404);
    assert.equal((await f.api(f.recipient, `/sessions/${f.id}/prompt`, 'POST', { text: 'No host access' })).status, 403);
    assert.equal((await f.api(f.owner, `/sessions/${f.id}/send`, 'POST', { userId: f.recipient.user.id })).status, 409);
    assert.equal((await f.api(f.owner, `/sessions/${f.id}/shares/${f.recipient.user.id}`, 'PUT', { permission: 'prompt' })).status, 409);
  } finally { await f.close(); }
});

test('disabled account receives no delayed transcript', { timeout: 10000 }, async () => {
  const f = await fixture(), blocked = gate(); let entered = false;
  f.bridge.messages = async () => { entered = true; await blocked.promise; return { state: 'ready', available: true, messages: [{ id: 'private', role: 'user', text: 'Do not return after disable' }] }; };
  try {
    const pending = f.api(f.recipient, `/sessions/${f.id}/messages`); await until(() => entered);
    assert.equal((await f.api(f.owner, `/members/${f.recipient.user.id}`, 'DELETE')).status, 200); blocked.release();
    const result = await pending; assert.ok([401, 403, 404].includes(result.status), `Disabled member received transcript with ${result.status}`);
  } finally { blocked.release(); await f.close(); }
});

test('agent identity rejects readable keys and cannot send an unrelated native session', { timeout: 10000 }, async () => {
  const f = await fixture();
  try {
    const key = f.runtime.store.issueAutomation(f.owner.user, ['share']);
    const identity = join(f.directory, 'identity.json'); await writeFile(identity, JSON.stringify({ origin: f.base, token: key.token }), { mode: 0o600 });
    const env = { ...process.env, OPENUI_MULTIPLAYER_IDENTITY: identity, OPENUI_SESSION_ID: 'native', OPENUI_MULTIPLAYER_SESSION_ID: '' };
    const run = args => promisify(execFile)(process.execPath, ['bin/openui-control.js', 'multiplayer', 'openui_send_session', JSON.stringify(args)], { env });
    await assert.rejects(run({ sessionId: 'unrelated', with: 'mahit' }), /Only the current local session/);
    await assert.rejects(run({ with: 'Mahit wrong name' }), /Member not found/);
    await chmod(identity, 0o644); await assert.rejects(run({ with: 'mahit' }), /private file owned by you/);
  } finally { await f.close(); }
});


test('real attachment storage refuses another session even with the exact image ID', async () => {
  const own = `privacy-own-${randomUUID()}`, other = `privacy-other-${randomUUID()}`;
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const saved = await saveChatImage(own, new File([png], 'private.png', { type: 'image/png' }));
  try {
    assert.deepEqual(readChatImage(own, saved.id).bytes, png);
    assert.throws(() => readChatImage(other, saved.id), /ENOENT/);
    assert.throws(() => resolveChatImages(other, [saved.id]), /no longer available/);
    assert.throws(() => readChatImage(own, '../outside.png'), /not found/);
    const message = { role: 'user', text: `A file${IMAGE_PROMPT_LABEL}${saved.filePath}` };
    assert.equal(decorateChatImages(other, [message])[0].attachments, undefined);
    assert.equal(decorateChatImages(own, [message])[0].attachments[0].id, saved.id);
  } finally { await rm(dirname(saved.filePath), { recursive: true, force: true }); }
});


test('logout closes a shared chat socket and cancels its queued prompt', { timeout: 10000 }, async () => {
  const f = await fixture(), blocked = gate(); let entered = false; const submitted = []; let ws;
  f.bridge.prompt = async (_session, text) => { submitted.push(text); if (text === 'First') { entered = true; await blocked.promise; } };
  try {
    const first = f.api(f.owner, `/sessions/${f.id}/prompt`, 'POST', { text: 'First' }); await until(() => entered);
    ws = new WebSocket(`${f.base.replace('http', 'ws')}/ws?sessionId=${f.id}&chat=1`, { headers: { Origin: f.base, Cookie: `openui_multiplayer=${f.recipient.token}` } });
    ws.on('error', () => {}); await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'chat-input', requestId: 'queued-before-logout', data: 'Must not arrive after socket logout' })); await delay(50);
    const closed = once(ws, 'close'); assert.equal((await f.api(f.recipient, '/logout', 'POST')).status, 200); assert.equal((await closed)[0], 1008);
    blocked.release(); assert.equal((await first).status, 200); await delay(50);
    assert.deepEqual(submitted, ['First']);
    const reconnect = new WebSocket(`${f.base.replace('http', 'ws')}/ws?sessionId=${f.id}&chat=1`, { headers: { Origin: f.base, Cookie: `openui_multiplayer=${f.recipient.token}` } });
    reconnect.on('error', () => {}); const denied = new Promise(resolve => reconnect.on('unexpected-response', (_req, res) => { resolve(res.statusCode); reconnect.terminate(); }));
    assert.equal(await denied, 403);
  } finally { blocked.release(); ws?.terminate(); await f.close(); }
});

test('logout while an image body loads returns no image bytes', { timeout: 10000 }, async () => {
  const f = await fixture(), blocked = gate(); let entered = false;
  f.bridge.image = async () => ({ headers: new Headers({ 'Content-Type': 'image/png' }), arrayBuffer: async () => { entered = true; await blocked.promise; return new TextEncoder().encode('private-image-bytes').buffer; } });
  try {
    const pending = fetch(`${f.base}/api/multiplayer/sessions/${f.id}/images/11111111-1111-1111-1111-111111111111.png`, { headers: { Cookie: `openui_multiplayer=${f.recipient.token}` } });
    await until(() => entered); assert.equal((await f.api(f.recipient, '/logout', 'POST')).status, 200); blocked.release();
    const result = await pending; assert.ok([401, 403, 404].includes(result.status), `Logged-out user received image with ${result.status}`);
    assert.ok(!(await result.text()).includes('private-image-bytes'));
  } finally { blocked.release(); await f.close(); }
});
