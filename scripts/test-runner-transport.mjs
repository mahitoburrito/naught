import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import WebSocket from 'ws';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { captureCodexCheckpoint } from '../dist/electron/server/services/codexCheckpoint.js';
import { tokenHash } from '../dist/electron/server/services/multiplayerStore.js';
import { RunnerDeviceClient, runnerHostId } from '../dist/electron/server/services/runnerTransport.js';
import { runnerCall } from '../dist/electron/server/services/runnerWire.js';
import { DesktopConnections } from '../dist/electron/server/services/desktopConnections.js';
import { DesktopRunnerConnection } from '../dist/electron/server/services/desktopRunnerConnection.js';
import { DesktopLocalSources, agentSourceAccount } from '../dist/electron/server/services/desktopLocalSources.js';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function until(fn, label = 'condition', timeout = 6000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await delay(20); } throw new Error(`Timed out: ${label}`); }
const password = 'only disposable transport accounts';
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'openui-device-runner-'));
  const directory = join(root, 'gateway'), sandbox = { close() {}, health: async () => ({ ready: true }) };
  let runtime = await startMultiplayer({ port: 0, directory, sandbox });
  const ash = await runtime.store.register({ username: 'ash', name: 'Ash', password, token: await readFile(runtime.store.setupFile, 'utf8') }, true);
  const mahit = await runtime.store.register({ username: 'mahit', name: 'Mahit', password, token: runtime.store.invite('Mahit').token }, false);
  const stranger = await runtime.store.register({ username: 'stranger', name: 'Stranger', password, token: runtime.store.invite('Stranger').token }, false);
  const id = `mp-${randomUUID()}`, nativeId = randomUUID(), calls = [], states = new Map([[id, 'active']]), gens = new Map([[id, 1]]), hooks = {};
  runtime.store.grant(id, ash.user.id, ash.user.id, 'Only this chat', 'codex'); runtime.store.state.grants[id].sharedWith[mahit.user.id] = 'view'; runtime.store.save();
  const cp = captureCodexCheckpoint(Buffer.from(JSON.stringify({ type: 'session_meta', payload: { id: nativeId, cwd: '/workspace/source', cli_version: '0.153.4', timestamp: '2026-09-08T12:00:00Z' } }) + '\n' + JSON.stringify({ type: 'event_msg', payload: { type: 'agent_message', message: 'large native history '.repeat(20000) } }) + '\n'), nativeId);
  const image = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), imageId = `${randomUUID()}.png`;
  function host(hostId, userId) { return {
    id: hostId, userId, name: 'Chosen computer',
    async checkpoint(b, move) { calls.push(['capture', b, move]); states.set(b.runnerId, 'frozen'); return cp; },
    async stage(b, value, move) { assert.deepEqual(value, cp); calls.push(['stage', b, move]); states.set(b.runnerId, 'staged'); await hooks.stage?.(); },
    async retire(b, move) { calls.push(['retire', b, move]); states.set(b.runnerId, 'stopped'); await hooks.retire?.(); },
    async restore(b, move) { assert.equal([...states.values()].filter(s => s === 'active').length, 0); calls.push(['restore', b, move]); states.set(b.runnerId, 'active'); },
    async discard(b, move) { calls.push(['discard', b, move]); states.set(b.runnerId, 'stopped'); },
    async activate(b, value, gen, move) { assert.deepEqual(value, cp); assert.ok(![...states.values()].includes('active')); assert.ok(![...states.values()].includes('frozen')); calls.push(['activate', b, gen, move]); states.set(b.runnerId, 'active'); gens.set(b.runnerId, gen); },
    async state(b, gen) { return states.get(b.runnerId) === 'active' && gens.get(b.runnerId) !== gen ? 'unknown' : states.get(b.runnerId) || 'stopped'; },
    async prompt(b, text, images, gen, actorId) { assert.equal(gens.get(b.runnerId), gen); calls.push(['prompt', b, text, images, actorId]); await hooks.prompt?.(); },
    async messages(b) { calls.push(['messages', b]); return { state: 'ready', available: true, working: false, messages: [{ role: 'user', text: 'The same old chat' }] }; },
    async pause(b, paused, gen) { assert.equal(gens.get(b.runnerId), gen); calls.push(['pause', b, paused]); },
    async image() { return new Response(image, { headers: { 'Content-Type': 'image/png' } }); },
    async upload(b, form) { assert.deepEqual(Buffer.from(await form.get('image').arrayBuffer()), image); calls.push(['upload', b]); return { attachment: { id: imageId, name: 'test.png' } }; },
  }; }
  const source = host('gateway', ash.user.id); runtime.runners.register(source);
  const clients = [];
  const f = { root, directory, ash, mahit, stranger, id, cp, calls, states, hooks, source, host, image, imageId, clients,
    get runtime() { return runtime; }, get origin() { return `http://localhost:${runtime.port}`; },
    async api(user, path, method = 'GET', body, extra = {}) {
      return fetch(f.origin + '/api/multiplayer' + path, { method, headers: { Origin: f.origin, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json', ...extra }, body: body === undefined ? undefined : JSON.stringify(body) });
    },
    async pair(user = mahit, kind) {
      const deviceId = randomUUID(), token = `our_${randomBytes(32).toString('base64url')}`;
      const response = await f.api(user, '/runner-devices', 'POST', { id: deviceId, name: 'My own computer', tokenHash: tokenHash(token), ...(kind ? { kind } : {}) }); assert.equal(response.status, 201);
      return { ...(await response.json()), token, deviceId, host: host(runnerHostId(deviceId), user.user.id) };
    },
    async connect(pair) {
      const client = new RunnerDeviceClient({ origin: f.origin, token: pair.token, host: pair.host }); clients.push(client);
      const ready = once(client, 'connected'); client.start(); await ready; return client;
    },
    async reload() { const port = runtime.port; await runtime.close(); runtime = await startMultiplayer({ port, directory, sandbox, runnerHosts: [source] }); },
  };
  t.after(async () => { for (const client of clients) client.close(); await runtime.close(); await rm(root, { recursive: true, force: true }); });
  return f;
}

test('real outbound socket carries full checkpoint, both prompts, images and pause; reconnect keeps the same binding', { timeout: 20000 }, async t => {
  const f = await fixture(t), pair = await f.pair(), client = await f.connect(pair);
  const requestId = randomUUID(), move = await f.api(f.mahit, `/sessions/${f.id}/move`, 'POST', { requestId, hostId: pair.hostId });
  assert.equal(move.status, 200, await move.clone().text()); assert.equal((await move.json()).generation, 2);
  assert.equal(f.calls.filter(c => c[0] === 'activate').length, 1);
  for (const user of [f.ash, f.mahit]) {
    assert.equal((await f.api(user, `/sessions/${f.id}/prompt`, 'POST', { text: `${user.user.name} continues`, actorId: f.stranger.user.id })).status, 200);
    assert.equal(f.calls.filter(call => call[0] === 'prompt').at(-1)[4], user.user.id, 'sender comes from authentication, never the request body');
  }
  assert.equal((await f.api(f.stranger, `/sessions/${f.id}/messages`)).status, 404);
  assert.equal((await (await f.api(f.mahit, `/sessions/${f.id}/messages`)).json()).messages[0].text, 'The same old chat');
  const { host, binding, generation } = f.runtime.runners.routed(f.id);
  assert.equal(binding.sessionId, f.id, 'the public chat identity survives the device transport');
  await host.pause(binding, true, generation); await host.pause(binding, false, generation);
  const form = new FormData(); form.set('image', new Blob([f.image], { type: 'image/png' }), 'test.png');
  assert.equal((await host.upload(binding, form)).attachment.id, f.imageId);
  assert.deepEqual(Buffer.from(await (await host.image(binding, f.imageId)).arrayBuffer()), f.image);
  await f.reload(); await until(() => f.runtime.runnerTransport.online(pair.deviceId), 'automatic reconnect');
  assert.deepEqual(f.runtime.runners.binding(f.id), binding);
  assert.equal((await f.api(f.ash, `/sessions/${f.id}/prompt`, 'POST', { text: 'After reconnect' })).status, 200);
  assert.equal((await f.api(f.mahit, `/sessions/${f.id}/move`, 'POST', { requestId, hostId: pair.hostId })).status, 200);
  assert.equal(f.calls.filter(c => c[0] === 'activate').length, 1, 'reconnection did not start a second agent');
  const returned = await f.api(f.ash, `/sessions/${f.id}/move`, 'POST', { requestId: randomUUID(), hostId: 'gateway' });
  assert.equal(returned.status, 200, await returned.clone().text()); assert.equal((await returned.json()).generation, 3, 'same checkpoint travels back from the remote source');
  client.close();
});

async function deniedSocket(f, headers, query = '') {
  const ws = new WebSocket(f.origin.replace('http:', 'ws:') + '/ws/runner-device' + query, { headers }); ws.on('error', () => {});
  const status = await new Promise(resolve => { ws.once('unexpected-response', (_, response) => { response.resume(); resolve(response.statusCode); ws.terminate(); }); ws.once('open', () => { resolve(101); ws.terminate(); }); });
  assert.equal(status, 403);
}
test('device identity is private, account-bound and revocable; keys cannot read chats or send unsolicited commands', { timeout: 15000 }, async t => {
  const f = await fixture(t), pair = await f.pair();
  await deniedSocket(f, { Origin: f.origin, Cookie: `openui_multiplayer=${f.mahit.token}` });
  await deniedSocket(f, { Origin: 'https://wrong.test', Authorization: `Bearer ${pair.token}` });
  await deniedSocket(f, { Origin: f.origin, Authorization: `Bearer ${pair.token}` }, '?hostId=gateway');
  await deniedSocket(f, { Origin: f.origin, Authorization: 'Bearer ous_' + 'a'.repeat(43) });
  assert.equal((await f.api(f.mahit, '/sessions', 'GET', undefined, { Authorization: `Bearer ${pair.token}` })).status, 401);
  const takeover = await f.api(f.ash, '/runner-devices', 'POST', { id: pair.id, name: 'Stolen', tokenHash: tokenHash(pair.token) }); assert.equal(takeover.status, 409);
  assert.equal((await f.api(f.ash, `/runner-devices/${pair.id}`, 'DELETE')).status, 404);
  const ws = new WebSocket(f.origin.replace('http:', 'ws:') + '/ws/runner-device', { headers: { Origin: f.origin, Authorization: `Bearer ${pair.token}` } }); ws.on('error', () => {});
  await once(ws, 'message');
  await deniedSocket(f, { Origin: f.origin, Authorization: `Bearer ${pair.token}` });
  const closed = once(ws, 'close'); ws.send(JSON.stringify({ type: 'call', id: randomUUID(), method: 'prompt', args: [{ hostId: 'gateway', runnerId: f.id }, 'unauthorized', [], 1] })); await closed;
  assert.equal(f.calls.length, 0);
  const client = await f.connect(pair);
  assert.equal((await f.api(f.mahit, `/runner-devices/${pair.id}`, 'DELETE')).status, 200);
  await until(() => !f.runtime.runnerTransport.online(pair.id), 'revocation'); client.close();
  await f.reload();
  await deniedSocket(f, { Origin: f.origin, Authorization: `Bearer ${pair.token}` });
  assert.equal((await f.api(f.mahit, '/runner-devices', 'POST', { id: pair.id, name: 'Revived', tokenHash: tokenHash(pair.token) })).status, 409);
  const saved = await readFile(join(f.directory, 'runner-devices.json'), 'utf8'); assert.ok(!saved.includes(pair.token));
  assert.equal((await stat(join(f.directory, 'runner-devices.json'))).mode & 0o777, 0o600);
});

test('lost stage reply leaves the source frozen until the receiving computer confirms discard', { timeout: 20000 }, async t => {
  const f = await fixture(t), pair = await f.pair(), client = await f.connect(pair), entered = deferred(), release = deferred();
  f.hooks.stage = async () => { entered.resolve(); await release.promise; };
  const requestId = randomUUID();
  const moving = f.api(f.mahit, `/sessions/${f.id}/move`, 'POST', { requestId, hostId: pair.hostId });
  await entered.promise; client.close();
  assert.equal((await moving).status, 503); assert.equal(f.states.get(f.id), 'frozen');
  assert.equal(f.calls.filter(c => c[0] === 'activate').length, 0);
  release.resolve(); await f.connect(pair);
  const resumed = await f.api(f.mahit, `/sessions/${f.id}/move`, 'POST', { requestId, hostId: pair.hostId });
  assert.equal(resumed.status, 200, await resumed.clone().text()); assert.equal((await resumed.json()).state, 'cancelled');
  assert.equal(f.states.get(f.id), 'active'); assert.equal(f.calls.filter(c => c[0] === 'activate').length, 0);
  assert.deepEqual(f.calls.slice(-2).map(c => c[0]), ['discard', 'restore']);
});

test('a lost remote stop reply cannot activate the next computer until the same stop is confirmed', { timeout: 20000 }, async t => {
  const f = await fixture(t), pair = await f.pair(), client = await f.connect(pair);
  assert.equal((await f.api(f.mahit, `/sessions/${f.id}/move`, 'POST', { requestId: randomUUID(), hostId: pair.hostId })).status, 200);
  const entered = deferred(), release = deferred(); f.hooks.retire = async () => { entered.resolve(); await release.promise; };
  const requestId = randomUUID(), returning = f.api(f.ash, `/sessions/${f.id}/move`, 'POST', { requestId, hostId: 'gateway' });
  await entered.promise; client.close(); assert.equal((await returning).status, 503);
  assert.equal(f.calls.filter(c => c[0] === 'activate').length, 1, 'no replacement agent on a lost reply');
  assert.equal(f.runtime.runners.summary(f.id).state, 'moving');
  release.resolve(); await f.connect(pair);
  const retry = await f.api(f.ash, `/sessions/${f.id}/move`, 'POST', { requestId, hostId: 'gateway' });
  assert.equal(retry.status, 200, await retry.clone().text()); assert.equal((await retry.json()).generation, 3);
  const stops = f.calls.filter(c => c[0] === 'retire' && c[1].hostId === pair.hostId);
  assert.equal(stops.length, 2); assert.equal(stops[0][2], stops[1][2], 'same durable stop operation on retry');
  assert.equal(f.calls.filter(c => c[0] === 'activate').length, 2);
});

test('a lost prompt reply is reported and never automatically replayed after reconnect', { timeout: 15000 }, async t => {
  const f = await fixture(t), pair = await f.pair(), client = await f.connect(pair);
  assert.equal((await f.api(f.mahit, `/sessions/${f.id}/move`, 'POST', { requestId: randomUUID(), hostId: pair.hostId })).status, 200);
  const entered = deferred(), release = deferred(); f.hooks.prompt = async () => { entered.resolve(); await release.promise; };
  const prompting = f.api(f.mahit, `/sessions/${f.id}/prompt`, 'POST', { text: 'Only once' });
  await entered.promise; client.close(); assert.equal((await prompting).status, 503);
  release.resolve(); await f.connect(pair);
  assert.equal((await f.api(f.mahit, `/sessions/${f.id}/messages`)).status, 200);
  assert.equal(f.calls.filter(c => c[0] === 'prompt').length, 1, 'reconnect neither repeats the prompt nor recreates its agent');
});

test('signed-in personal desktop pairs without another login; account changes close the old link and keep private keys separate', { timeout: 20000 }, async t => {
  const f = await fixture(t), connections = new DesktopConnections(join(f.root, 'connections')), runnerDirectory = join(f.root, 'runner-keys'), made = [];
  connections.open({ origin: f.origin });
  const link = new DesktopRunnerConnection({ connections, directory: runnerDirectory, name: 'My desktop', createHost: identity => { made.push(identity); return f.host(identity.id, identity.userId); } });
  t.after(() => link.close());
  const login = user => connections.forward('/api/multiplayer/login', 'POST', new Headers({ 'Content-Type': 'application/json' }), new TextEncoder().encode(JSON.stringify({ username: user.user.username, password })).buffer);
  assert.equal((await login(f.mahit)).status, 200); await until(() => link.snapshot().state === 'connected', 'desktop runner sign-in');
  const first = (await (await f.api(f.mahit, '/runner-devices')).json()).devices[0]; assert.equal(first.online, true);
  connections.open({ origin: f.origin, item: f.id });
  assert.equal(link.snapshot().state, 'connected', 'opening another shared chat keeps the active runner connection');
  assert.equal((await login(f.ash)).status, 200); await until(() => link.snapshot().state === 'connected' && made.length === 2, 'account switch');
  assert.equal(f.runtime.runnerTransport.online(first.id), false);
  assert.equal((await login(f.mahit)).status, 200); await until(() => f.runtime.runnerTransport.online(first.id), 'original account reconnect');
  assert.equal(made.length, 2, 'same journal adapter reused on re-login');
  const files = await readdir(runnerDirectory); assert.equal(files.length, 2);
  for (const dir of files) assert.equal((await stat(join(runnerDirectory, dir, 'identity.json'))).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(link.snapshot()).includes('our_')); assert.ok(!JSON.stringify(connections.snapshot()).includes('our_'));
  connections.select(null); await until(() => !f.runtime.runnerTransport.online(first.id));
  assert.equal(link.snapshot().state, 'disconnected');
});

test('the desktop protocol rejects generic processes, paths, wrong hosts, stale shapes and oversized prompts', () => {
  const hostId = runnerHostId(randomUUID()), binding = { hostId, runnerId: `mp-${randomUUID()}` };
  const call = (method, args) => ({ type: 'call', id: randomUUID(), method, args });
  assert.doesNotThrow(() => runnerCall(call('state', [{ ...binding, sessionId: `mp-${randomUUID()}` }, 1]), hostId));
  assert.doesNotThrow(() => runnerCall(call('prompt', [binding, 'Send this', [], 2, randomUUID()]), hostId));
  for (const actor of [null, 'another user', { id: randomUUID() }]) assert.throws(() => runnerCall(call('prompt', [binding, 'Send this', [], 2, actor]), hostId));
  for (const extra of [{ sessionId: '../project' }, { sessionId: `mp-${randomUUID()}`, path: '/Users/private' }]) assert.throws(() => runnerCall(call('state', [{ ...binding, ...extra }, 1]), hostId));
  for (const value of [call('process/spawn', [binding, 'cat /private']), call('image', [binding, '../../private']), call('prompt', [{ ...binding, hostId: 'gateway' }, 'Hello', [], 1]), call('prompt', [binding, 'x'.repeat(65000), [], 1]), call('prompt', [binding, 'Hi', [], 0]), { ...call('state', [binding, 1]), url: 'https://remote.test' }, call('stage', [binding, { rollout: 'fake' }, randomUUID()])]) assert.throws(() => runnerCall(value, hostId));
});

test('a desktop retries an unavailable local runner at startup without another click or login', { timeout: 10000 }, async t => {
  const f = await fixture(t), connections = new DesktopConnections(join(f.root, 'retry-connections'));
  connections.open({ origin: f.origin });
  assert.equal((await connections.forward('/api/multiplayer/login', 'POST', new Headers({ 'Content-Type': 'application/json' }), Buffer.from(JSON.stringify({ username: 'mahit', password })))).status, 200);
  let starts = 0;
  const link = new DesktopRunnerConnection({ connections, directory: join(f.root, 'retry-runner'), name: 'Local retry', createHost: identity => { if (++starts === 1) throw new Error('Fixture local runner not ready'); return f.host(identity.id, identity.userId); } });
  t.after(() => link.close());
  await until(() => link.snapshot().state === 'connected', 'startup retry', 8000);
  assert.equal(starts, 2); assert.equal(link.currentHost().userId, f.mahit.user.id);
});

test('a member publishes an original source privately, then both people use its protected runner after reconnect', { timeout: 20000 }, async t => {
  const f = await fixture(t), source = await f.pair(f.mahit, 'source'), target = await f.pair();
  await f.connect(source); await f.connect(target);
  const id = `mp-${randomUUID()}`, input = { id, hostId: source.hostId, sourceSessionId: 'same-raw-local-id', name: 'Mahit original', userId: f.ash.user.id };
  f.states.delete(f.id); f.states.set(id, 'active');
  assert.equal((await f.api(f.ash, '/source-sessions', 'POST', input)).status, 403, 'another user cannot publish a source');
  assert.equal((await f.api(f.mahit, '/source-sessions', 'POST', { ...input, hostId: target.hostId })).status, 403, 'a receiving runner is not an original source');
  const sent = await f.api(f.mahit, '/source-sessions', 'POST', input); assert.equal(sent.status, 202, await sent.clone().text());
  assert.equal(f.runtime.store.canAccess(f.ash.user, id), false); assert.deepEqual(f.runtime.store.notifications(f.ash.user), []);
  assert.equal((await f.api(f.ash, `/sessions/${id}/messages`)).status, 404);
  assert.equal((await f.api(f.mahit, '/source-sessions', 'POST', { ...input, id: `mp-${randomUUID()}` })).status, 409);
  const status = await (await f.api(f.mahit, `/sessions/${id}/move`)).json();
  assert.equal(status.localSource, true); assert.equal(status.canMove, true);
  assert.ok(status.targets.every(host => host.id !== source.hostId));
  assert.equal((await f.api(f.mahit, '/runner-devices', 'POST', { id: source.id, name: 'Switched', tokenHash: tokenHash(source.token) })).status, 409, 'source kind is immutable');
  const moved = await f.api(f.mahit, `/sessions/${id}/move`, 'POST', { requestId: randomUUID(), hostId: target.hostId });
  assert.equal(moved.status, 200, await moved.clone().text());
  assert.equal(f.runtime.store.canAccess(f.ash.user, id), true); assert.equal(f.runtime.store.notifications(f.ash.user).length, 1);
  for (const user of [f.ash, f.mahit]) assert.equal((await f.api(user, `/sessions/${id}/prompt`, 'POST', { text: 'Continue this same chat' })).status, 200);
  await f.reload(); await until(() => f.runtime.runnerTransport.online(target.id));
  assert.equal((await f.api(f.ash, `/sessions/${id}/prompt`, 'POST', { text: 'Still connected' })).status, 200);
  assert.equal(f.runtime.store.notifications(f.ash.user).length, 1, 'reconnect does not resend an invite');
  assert.equal(JSON.parse(await readFile(join(f.directory, 'runner-devices.json'), 'utf8')).devices.find(device => device.id === source.id).kind, 'source');
  assert.ok(f.runtime.runners.status(id, f.mahit.user.id).targets.every(host => host.id !== source.hostId));
});

test('a remote source without its saved coordinator binding cannot fall back to gateway files', { timeout: 10000 }, async t => {
  const f = await fixture(t), id = `mp-${randomUUID()}`;
  f.runtime.store.state.grants[id] = { userId: f.mahit.user.id, createdBy: f.mahit.user.id, createdAt: Date.now(), name: 'Incomplete source', agent: 'codex', localSessionId: 'native', sourceSessionId: 'native', sourceHostId: `device-${randomUUID()}`, sharedWith: {} }; f.runtime.store.save();
  const listed = await f.api(f.mahit, '/sessions'); assert.equal(listed.status, 200);
  assert.ok((await listed.json()).some(row => row.id === id && row.name === 'Incomplete source'));
  for (const suffix of ['messages', `images/${f.imageId}`]) assert.equal((await f.api(f.mahit, `/sessions/${id}/${suffix}`)).status, 409);
  assert.equal((await f.api(f.mahit, `/sessions/${id}/prompt`, 'POST', { text: 'Never on gateway' })).status, 409);
  assert.equal(f.calls.length, 0);
});

test('personal source mappings survive reconnect and agent sharing uses only the caller key', { timeout: 20000 }, async t => {
  const f = await fixture(t), connections = new DesktopConnections(join(f.root, 'source-connections'));
  connections.open({ origin: f.origin });
  assert.equal((await connections.forward('/api/multiplayer/login', 'POST', new Headers({ 'Content-Type': 'application/json' }), Buffer.from(JSON.stringify({ username: 'mahit', password })))).status, 200);
  let reads = 0;
  const options = { connections, directory: join(f.root, 'personal-sources'), name: 'Mahit sources', chat: {
    info: async id => { reads++; return { sessionId: id, name: 'Local idea', agent: 'codex', status: 'idle' }; },
    messages: async () => ({ messages: [{ role: 'user', text: 'Only this local chat' }], working: false }),
  }, access: { terminal: () => ({ pid: 999999 }), drain: async () => {} } };
  let publisher = new DesktopLocalSources(options); t.after(() => publisher.close());
  const wrong = f.runtime.store.issueAutomation(f.ash.user, ['read', 'share']);
  await assert.rejects(publisher.share('local-native', { userId: f.ash.user.id }, agentSourceAccount(f.origin, `Bearer ${wrong.token}`)), /own connected desktop/);
  assert.equal(reads, 0, 'wrong account rejected before local lookup');
  const own = f.runtime.store.issueAutomation(f.mahit.user, ['read', 'share']);
  const ownAccount = agentSourceAccount(f.origin, `Bearer ${own.token}`);
  const sent = await publisher.share('local-native', { userId: f.ash.user.id }, ownAccount);
  assert.equal(sent.needsLocalSetup, true); assert.equal(reads, 1);
  assert.equal(f.runtime.store.canAccess(f.ash.user, sent.id), false);
  assert.match(JSON.stringify(await (await f.api(f.mahit, `/sessions/${sent.id}/messages`)).json()), /Only this local chat/);
  const binding = f.runtime.runners.binding(sent.id); publisher.close();
  await until(() => !f.runtime.runnerTransport.online(binding.hostId.slice(7)));
  publisher = new DesktopLocalSources(options);
  const retry = await publisher.share('local-native', { userId: f.ash.user.id }, ownAccount);
  assert.equal(retry.id, sent.id); assert.equal(reads, 1, 'saved source ID reused');
  const revokedBetweenSteps = { origin: f.origin, request: async (...args) => { const result = await ownAccount.request(...args); if (args[0] === '/source-session-intents') f.runtime.store.revokeAutomation(f.mahit.user.id); return result; } };
  await assert.rejects(publisher.share('another-local', { userId: f.ash.user.id }, revokedBetweenSteps), /sign in/);
  assert.equal(Object.values(f.runtime.store.state.grants).some(grant => grant.sourceSessionId === 'another-local'), false, 'saved desktop cookie cannot rescue a revoked agent action');
});

test('private local Codex and Claude chats follow their own login without inviting peers or changing share state', { timeout: 20000 }, async t => {
  const f = await fixture(t), connections = new DesktopConnections(join(f.root, 'private-connections'));
  connections.open({ origin: f.origin });
  await connections.forward('/api/multiplayer/login', 'POST', new Headers({ 'Content-Type': 'application/json' }), Buffer.from(JSON.stringify({ username: 'mahit', password })));
  const originals = [{ sessionId: 'own-codex', name: 'My private notes', agent: 'codex', status: 'idle' }, { sessionId: 'own-claude', name: 'My private Claude', agent: 'claude', status: 'idle' }], prompts = [];
  const options = { connections, directory: join(f.root, 'private-sources'), name: 'My desktop', enumerate: () => originals, access: { terminal: () => ({ pid: 999999 }), drain: async () => {} }, chat: {
    info: async id => originals.find(row => row.sessionId === id), messages: async id => ({ messages: [{ role: 'user', text: id + ' private history' }], working: false }), prompt: async (id, text) => { prompts.push([id, text]); },
  } };
  let sources = new DesktopLocalSources(options); t.after(() => sources.close());
  const privateChats = () => Object.entries(f.runtime.store.state.grants).filter(([, grant]) => grant.localMirror);
  await until(() => privateChats().length === 2, 'automatic private chats');
  const [id] = privateChats().find(([, grant]) => grant.agent === 'codex');
  assert.equal((await (await f.api(f.mahit, '/sessions')).json()).find(row => row.id === id).status, 'idle', 'a connected private source can accept phone prompts');
  for (const [chatId, grant] of privateChats()) {
    assert.equal(grant.userId, f.mahit.user.id); assert.deepEqual(grant.sharedWith, {}); assert.equal(grant.pendingShares, undefined);
    assert.equal(f.runtime.store.canAccess(f.ash.user, chatId), false);
    assert.equal((await f.api(f.ash, `/sessions/${chatId}/messages`)).status, 404);
    const read = await f.api(f.mahit, `/sessions/${chatId}/messages`); assert.equal(read.status, 200); assert.match(JSON.stringify(await read.json()), /private history/);
    assert.equal((await f.api(f.mahit, `/sessions/${chatId}/prompt`, 'POST', { text: 'From my phone' })).status, 200);
  }
  assert.equal(prompts.length, 2); assert.deepEqual(f.runtime.store.notifications(f.ash.user), []);
  const agent = f.runtime.store.issueAutomation(f.mahit.user, ['read', 'share']);
  assert.equal((await f.api(f.mahit, '/source-sessions/private', 'POST', {}, { Authorization: `Bearer ${agent.token}` })).status, 403, 'agent share permission cannot enumerate native chats');
  f.runtime.store.state.publicOrigin = 'https://phone.example'; f.runtime.store.save();
  const phone = await f.api(f.mahit, '/phone-link', 'POST', { sessionId: id }); assert.equal(phone.status, 200);
  const link = await phone.json(); assert.equal(link.url, `https://phone.example/multiplayer#session=${id}`); assert.match(link.qr, /^data:image\/png;base64,/); assert.equal(link.temporary, false);
  assert.equal((await f.api(f.ash, '/phone-link', 'POST', { sessionId: id })).status, 404);
  assert.equal(link.url.includes(f.mahit.token), false);
  originals[0].name = 'Renamed private notes'; await sources.syncPrivate(); assert.equal(f.runtime.store.state.grants[id].name, originals[0].name);
  await sources.share('own-codex', { userId: f.ash.user.id });
  assert.equal(f.runtime.store.state.grants[id].localMirror, undefined); assert.ok(f.runtime.store.state.grants[id].pendingShares); assert.equal(f.runtime.store.canAccess(f.ash.user, id), false);
  sources.close(); await until(() => !f.runtime.runnerTransport.online(f.runtime.runners.binding(id).hostId.slice(7)));
  assert.equal((await (await f.api(f.mahit, '/sessions')).json()).find(row => row.id === id).status, 'disconnected');
  sources = new DesktopLocalSources(options);
  await until(() => f.runtime.runnerTransport.online(f.runtime.runners.binding(id).hostId.slice(7)));
  await sources.syncPrivate();
  assert.equal((await (await f.api(f.mahit, '/sessions')).json()).find(row => row.id === id).status, 'idle', 'reconnecting enables the same chat');
  assert.equal(f.runtime.store.state.grants[id].localMirror, undefined, 'reconnect cannot turn explicit sharing back into a hidden mirror');
  assert.equal(Object.values(f.runtime.store.state.grants).filter(grant => grant.sourceSessionId === 'own-codex').length, 1);
});
