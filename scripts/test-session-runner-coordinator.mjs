import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import WebSocket from 'ws';
import { MultiplayerStore, tokenHash } from '../dist/electron/server/services/multiplayerStore.js';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { SessionRunnerCoordinator } from '../dist/electron/server/services/sessionRunnerCoordinator.js';
import { captureCodexCheckpoint } from '../dist/electron/server/services/codexCheckpoint.js';

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'openui-runner-journal-'));
  const store = new MultiplayerStore(directory);
  const member = name => ({ id: randomUUID(), name, username: name.toLowerCase(), role: name === 'Ash' ? 'owner' : 'member', passwordHash: 'fixture-only', preferences: { theme: 'light', fontSize: 14, instructions: '', model: '' } });
  const ash = member('Ash'), mahit = member('Mahit'), guest = member('Guest');
  store.state.users = [ash, mahit, guest];
  const id = `mp-${randomUUID()}`, nativeId = randomUUID();
  store.grant(id, ash.id, ash.id, 'Same chat', 'codex');
  store.state.grants[id].sharedWith[mahit.id] = 'view'; store.save();
  const checkpoint = captureCodexCheckpoint(Buffer.from(JSON.stringify({ type: 'session_meta', ordinal: 0, payload: { id: nativeId, session_id: nativeId, cli_version: '0.153.4', cwd: '/workspace/ash', timestamp: '2026-09-08T12:00:00Z', history_mode: 'paginated' } }) + '\n'), nativeId);
  const calls = [], states = new Map([[id, 'active']]), generations = new Map([[id, 1]]), hooks = {};
  const makeHost = (hostId, user) => ({
    id: hostId, name: `${user.name}'s computer`, userId: user.id,
    async checkpoint(binding, moveId) { calls.push(['capture', binding.runnerId, moveId]); await hooks.capture?.(); states.set(binding.runnerId, 'frozen'); return checkpoint; },
    async stage(binding, cp, moveId) { calls.push(['stage', binding.runnerId, moveId]); assert.deepEqual(cp, checkpoint); states.set(binding.runnerId, 'staged'); await hooks.stage?.(); },
    async retire(binding, moveId) { calls.push(['retire', binding.runnerId, moveId]); await hooks.beforeRetire?.(binding); states.set(binding.runnerId, 'stopped'); await hooks.afterRetire?.(binding); },
    async restore(binding, moveId) { calls.push(['restore', binding.runnerId, moveId]); assert.equal([...states.entries()].filter(([id, state]) => id !== binding.runnerId && state === 'active').length, 0); states.set(binding.runnerId, 'active'); await hooks.restore?.(); },
    async discard(binding, moveId) { calls.push(['discard', binding.runnerId, moveId]); await hooks.discard?.(); states.set(binding.runnerId, 'stopped'); },
    async activate(binding, cp, generation, moveId) { calls.push(['activate', binding.runnerId, moveId]); assert.deepEqual(cp, checkpoint); assert.equal([...states.values()].filter(x => x === 'active' || x === 'frozen').length, 0, 'old compute positively stopped before new activation'); states.set(binding.runnerId, 'active'); generations.set(binding.runnerId, generation); await hooks.activate?.(); },
    async state(binding, generation) { await hooks.state?.(); if (states.get(binding.runnerId) === 'active' && generations.get(binding.runnerId) !== generation) return 'unknown'; return states.get(binding.runnerId) || 'stopped'; },
    async prompt(binding, text, attachments, generation) { assert.equal(states.get(binding.runnerId), 'active'); assert.equal(generations.get(binding.runnerId), generation, 'adapter rejects old generations'); calls.push(['prompt', binding.runnerId, text]); },
    async messages(binding) { return { state: 'ready', available: true, messages: [{ id: 'old-turn', role: 'user', text: 'Same native chat' }] }; },
    async image() { return new Response('scoped image', { headers: { 'Content-Type': 'image/png' } }); },
    async upload(binding) { calls.push(['upload', binding.runnerId]); return { attachment: { id: `${randomUUID()}.png`, name: 'Test' } }; },
    async pause(binding, paused, generation) { assert.equal(generations.get(binding.runnerId), generation); calls.push(['pause', binding.runnerId, paused]); },
  });
  const source = makeHost('gateway', ash), target = makeHost('mahit-local', mahit), hosts = [source, target];
  let coordinator = new SessionRunnerCoordinator(store, hosts);
  const all = [coordinator];
  t.after(async () => { await Promise.all(all.map(c => c.close())); rmSync(directory, { recursive: true, force: true }); });
  return { store, ash, mahit, guest, id, checkpoint, directory, calls, states, hooks, source, target, get coordinator() { return coordinator; },
    async reload() { await coordinator.close(); coordinator = new SessionRunnerCoordinator(new MultiplayerStore(directory), hosts); all.push(coordinator); return coordinator; },
    move(requestId = randomUUID(), authenticated = () => true) { return coordinator.move(id, mahit.id, requestId, target.id, authenticated); },
    async prompt(text = 'Continue') { return coordinator.withRunner(id, mahit.id, () => true, (host, binding, generation) => host.prompt(binding, text, [], generation)); },
  };
}

