import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DesktopConnections } from '../dist/electron/server/services/desktopConnections.js';
import { DesktopLocalRunners } from '../dist/electron/server/services/desktopLocalRunners.js';
import { NativeCodexLogin } from '../dist/electron/server/services/nativeCodexLogin.js';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
import { NativeFileSync } from '../dist/electron/server/services/nativeFileSync.js';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { SeedRPC, offline } from './fixtures/native-sign-in.mjs';

const exec = promisify(execFile), password = 'only disposable local runner accounts';
const docker = async args => (await exec('docker', args, { timeout: 20000, maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
const run = (id, args) => docker(['exec', '--user=1000:1000', id, ...args]);
const prefs = { theme: 'light', fontSize: 14, instructions: 'Only this selected test project', model: '' };
const provider = { id: 'own_fixture', requiresOpenaiAuth: true, settings: { name: 'Only an offline model', base_url: 'http://127.0.0.1:48100/v1', wire_api: 'responses', requires_openai_auth: true } };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label, timeout = 90000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await delay(100); } throw new Error(label); }
const installFakeLogin = (id, value) => run(id, ['node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:process.argv[1]}),{mode:384});", value]);

async function fixture(t, native = false, nativeSync) {
  const root = await mkdtemp(join(tmpdir(), 'openui-run-here-')), sandbox = new MultiplayerSandbox(), ids = new Set(), controllers = [];
  const gateway = await startMultiplayer({ port: 0, directory: join(root, 'gateway'), sandbox, nativeRunners: native, nativeSync });
  const origin = `http://localhost:${gateway.port}`;
  const ash = await gateway.store.register({ username: 'ash', name: 'Ash', password, token: await readFile(gateway.store.setupFile, 'utf8') }, true);
  const mahit = await gateway.store.register({ username: 'mahit', name: 'Mahit', password, token: gateway.store.invite('Mahit').token }, false);
  const stranger = await gateway.store.register({ username: 'stranger', name: 'Stranger', password, token: gateway.store.invite('Stranger').token }, false);
  const sessionId = `mp-${randomUUID()}`; ids.add(sessionId);
  gateway.store.grant(sessionId, ash.user.id, ash.user.id, 'Same ongoing chat', 'codex'); gateway.store.state.grants[sessionId].sharedWith[mahit.user.id] = 'view'; gateway.store.save();
  const api = async (account, path, method = 'GET', body) => {
    const response = await fetch(origin + '/api/multiplayer' + path, { method, headers: { Origin: origin, Cookie: `openui_multiplayer=${account.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const desktop = async (account, extra = {}) => {
    const name = account.user.username, connections = new DesktopConnections(join(root, name, 'connections'));
    connections.open({ origin, item: sessionId });
    assert.equal((await connections.forward('/api/multiplayer/login', 'POST', new Headers({ 'Content-Type': 'application/json' }), Buffer.from(JSON.stringify({ username: name, password })))).status, 200);
    const project = join(root, name, 'My chosen project'); await mkdir(project); await writeFile(join(project, 'plan.md'), `Only ${name}'s project`);
    let picks = 0, logins = 0;
    const states = [], input = { sessionId, accountId: account.user.id };
    const controller = new DesktopLocalRunners({ connections, directory: join(root, name, 'runners'), name: `${name}'s computer`, sandbox, provider,
      chooseFolder: async () => { picks++; return project; }, openBrowser: async () => { throw new Error('A fixture must never open a real login'); },
      createLogin: async ({ containerId, proxyIP, runnerId }) => { logins++; ids.add(runnerId); await installFakeLogin(runnerId, `${name}-fake-login`); await docker(['exec', '--user=0', runnerId, 'iptables', '-I', 'OUTPUT', '1', '!', '-o', 'lo', '-j', 'DROP']); return new NativeCodexLogin({ containerId, proxyIP }); },
      afterCreateWorkspace: async id => { ids.add(id); await offline(id, `${name} continued the same chat.`, true); }, ...extra,
    });
    controllers.push(controller); controller.on('change', state => states.push(state));
    return { controller, input, connections, states, project, picks: () => picks, logins: () => logins };
  };
  t.after(async () => { await Promise.allSettled(controllers.map(c => c.close())); await gateway.close(); for (const id of ids) await sandbox.remove(id); await rm(root, { recursive: true, force: true }); });
  return { root, gateway, sandbox, ash, mahit, stranger, sessionId, origin, ids, api, desktop };
}
async function complete(desktop) {
  desktop.controller.start(desktop.input);
  await until(() => { const state = desktop.controller.snapshot(desktop.input); if (state?.phase === 'error') throw new Error(state.message); return state?.phase === 'ready'; }, 'Run here did not finish');
}

test('native Run here keeps the same chat, uses each chosen project/login, and remembers them on a return move', { timeout: 240000 }, async t => {
  const f = await fixture(t, true); let seed;
  try {
    await f.sandbox.create(f.sessionId, prefs); await installFakeLogin(f.sessionId, 'gateway-only-fake-login');
    await offline(f.sessionId, 'The original answer from Ash.');
    seed = new SeedRPC(f.sessionId); await seed.initialize();
    const started = await seed.request('thread/start', { cwd: '/workspace', modelProvider: provider.id, config: { [`model_providers.${provider.id}`]: provider.settings }, sandbox: 'workspace-write', approvalPolicy: 'never' });
    const turn = await seed.request('turn/start', { threadId: started.thread.id, input: [{ type: 'text', text: 'Remember our original idea.' }] });
    await until(() => seed.events.some(e => e.method === 'turn/completed' && e.params.turn.id === turn.turn.id), 'Original native turn did not finish');
    await seed.close(); seed = undefined;
    const mahit = await f.desktop(f.mahit), ash = await f.desktop(f.ash);
    await complete(mahit);
    assert.equal(await f.sandbox.inspectRunner(f.sessionId), null);
    const first = f.gateway.runners.binding(f.sessionId);
    assert.equal(await run(first.runnerId, ['cat', '/home/node/.codex/auth.json']), '{"OPENAI_API_KEY":"mahit-fake-login"}');
    assert.equal((await f.api(f.mahit, `/sessions/${f.sessionId}/prompt`, 'POST', { text: 'Continue in my project.' })).status, 200);
    await until(async () => { const m = (await f.api(f.ash, `/sessions/${f.sessionId}/messages`)).data; return !m.working && m.messages?.some(x => x.text?.includes('mahit continued')); }, 'Local prompt did not finish');
    assert.match(await readFile(join(mahit.project, 'plan.md'), 'utf8'), /saved in my own project/);
    const requests = await run(first.runnerId, ['cat', '/tmp/requests.jsonl']);
    assert.ok(requests.includes('Remember our original idea.') && requests.includes('The original answer from Ash.'));
    assert.equal((await f.api(f.stranger, `/sessions/${f.sessionId}/messages`)).status, 404);
    const journal = JSON.parse(await readFile(join(f.root, 'gateway', 'runner-state.json'), 'utf8'));
    assert.equal(journal.sessions[f.sessionId].generation, 2);
    await complete(ash); assert.equal((await f.api(f.ash, `/sessions/${f.sessionId}/move`)).data.generation, 3);
    await until(() => mahit.states.at(-1)?.phase === 'ready', 'First local cleanup');
    await complete(mahit); assert.equal((await f.api(f.mahit, `/sessions/${f.sessionId}/move`)).data.generation, 4);
    assert.equal(mahit.picks(), 1); assert.equal(mahit.logins(), 1); assert.equal(ash.picks(), 1); assert.equal(ash.logins(), 1);
    assert.ok(!JSON.stringify(mahit.states).includes('fake-login'));
    const last = f.gateway.runners.binding(f.sessionId), record = JSON.parse(await run(last.runnerId, ['cat', '/home/node/.openui-codex-runner.json']));
    assert.equal(record.nativeId, started.thread.id, 'every move keeps the real native thread identity');
    assert.equal(await run(last.runnerId, ['cat', '/home/node/.codex/auth.json']), '{"OPENAI_API_KEY":"mahit-fake-login"}');
    assert.ok(!(await f.api(f.ash, `/sessions/${f.sessionId}/move`)).data.targets.some(h => h.id === 'gateway'), 'source-only gateway cannot receive an unconfigured local workspace');
  } finally { await seed?.close(); }
});

test('local cookie adoption checks account, local origin, and native selection before saving', async t => {
  const f = await fixture(t), connection = new DesktopConnections(join(f.root, 'local-adoption'));
  const input = { origin: f.origin, item: f.sessionId, accountId: f.mahit.user.id, cookie: `openui_multiplayer=${f.mahit.token}`, expiresAt: Date.now() + 60000 };
  await assert.rejects(connection.adoptLocal({ ...input, accountId: f.ash.user.id }, async () => true), /sign-in changed/);
  await assert.rejects(connection.adoptLocal({ ...input, origin: 'https://wrong.example' }, async () => true), /current local/);
  await assert.rejects(connection.adoptLocal(input, async () => false), /sign-in changed/);
  assert.equal(connection.active, null);
  await connection.adoptLocal(input, async () => true);
  assert.equal((await connection.publishingAccount().request('/me', 'GET')).user.id, f.mahit.user.id);
  assert.equal(connection.snapshot().item, f.sessionId); assert.ok(!JSON.stringify(connection.snapshot()).includes(f.mahit.token));
});

test('account changes during the native folder picker cancel setup; private chats never open the picker', { timeout: 20000 }, async t => {
  const f = await fixture(t, true);
  let release, entered;
  const waiting = new Promise(resolve => { release = resolve; }), picking = new Promise(resolve => { entered = resolve; });
  const mahit = await f.desktop(f.mahit, { chooseFolder: async () => { entered(); return waiting; } });
  assert.throws(() => mahit.controller.start({ ...mahit.input, path: '/unapproved' }), /Choose a shared/);
  mahit.controller.start(mahit.input); await picking;
  assert.throws(() => mahit.controller.start(mahit.input), /still finishing/, 'double click cannot create another setup');
  mahit.connections.select(null); release(mahit.project);
  await mahit.controller.close();
  assert.equal(mahit.logins(), 0); assert.equal(mahit.controller.snapshot(mahit.input), null);
  assert.equal(f.gateway.runners.binding(f.sessionId), undefined, 'account change cannot freeze or move the old chat');
  const stranger = await f.desktop(f.stranger);
  stranger.controller.start(stranger.input);
  await until(() => stranger.controller.snapshot(stranger.input)?.phase === 'error', 'Private chat denial', 5000);
  assert.equal(stranger.picks(), 0); assert.equal(stranger.logins(), 0);
});

const binary = process.env.OPENUI_TEST_SYNCTHING_BINARY;
test('a shared native chat works in the already synced folder; agent edits return, offline edits catch up, and unsharing stays separate', { timeout: 180000, skip: !binary && 'Set OPENUI_TEST_SYNCTHING_BINARY to a verified engine' }, async t => {
  const nativeSync = { binary: async () => binary, transport: { loopbackOnly: true, peerAddresses: {} } };
  const f = await fixture(t, true, nativeSync); let manager, seed;
  try {
    const source = join(f.root, 'Shared project'); await mkdir(source);
    await writeFile(join(source, 'plan.md'), 'Our shared project.'); await writeFile(join(source, '.env'), 'EXCLUDED FAKE SECRET');
    const shared = await f.api(f.ash, '/items/publish', 'POST', { path: source, kind: 'folder', userId: f.mahit.user.id }); assert.equal(shared.status, 200);
    const itemId = shared.data.id;
    const options = { ...nativeSync, directory: join(f.root, 'mahit-sync'), incomingDirectory: join(f.root, 'mahit-kept'), notify() {}, openLocal: async () => {}, openBrowser: async url => {
      const id = new URLSearchParams(new URL(url).hash.slice(1)).get('connect'); assert.equal((await f.api(f.mahit, `/device-pairing/${id}/approve`, 'POST')).status, 200);
    } };
    manager = new NativeFileSync(options); const received = await manager.keep({ origin: f.origin, id: itemId });
    const content = path => readFile(path, 'utf8').catch(() => null);
    await until(async () => await content(join(received, 'plan.md')) === 'Our shared project.' && manager.items()[0]?.syncState === 'connected', 'Shared folder did not arrive', 40000);
    assert.equal(await content(join(received, '.env')), null);
    await f.sandbox.create(f.sessionId, prefs); await installFakeLogin(f.sessionId, 'only-source-fixture-login'); await offline(f.sessionId, 'Our shared folder is ready.');
    seed = new SeedRPC(f.sessionId); await seed.initialize();
    const started = await seed.request('thread/start', { cwd: '/workspace', modelProvider: provider.id, config: { [`model_providers.${provider.id}`]: provider.settings }, sandbox: 'workspace-write', approvalPolicy: 'never' });
    const turn = await seed.request('turn/start', { threadId: started.thread.id, input: [{ type: 'text', text: 'Continue our shared project.' }] });
    await until(() => seed.events.some(e => e.method === 'turn/completed' && e.params.turn.id === turn.turn.id), 'Seed turn did not finish'); await seed.close(); seed = undefined;
    let choices = 0;
    const mahit = await f.desktop(f.mahit, { syncedItems: () => [...manager.items(), { ...manager.items()[0], userId: f.ash.user.id, path: source }, { ...manager.items()[0], origin: 'https://another.example', path: source }], chooseFolder: async chat => { choices++; assert.equal(chat.suggestedPath, received, 'only this account and origin supply the native suggestion'); return received; } });
    await complete(mahit); assert.equal(choices, 1);
    const view = await mahit.controller.project(mahit.input);
    assert.equal(view.syncState, 'connected'); assert.equal(view.name, 'Shared project', 'the UI uses the human name, not the local folder hash'); assert.ok(!JSON.stringify(view).includes(f.root), 'native project status contains no host path');
    assert.equal(await mahit.controller.project({ ...mahit.input, accountId: f.ash.user.id }), null);
    assert.equal(await mahit.controller.project({ ...mahit.input, sessionId: `mp-${randomUUID()}` }), null);
    assert.equal((await f.api(f.mahit, `/sessions/${f.sessionId}/prompt`, 'POST', { text: 'Save an edit in the shared folder.' })).status, 200);
    await until(async () => (await content(join(source, 'plan.md')))?.includes('saved in my own project'), 'Native agent edit did not reach the other working copy', 30000);
    await manager.stop(); assert.equal((await mahit.controller.project(mahit.input)).syncState, 'disconnected');
    await writeFile(join(source, 'offline.md'), 'Ash saved while Mahit was offline.');
    manager = new NativeFileSync(options); await manager.restore();
    await until(async () => await content(join(received, 'offline.md')) === 'Ash saved while Mahit was offline.' && (await mahit.controller.project(mahit.input))?.syncState === 'connected', 'Project did not catch up automatically', 40000);
    assert.equal((await f.api(f.ash, `/items/${itemId}/shares/${f.mahit.user.id}`, 'DELETE')).status, 200);
    await until(async () => (await mahit.controller.project(mahit.input))?.syncState === 'unshared', 'Chat did not show that file sharing ended', 15000);
    assert.equal((await f.api(f.mahit, `/sessions/${f.sessionId}/messages`)).status, 200, 'ending file sync does not silently remove the chat');
    await writeFile(join(source, 'private-again.md'), 'New private work'); await delay(2200);
    assert.equal(await content(join(received, 'private-again.md')), null);
  } finally { await seed?.close(); await manager?.stop(); }
});