test('one public chat moves once; duplicate requests return the durable receipt, prompts use the new generation', async t => {
  const f = fixture(t), requestId = randomUUID();
  const [first, repeated] = await Promise.all([f.move(requestId), f.move(requestId)]);
  assert.deepEqual(first, repeated); assert.equal(first.generation, 2);
  assert.equal(f.calls.filter(x => x[0] === 'activate').length, 1);
  assert.equal(f.coordinator.terminalAllowed(f.id), false);
  await f.prompt();
  const newBinding = f.coordinator.binding(f.id);
  assert.equal(newBinding.sessionId, f.id, 'the local receiver can find this public chat\'s chosen project');
  assert.deepEqual(f.calls.at(-1).slice(0, 2), ['prompt', newBinding.runnerId]);
  await assert.rejects(f.target.prompt(newBinding, 'Stale', [], 1), /old generations/);
  await f.reload(); assert.deepEqual(await f.move(requestId), first);
  assert.equal(f.calls.filter(x => x[0] === 'capture').length, 1);
  assert.equal(f.coordinator.store.state.grants[f.id].name, 'Same chat');
});

test('a prompt waits behind the handoff and cannot reach the frozen source', async t => {
  const f = fixture(t), entered = deferred(), release = deferred();
  f.hooks.stage = async () => { entered.resolve(); await release.promise; };
  const moving = f.move(); await entered.promise;
  const prompt = f.prompt();
  assert.equal(f.coordinator.terminalAllowed(f.id), false);
  assert.throws(() => f.coordinator.routed(f.id), /moving/);
  assert.equal(f.calls.filter(x => x[0] === 'prompt').length, 0);
  release.resolve(); await moving; await prompt;
  assert.notEqual(f.calls.at(-1)[1], f.id);
});

test('an already-here receipt stays idempotent after later moves and pause changes', async t => {
  const f = fixture(t); await f.move();
  const requestId = randomUUID(), receipt = await f.move(requestId);
  await f.coordinator.move(f.id, f.ash.id, randomUUID(), 'gateway', () => true);
  const count = f.calls.length, binding = f.coordinator.binding(f.id);
  f.store.state.grants[f.id].paused = true; f.store.save();
  await f.reload(); assert.deepEqual(await f.move(requestId), receipt);
  assert.deepEqual(f.coordinator.binding(f.id), binding); assert.equal(f.calls.length, count);
});

test('an unfinished native turn refuses the move and leaves the existing source usable', async t => {
  const f = fixture(t);
  f.hooks.capture = async () => { throw new Error('Let the active turn finish'); };
  await assert.rejects(f.move(), /active turn finish/);
  assert.equal(f.states.get(f.id), 'active');
  assert.ok(!f.calls.some(x => x[0] === 'stage' || x[0] === 'activate'));
  await f.prompt('Continue existing turn'); assert.equal(f.calls.at(-1)[1], f.id);
});

test('unknown source retirement stays fenced across reload; retry needs positive stop confirmation', async t => {
  const f = fixture(t), requestId = randomUUID();
  f.hooks.beforeRetire = async binding => { if (binding.runnerId === f.id) throw new Error('Computer unreachable'); };
  await assert.rejects(f.move(requestId), /unreachable/);
  assert.equal(f.states.get(f.id), 'frozen'); assert.ok(!f.calls.some(x => x[0] === 'activate'));
  await f.reload(); await assert.rejects(f.coordinator.recover(f.id), /Reconnect/);
  await assert.rejects(f.prompt(), /move to finish/);
  delete f.hooks.beforeRetire;
  assert.equal((await f.move(requestId)).state, 'completed');
  assert.equal(f.calls.filter(x => x[0] === 'capture').length, 1);
});

test('lost stop and activation replies resume the saved move without repeating execution', async t => {
  const f = fixture(t), requestId = randomUUID();
  f.hooks.afterRetire = async binding => { if (binding.runnerId === f.id) throw new Error('Stop reply lost'); };
  await assert.rejects(f.move(requestId), /Stop reply lost/);
  assert.equal(f.states.get(f.id), 'stopped');
  await f.reload(); delete f.hooks.afterRetire;
  f.hooks.activate = async () => { throw new Error('Activation reply lost'); };
  await assert.rejects(f.move(requestId), /Activation reply lost/);
  await f.reload(); await f.coordinator.recover(f.id);
  assert.equal((await f.move(requestId)).state, 'completed');
  assert.equal(f.calls.filter(x => x[0] === 'activate').length, 1);
});

test('failed staging records rollback before restoring, so a lost restore reply cannot restart migration', async t => {
  const f = fixture(t), requestId = randomUUID();
  f.hooks.stage = async () => { throw new Error('No room'); };
  f.hooks.restore = async () => { throw new Error('Restore reply lost'); };
  await assert.rejects(f.move(requestId), /Restore reply lost/);
  assert.equal(JSON.parse(readFileSync(join(f.directory, 'runner-state.json'))).sessions[f.id].move.phase, 'cancelling');
  await f.reload(); delete f.hooks.restore;
  // Restoring the same source is idempotent, including an already-active source.
  f.source.restore = async binding => { f.calls.push(['restore', binding.runnerId]); f.states.set(binding.runnerId, 'active'); };
  assert.equal((await f.move(requestId)).state, 'cancelled');
  assert.equal(f.calls.filter(x => x[0] === 'stage').length, 1);
  assert.ok(!f.calls.some(x => x[0] === 'activate'));
});

test('target cleanup failure never revives the old runner until the destination is positively stopped', async t => {
  const f = fixture(t), requestId = randomUUID();
  f.hooks.stage = async () => { throw new Error('Stage failed'); };
  f.hooks.discard = async () => { throw new Error('Cleanup reply missing'); };
  await assert.rejects(f.move(requestId), /Cleanup reply/);
  assert.equal(f.states.get(f.id), 'frozen'); assert.ok(!f.calls.some(x => x[0] === 'restore'));
  await f.reload(); delete f.hooks.discard;
  assert.equal((await f.coordinator.recover(f.id)).state, 'cancelled');
});

test('cancellation while staging restores only the original runner', async t => {
  const f = fixture(t), entered = deferred(), release = deferred();
  f.hooks.stage = async () => { entered.resolve(); await release.promise; };
  const moving = f.move(); await entered.promise;
  const cancel = f.coordinator.cancel(f.id, f.ash.id); release.resolve();
  assert.equal((await moving).state, 'cancelled'); await cancel;
  assert.equal(f.states.get(f.id), 'active'); assert.ok(!f.calls.some(x => x[0] === 'activate'));
});

test('revocation during target preflight prevents activation after the source retires', async t => {
  const f = fixture(t);
  f.hooks.state = async () => { delete f.store.state.grants[f.id].sharedWith[f.mahit.id]; f.store.save(); };
  assert.equal((await f.move()).state, 'stopped');
  assert.ok(!f.calls.some(x => x[0] === 'activate'));
  assert.equal(f.states.get(f.id), 'stopped');
});

test('restart recovery stops a revoked receiving runner, even when its last activation reply was lost', async t => {
  const f = fixture(t), requestId = randomUUID();
  f.hooks.activate = async () => { throw new Error('Lost reply'); };
  await assert.rejects(f.move(requestId), /Lost reply/);
  const receiver = f.coordinator.binding(f.id);
  delete f.store.state.grants[f.id].sharedWith[f.mahit.id]; f.store.save();
  await f.reload(); assert.equal((await f.coordinator.recover(f.id)).state, 'stopped');
  assert.equal(f.states.get(receiver.runnerId), 'stopped');
  assert.ok(!f.calls.some(x => x[0] === 'restore'));
});

test('private sessions, someone else’s computer and expired sign-in never reach a runner', async t => {
  const f = fixture(t);
  await assert.rejects(f.coordinator.move(f.id, f.guest.id, randomUUID(), f.target.id, () => true), /access ended/);
  await assert.rejects(f.coordinator.move(f.id, f.mahit.id, randomUUID(), 'gateway', () => true), /own connected/);
  await assert.rejects(f.move(randomUUID(), () => false), /sign in/);
  assert.deepEqual(f.calls, []);
});

test('shutdown drains a staged move into cancellation without starting the destination', async t => {
  const f = fixture(t), entered = deferred(), release = deferred();
  f.hooks.stage = async () => { entered.resolve(); await release.promise; };
  const moving = f.move(); await entered.promise;
  const closing = f.coordinator.close(); release.resolve();
  assert.equal((await moving).state, 'cancelled'); await closing;
  assert.ok(!f.calls.some(x => x[0] === 'activate'));
  await assert.rejects(f.prompt(), /stopping/);
});

test('journal corruption fails closed and cannot route to an invented host', async t => {
  const f = fixture(t); await f.move(); await f.coordinator.close();
  const path = join(f.directory, 'runner-state.json'), data = JSON.parse(readFileSync(path));
  data.sessions[f.id].binding.hostId = 'invented-host'; writeFileSync(path, JSON.stringify(data));
  assert.throws(() => new SessionRunnerCoordinator(f.store, [f.source, f.target]), /disagrees/);
});

test('a failed durable save freezes routing until the saved intent can be recovered', async t => {
  const f = fixture(t), path = join(f.directory, 'runner-state.json'), backup = path + '.saved';
  f.hooks.capture = async () => { renameSync(path, backup); mkdirSync(path); };
  await assert.rejects(f.move(), /Could not save runner state/);
  assert.equal(f.states.get(f.id), 'frozen');
  assert.ok(!f.calls.some(x => x[0] === 'activate' || x[0] === 'restore'));
  assert.equal(f.coordinator.terminalAllowed(f.id), false);
  await assert.rejects(f.prompt(), /needs recovery/);
  rmSync(path, { recursive: true }); renameSync(backup, path);
  await f.reload(); assert.equal((await f.coordinator.recover(f.id)).state, 'cancelled');
  assert.equal(f.states.get(f.id), 'active');
});

test('real gateway routes the same shared chat after moving, closes old terminals and keeps other accounts out', { timeout: 15000 }, async t => {
  const f = fixture(t); await f.coordinator.close();
  const tokens = new Map([f.ash, f.mahit, f.guest].map(user => [user.id, randomUUID()]));
  for (const [userId, token] of tokens) f.store.state.logins[tokenHash(token)] = { userId, expiresAt: Date.now() + 60000 };
  f.store.save();
  const oldCalls = [], sockets = [];
  const sandbox = { close() {}, replay() { return ''; }, async attach(id) { oldCalls.push(['attach', id]); }, input(id, text) { oldCalls.push(['input', id, text]); }, async prompt(id, agent, text) { oldCalls.push(['prompt', id, text]); }, async messages() { return { state: 'ready', available: true, messages: [] }; }, async remove(id) { oldCalls.push(['remove', id]); } };
  const runtime = await startMultiplayer({ port: 0, directory: f.directory, sandbox, runnerHosts: [f.source, f.target] });
  const base = `http://localhost:${runtime.port}`, path = `/sessions/${f.id}`;
  async function api(user, suffix, method = 'GET', body, bearer) {
    const response = await fetch(`${base}/api/multiplayer${suffix}`, { method, headers: { Origin: base, Cookie: `openui_multiplayer=${tokens.get(user.id)}`, 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }
  async function socket(user, chat) {
    const ws = new WebSocket(`${base.replace('http', 'ws')}/ws?sessionId=${f.id}${chat ? '&chat=1' : ''}`, { headers: { Origin: base, Cookie: `openui_multiplayer=${tokens.get(user.id)}` } });
    sockets.push(ws); ws.on('error', () => {}); const messages = [];
    ws.on('message', raw => messages.push(JSON.parse(raw)));
    await once(ws, 'open'); return { ws, messages };
  }
  try {
    const status = await api(f.mahit, path + '/move'); assert.equal(status.data.canMove, true);
    assert.deepEqual(status.data.targets, [{ id: f.target.id, name: f.target.name }]);
    assert.equal((await api(f.guest, path + '/move')).status, 404);
    assert.equal((await api(f.mahit, path + '/move', 'POST', { requestId: randomUUID(), hostId: 'gateway' })).status, 403);
    assert.equal((await api(f.mahit, path + '/move', 'POST', { requestId: randomUUID(), hostId: f.target.id, url: 'http://private-host' })).status, 400);
    const readKey = runtime.store.issueAutomation(runtime.store.user(f.mahit.id), ['read', 'control']).token;
    assert.equal((await api(f.mahit, path + '/move', 'POST', { requestId: randomUUID(), hostId: f.target.id }, readKey)).status, 403, 'moving requires both create and control agent scopes');
    assert.equal((await api(f.mahit, path + '/prompt', 'POST', { text: 'Before' })).status, 200);
    assert.equal(oldCalls.at(-1)[0], 'prompt');
    const raw = await socket(f.ash, false), chat = await socket(f.mahit, true), rawClosed = once(raw.ws, 'close');
    const entered = deferred(), release = deferred();
    f.hooks.stage = async () => { entered.resolve(); await release.promise; };
    const requestId = randomUUID(), moving = api(f.mahit, path + '/move', 'POST', { requestId, hostId: f.target.id });
    await entered.promise;
    assert.equal((await rawClosed)[0], 1008);
    await assert.rejects(socket(f.ash, false), /403/);
    assert.equal((await api(f.mahit, path + '/messages')).status, 409);
    const queued = api(f.mahit, path + '/prompt', 'POST', { text: 'After' });
    release.resolve(); const moved = await moving;
    assert.equal(moved.status, 200); assert.equal((await queued).status, 200);
    const current = runtime.runners.binding(f.id);
    assert.deepEqual(f.calls.at(-1).slice(0, 2), ['prompt', current.runnerId]);
    assert.equal(oldCalls.filter(x => x[0] === 'prompt').length, 1);
    assert.equal((await api(f.mahit, path + '/move', 'POST', { requestId, hostId: f.target.id })).data.generation, 2);
    const messages = await api(f.mahit, path + '/messages');
    assert.equal(messages.data.messages[0].id, 'old-turn'); assert.equal(messages.data.canPrompt, true);
    const sessions = (await api(f.mahit, '/sessions')).data;
    assert.equal(sessions[0].id, f.id); assert.equal(sessions[0].hostName, f.target.name);
    assert.equal(sessions[0].runner.generation, 2);
    assert.ok(!JSON.stringify(sessions).includes('rollout')); assert.ok(!JSON.stringify(sessions).includes(current.runnerId));
    assert.equal((await api(f.ash, path + '/input', 'POST', { text: 'old terminal' })).status, 409);
    assert.equal((await api(f.ash, path, 'PATCH', { paused: true })).status, 200);
    assert.deepEqual(f.calls.at(-1), ['pause', current.runnerId, true]);
    assert.equal((await api(f.mahit, path + '/prompt', 'POST', { text: 'Paused' })).status, 409);
    assert.equal((await api(f.ash, path, 'PATCH', { paused: false })).status, 200);
    const form = new FormData(); form.set('image', new Blob(['test'], { type: 'image/png' }), 'test.png');
    assert.equal((await fetch(`${base}/api/multiplayer${path}/upload-image`, { method: 'POST', headers: { Origin: base, Cookie: `openui_multiplayer=${tokens.get(f.mahit.id)}` }, body: form })).status, 200);
    assert.deepEqual(f.calls.at(-1), ['upload', current.runnerId]);
    const image = await fetch(`${base}/api/multiplayer${path}/images/${randomUUID()}.png`, { headers: { Cookie: `openui_multiplayer=${tokens.get(f.mahit.id)}` } });
    assert.equal(await image.text(), 'scoped image');
    assert.ok(chat.messages.some(x => x.type === 'chat-updated'));
    const chatClosed = once(chat.ws, 'close');
    assert.equal((await api(f.ash, path + `/shares/${f.mahit.id}`, 'DELETE')).status, 200); await chatClosed;
    assert.equal((await api(f.mahit, path + '/messages')).status, 404);
    assert.equal((await api(f.mahit, path + '/prompt', 'POST', { text: 'Revoked' })).status, 403);
    assert.equal((await api(f.ash, path, 'DELETE')).status, 200);
    assert.equal(f.states.get(current.runnerId), 'stopped');
    assert.ok(!oldCalls.some(x => x[0] === 'remove'), 'delete stops the current runner, not an old public-ID container');
  } finally { sockets.forEach(ws => ws.terminate()); await runtime.close(); }
});
