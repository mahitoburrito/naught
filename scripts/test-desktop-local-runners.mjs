import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DesktopConnections } from '../dist/electron/server/services/desktopConnections.js';
import { DesktopLocalRunners } from '../dist/electron/server/services/desktopLocalRunners.js';
import { NativeCodexLogin } from '../dist/electron/server/services/nativeCodexLogin.js';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
import { NativeFileSync } from '../dist/electron/server/services/nativeFileSync.js';
import { publishFromAgentDesktop } from '../dist/electron/server/services/desktopPublishing.js';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { SeedRPC, offline } from './fixtures/native-sign-in.mjs';
import { sessionToolModel, sessionToolOutput, sessionToolChecks } from './fixtures/native-session-tools.mjs';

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
  try {
    assert.deepEqual(mahit.controller.start(mahit.input), { accepted: true }, 'a repeated start joins the same setup');
    mahit.connections.select(null);
  } finally { release(mahit.project); }
  await mahit.controller.close();
  assert.equal(mahit.logins(), 0); assert.equal(mahit.controller.snapshot(mahit.input), null);
  assert.equal(f.gateway.runners.binding(f.sessionId), undefined, 'account change cannot freeze or move the old chat');
  const stranger = await f.desktop(f.stranger);
  stranger.controller.start(stranger.input);
  await until(() => stranger.controller.snapshot(stranger.input)?.phase === 'error', 'Private chat denial', 5000);
  assert.equal(stranger.picks(), 0); assert.equal(stranger.logins(), 0);
});

const binary = process.env.OPENUI_TEST_SYNCTHING_BINARY;
test('a continued native agent keeps a shared item inside its own project and edits that synced copy', { timeout: 300000, skip: !binary && 'Set OPENUI_TEST_SYNCTHING_BINARY to a verified engine' }, async t => {
  const nativeSync = { binary: async () => binary, transport: { loopbackOnly: true, peerAddresses: {} } };
  const f = await fixture(t, true, nativeSync); let manager, seed;
  try {
    const source = join(f.root, 'Ash files'); await mkdir(source); await writeFile(join(source, 'plan.md'), 'Ash shared this plan.'); await writeFile(join(source, 'private.md'), 'Private sibling');
    const shared = await f.api(f.ash, '/items/publish', 'POST', { path: join(source, 'plan.md'), kind: 'file', userId: f.mahit.user.id }); assert.equal(shared.status, 200); const itemId = shared.data.id;
    await writeFile(join(source, 'outside.md'), 'A copy kept outside the project');
    const outsideShare = await f.api(f.ash, '/items/publish', 'POST', { path: join(source, 'outside.md'), kind: 'file', userId: f.mahit.user.id }); assert.equal(outsideShare.status, 200);
    let opened = 0;
    const options = { ...nativeSync, directory: join(f.root, 'native-keep'), incomingDirectory: join(f.root, 'default-kept'), notify() {}, openLocal: async () => { opened++; }, openBrowser: async url => {
      const id = new URLSearchParams(new URL(url).hash.slice(1)).get('connect'); assert.equal((await f.api(f.mahit, `/device-pairing/${id}/approve`, 'POST')).status, 200);
    } };
    manager = new NativeFileSync(options);
    await f.sandbox.create(f.sessionId, prefs); await installFakeLogin(f.sessionId, 'source-keep-fixture'); await offline(f.sessionId, 'Keep working in this exact chat.');
    seed = new SeedRPC(f.sessionId); await seed.initialize();
    const started = await seed.request('thread/start', { cwd: '/workspace', modelProvider: provider.id, config: { [`model_providers.${provider.id}`]: provider.settings }, sandbox: 'workspace-write', approvalPolicy: 'never' });
    const turn = await seed.request('turn/start', { threadId: started.thread.id, input: [{ type: 'text', text: 'Keep our original chat.' }] });
    await until(() => seed.events.some(e => e.method === 'turn/completed' && e.params.turn.id === turn.turn.id), 'Seed keep chat'); await seed.close(); seed = undefined;
    const keep = args => ({ name: 'openui_keep_local', args });
    const actions = { OFF: keep({ id: itemId }), GUEST: keep({ id: itemId }), KEEP: keep({ name: 'plan.md', from: 'ash' }), REPEAT: keep({ id: itemId }), LIST: { name: 'openui_local_items', args: {} }, LISTEND: { name: 'openui_local_items', args: { cursor: itemId } }, LISTAFTER: { name: 'openui_local_items', args: {} }, OUTSIDE: keep({ id: outsideShare.data.id }), AMBIG: keep({ name: 'plan.md' }), REVOKED: keep({ id: itemId }),
      EDIT: { namespace: null, name: 'exec_command', args: { cmd: `node -e "const fs=require('fs');const d=fs.readdirSync('.').find(n=>n.startsWith('plan.md-'));if(!d)throw Error('No received copy');fs.appendFileSync(d+'/plan.md',' Edited by Mahit in the same native chat.');"`, workdir: '/workspace/project', yield_time_ms: 1000 } } };
    let mahit;
    mahit = await f.desktop(f.mahit, { keepItem: (input, check) => manager.keepInProject(input, check), syncedItems: () => [...manager.items(), { id: 'not-this-account', userId: f.ash.user.id, origin: f.origin, name: 'Private other account', kind: 'file', path: mahit?.project + '/private.md' }, { id: 'outside-project', userId: f.mahit.user.id, origin: f.origin, name: 'Outside project', kind: 'file', path: join(f.root, 'outside.md') }], afterCreateWorkspace: async id => { f.ids.add(id); await sessionToolModel(id, actions); } });
    await complete(mahit); const binding = f.gateway.runners.binding(f.sessionId);
    const prompt = async (account, marker) => {
      assert.equal((await f.api(account, `/sessions/${f.sessionId}/prompt`, 'POST', { text: `CASE_${marker} Keep Ash's plan.md here and work on its synced copy.` })).status, 200);
      await until(async () => { const m = (await f.api(f.mahit, `/sessions/${f.sessionId}/messages`)).data; return !m.working && m.messages?.some(x => x.text === `Finished ${marker}`); }, `Native keep turn ${marker}`, 120000);
      return JSON.stringify(await sessionToolOutput(binding.runnerId, marker));
    };
    assert.match(await prompt(f.mahit, 'OFF'), /off in Agent tools/); assert.equal(manager.items().length, 0);
    assert.equal((await f.api(f.mahit, '/automation', 'POST', { scopes: ['read', 'manage'] })).status, 201);
    assert.match(await prompt(f.ash, 'GUEST'), /another person's local files/); assert.equal(manager.items().length, 0);
    const kept = await prompt(f.mahit, 'KEEP'); assert.ok(kept.includes('/workspace/project/plan.md-')); assert.match(kept, /ongoing/);
    const copy = manager.items().find(item => item.id === itemId)?.path; assert.ok(copy?.startsWith(await realpath(mahit.project) + '/'));
    const content = path => readFile(path, 'utf8').catch(() => null);
    await until(async () => await content(copy) === 'Ash shared this plan.', 'Kept file did not arrive in chosen project', 40000);
    assert.equal(await content(join(mahit.project, 'plan.md')), "Only mahit's project", 'the existing project file is not overwritten');
    const { dirname } = await import('node:path'); assert.equal(await content(join(dirname(copy), 'private.md')), null);
    const listed = await prompt(f.mahit, 'LIST'); assert.ok(listed.includes(itemId)); assert.ok(!listed.includes('not-this-account') && !listed.includes('outside-project'));
    const end = await prompt(f.mahit, 'LISTEND'); assert.match(end, /nextCursor/); assert.ok(!end.includes(itemId), 'the final cursor returns no repeated entries');
    const repeated = await prompt(f.mahit, 'REPEAT'); assert.ok(repeated.includes('/workspace/project/plan.md-')); assert.equal(manager.items().find(item => item.id === itemId).path, copy);
    await prompt(f.mahit, 'EDIT');
    await until(async () => (await content(join(source, 'plan.md')))?.includes('Edited by Mahit in the same native chat.'), 'Real native command did not edit the synced copy', 30000);
    assert.equal(opened, 0, 'agent keeps do not open a new file pane');
    const externalCopy = await manager.keep({ origin: f.origin, id: outsideShare.data.id });
    await until(async () => await content(externalCopy) === 'A copy kept outside the project', 'Outside copy did not arrive', 40000);
    assert.match(await prompt(f.mahit, 'OUTSIDE'), /already kept outside/);
    assert.equal(manager.items().find(item => item.id === outsideShare.data.id).path, externalCopy);
    const afterOutside = await prompt(f.mahit, 'LISTAFTER'); assert.ok(afterOutside.includes(itemId) && !afterOutside.includes(outsideShare.data.id));
    const duplicate = join(f.root, 'Another plan'); await mkdir(duplicate); await writeFile(join(duplicate, 'plan.md'), 'Another same-name item');
    assert.equal((await f.api(f.ash, '/items/publish', 'POST', { path: join(duplicate, 'plan.md'), kind: 'file', userId: f.mahit.user.id })).status, 200);
    assert.match(await prompt(f.mahit, 'AMBIG'), /More than one shared item/);
    await manager.stop(); await writeFile(join(source, 'plan.md'), 'Ash saved while Mahit was offline'); manager = new NativeFileSync(options); await manager.restore();
    await until(async () => await content(copy) === 'Ash saved while Mahit was offline', 'Chosen-project copy did not restore or catch up', 40000);
    assert.equal((await f.api(f.ash, `/items/${itemId}/shares/${f.mahit.user.id}`, 'DELETE')).status, 200);
    assert.match(await prompt(f.mahit, 'REVOKED'), /no longer shared/);
    assert.deepEqual(await sessionToolChecks(binding.runnerId, [started.thread.id, f.sessionId], [await realpath(mahit.project), f.ash.token, f.mahit.token]), { required: true, private: true });
    if (process.env.OPENUI_NATIVE_KEEP_EVIDENCE) await writeFile(process.env.OPENUI_NATIVE_KEEP_EVIDENCE, JSON.stringify({ passed: true, sessionId: f.sessionId, nativeId: started.thread.id, itemId, checks: ['same native chat keeps item by name and owner', 'fresh copy inside pinned project', 'existing project file and private sibling preserved', 'real native command edits the copy and returns changes', 'repeat keeps same path', 'local list excludes other accounts and folders', 'existing outside copy is preserved and not silently rebound', 'agent copy does not open another file pane', 'agent scopes and prompt identity enforced', 'ambiguous name refused', 'copy survives helper restart and catches up', 'revoked item refused', 'host paths and login keys absent from model'], physicalDevices: 1, provider: 'scripted loopback model; disposable login; no paid requests' }, null, 2));
  } finally { await seed?.close(); await manager?.stop(); }
});
test('a continued native agent shares only its chosen item and keeps saved edits syncing both ways', { timeout: 300000, skip: !binary && 'Set OPENUI_TEST_SYNCTHING_BINARY to a verified engine' }, async t => {
  const nativeSync = { binary: async () => binary, transport: { loopbackOnly: true, peerAddresses: {} } };
  const f = await fixture(t, true, nativeSync); let publisher, receiver, seed;
  try {
    const manager = account => new NativeFileSync({ ...nativeSync, directory: join(f.root, account.user.username + '-sync'), incomingDirectory: join(f.root, account.user.username + '-kept'), notify() {}, openLocal: async () => {}, openBrowser: async url => {
      const id = new URLSearchParams(new URL(url).hash.slice(1)).get('connect'); assert.equal((await f.api(account, `/device-pairing/${id}/approve`, 'POST')).status, 200);
    } });
    publisher = manager(f.mahit); receiver = manager(f.ash);
    await f.sandbox.create(f.sessionId, prefs); await installFakeLogin(f.sessionId, 'source-file-fixture'); await offline(f.sessionId, 'Keep the original chat while sharing project files.');
    seed = new SeedRPC(f.sessionId); await seed.initialize();
    const started = await seed.request('thread/start', { cwd: '/workspace', modelProvider: provider.id, config: { [`model_providers.${provider.id}`]: provider.settings }, sandbox: 'workspace-write', approvalPolicy: 'never' });
    const turn = await seed.request('turn/start', { threadId: started.thread.id, input: [{ type: 'text', text: 'Our original conversation.' }] });
    await until(() => seed.events.some(e => e.method === 'turn/completed' && e.params.turn.id === turn.turn.id), 'Seed file chat'); await seed.close(); seed = undefined;
    const action = (path, kind = 'file') => ({ name: 'openui_share', args: { with: 'ash', path, kind } });
    const actions = { OFF: action('plan.md'), GUEST: action('plan.md'), OUTSIDE: action('/etc/passwd'), FILE: action('plan.md'), FOLDER: action('/workspace/project/docs', 'folder'), REPEAT: action('plan.md') };
    const mahit = await f.desktop(f.mahit, { publishItem: (account, input, deadline, check) => publishFromAgentDesktop(publisher, account, input, deadline, check), afterCreateWorkspace: async id => { f.ids.add(id); await sessionToolModel(id, actions); } });
    await writeFile(join(mahit.project, 'private.md'), 'A sibling stays private'); await mkdir(join(mahit.project, 'docs')); await writeFile(join(mahit.project, 'docs', 'one.md'), 'First doc'); await writeFile(join(mahit.project, 'docs', '.env'), 'Excluded fake secret');
    await complete(mahit); const binding = f.gateway.runners.binding(f.sessionId);
    const prompt = async (user, marker) => {
      assert.equal((await f.api(user, `/sessions/${f.sessionId}/prompt`, 'POST', { text: `CASE_${marker} Send the selected file to Ash and keep it syncing.` })).status, 200);
      await until(async () => { const m = (await f.api(f.mahit, `/sessions/${f.sessionId}/messages`)).data; return !m.working && m.messages?.some(x => x.text === `Finished ${marker}`); }, `File MCP turn ${marker}`, 120000);
      const requests = (await run(binding.runnerId, ['cat', '/tmp/tool-model-requests.jsonl'])).split('\n').map(JSON.parse);
      return JSON.stringify(requests.flatMap(r => r.input).filter(i => i.type === 'function_call_output' && i.call_id === `share_${marker}`).at(-1));
    };
    assert.match(await prompt(f.mahit, 'OFF'), /off in Agent tools/);
    assert.equal((await f.api(f.mahit, '/automation', 'POST', { scopes: ['share'] })).status, 201);
    assert.match(await prompt(f.ash, 'GUEST'), /another person's sharing rights/);
    assert.match(await prompt(f.mahit, 'OUTSIDE'), /inside this chat/);
    assert.equal(Object.keys(f.gateway.store.state.items || {}).length, 0);
    const shared = await prompt(f.mahit, 'FILE'); assert.match(shared, /notificationId/); assert.match(shared, /ongoing/);
    const itemId = shared.match(/item-[a-f0-9-]{36}/)?.[0]; assert.ok(itemId);
    assert.equal(f.gateway.store.state.items[itemId].userId, f.mahit.user.id, 'receiving a chat does not stop Mahit from sharing his own chosen file');
    assert.ok((await f.api(f.ash, '/notifications')).data.some(n => n.sessionId === itemId));
    const received = await receiver.keep({ origin: f.origin, id: itemId });
    const content = path => readFile(path, 'utf8').catch(() => null);
    await until(async () => await content(received) === "Only mahit's project", 'Shared file did not arrive', 40000);
    const { dirname } = await import('node:path'); assert.equal(await content(join(dirname(received), 'private.md')), null, 'a single file never shares its sibling');
    await writeFile(join(mahit.project, 'plan.md'), 'Mahit saved later');
    await until(async () => await content(received) === 'Mahit saved later', 'Later publisher edit did not arrive', 30000);
    await writeFile(received, 'Ash edited his local copy');
    await until(async () => await content(join(mahit.project, 'plan.md')) === 'Ash edited his local copy', 'Recipient edit did not return', 30000);
    const repeated = await prompt(f.mahit, 'REPEAT'); assert.ok(repeated.includes(itemId)); assert.equal(Object.keys(f.gateway.store.state.items).length, 1, 'a repeated send reuses the ongoing file binding');
    const folderResult = await prompt(f.mahit, 'FOLDER'); assert.match(folderResult, /notificationId/);
    const folderId = folderResult.match(/item-[a-f0-9-]{36}/)?.[0], folder = await receiver.keep({ origin: f.origin, id: folderId });
    await until(async () => await content(join(folder, 'one.md')) === 'First doc', 'Folder did not arrive', 40000);
    assert.equal(await content(join(folder, '.env')), null);
    await writeFile(join(mahit.project, 'docs', 'later.md'), 'Added after sharing');
    await until(async () => await content(join(folder, 'later.md')) === 'Added after sharing', 'Later folder addition did not sync', 30000);
    await receiver.stop(); await writeFile(join(mahit.project, 'plan.md'), 'Saved while Ash was offline');
    receiver = manager(f.ash); await receiver.restore();
    await until(async () => await content(received) === 'Saved while Ash was offline', 'Offline file did not catch up', 40000);
    const requests = await run(binding.runnerId, ['cat', '/tmp/tool-model-requests.jsonl']);
    assert.ok(requests.includes(started.thread.id) && requests.includes(f.sessionId));
    assert.ok(!requests.includes(mahit.project) && !requests.includes(f.mahit.token) && !requests.includes(f.ash.token), 'the model sees no host path or OpenUI login');
    if (process.env.OPENUI_NATIVE_FILE_TOOLS_EVIDENCE) await writeFile(process.env.OPENUI_NATIVE_FILE_TOOLS_EVIDENCE, JSON.stringify({ passed: true, sessionId: f.sessionId, nativeId: started.thread.id, itemId, folderId, checks: ['real resumed Codex MCP publishes selected file', 'Mahit owns his file while Ash owns the chat', 'agent switch and prompt actor enforced', 'host paths rejected', 'one file excludes siblings', 'inbox notification', 'later edits both ways', 'repeat reuses binding', 'folder additions sync automatically', 'secret path excluded', 'offline catchup', 'host paths and login tokens absent from model'], physicalDevices: 1, provider: 'scripted loopback model; fake login; no paid requests' }, null, 2));
  } finally { await seed?.close(); await publisher?.stop(); await receiver?.stop(); }
});
test('native resumed chat tools keep the public identity and refuse guest or disabled sharing', { timeout: 180000 }, async t => {
  const f = await fixture(t, true); let seed;
  try {
    await f.sandbox.create(f.sessionId, prefs); await installFakeLogin(f.sessionId, 'source-fake-login'); await offline(f.sessionId, 'Our original saved conversation.');
    seed = new SeedRPC(f.sessionId); await seed.initialize();
    const started = await seed.request('thread/start', { cwd: '/workspace', modelProvider: provider.id, config: { [`model_providers.${provider.id}`]: provider.settings }, sandbox: 'workspace-write', approvalPolicy: 'never' });
    const turn = await seed.request('turn/start', { threadId: started.thread.id, input: [{ type: 'text', text: 'Keep our original history.' }] });
    await until(() => seed.events.some(e => e.method === 'turn/completed' && e.params.turn.id === turn.turn.id), 'Seed native turn'); await seed.close(); seed = undefined;
    const ash = await f.desktop(f.ash, { afterCreateWorkspace: async id => { f.ids.add(id); await sessionToolModel(id); } }); await complete(ash);
    let binding = f.gateway.runners.binding(f.sessionId);
    const prompt = async (user, marker) => {
      assert.equal((await f.api(user, `/sessions/${f.sessionId}/prompt`, 'POST', { text: `CASE_${marker} Send this chat to stranger.` })).status, 200);
      await until(async () => { const m = (await f.api(f.ash, `/sessions/${f.sessionId}/messages`)).data; return !m.working && m.messages?.some(x => x.text === `Finished ${marker}`); }, `MCP turn ${marker} did not finish`, 40000);
      const requests = (await run(binding.runnerId, ['cat', '/tmp/tool-model-requests.jsonl'])).split('\n').map(line => JSON.parse(line));
      return requests.flatMap(r => r.input).filter(i => i.type === 'function_call_output' && i.call_id === `share_${marker}`).at(-1);
    };
    const off = await prompt(f.ash, 'OFF'); assert.match(JSON.stringify(off), /off in Agent tools/); assert.equal(f.gateway.store.canAccess(f.stranger.user, f.sessionId), false);
    assert.equal((await f.api(f.ash, '/automation', 'POST', { scopes: ['share'] })).status, 201);
    const guest = await prompt(f.mahit, 'GUEST'); assert.match(JSON.stringify(guest), /another person's sharing rights/); assert.equal(f.gateway.store.canAccess(f.stranger.user, f.sessionId), false);
    const owner = await prompt(f.ash, 'OWNER'); assert.match(JSON.stringify(owner), /notificationId/); assert.equal(f.gateway.store.canAccess(f.stranger.user, f.sessionId), true);
    const inbox = await f.api(f.stranger, '/notifications'); assert.ok(inbox.data.some(n => n.sessionId === f.sessionId));
    const requests = await run(binding.runnerId, ['cat', '/tmp/tool-model-requests.jsonl']);
    assert.ok(requests.includes(f.sessionId) && requests.includes(started.thread.id) && requests.includes('Our original saved conversation.'), 'The actual MCP and original history stay in the same native thread');
    assert.ok(!requests.includes(f.ash.token) && !requests.includes(f.mahit.token), 'No OpenUI login enters the model');
    assert.equal((await f.api(f.ash, '/automation', 'DELETE')).status, 200);
    const notifications = f.gateway.store.state.notifications.length;
    assert.equal((await f.api(f.ash, `/sessions/${f.sessionId}/agent-send`, 'POST', { userId: f.stranger.user.id })).status, 403, 'The final mutation rechecks the switch');
    assert.equal(f.gateway.store.state.notifications.length, notifications);
    const mahit = await f.desktop(f.mahit, { afterCreateWorkspace: async id => { f.ids.add(id); await sessionToolModel(id); } }); await complete(mahit);
    binding = f.gateway.runners.binding(f.sessionId);
    assert.equal((await f.api(f.mahit, '/automation', 'POST', { scopes: ['share'] })).status, 201);
    const recipient = await prompt(f.mahit, 'RECIPIENT'); assert.match(JSON.stringify(recipient), /owner|own|not found/i, 'Receiving the runner does not transfer chat ownership');
    const hostedOwner = await prompt(f.ash, 'HOSTEDOWNER'); assert.match(JSON.stringify(hostedOwner), /another person's sharing rights/, 'A remote owner cannot borrow the runner account');
    assert.equal(f.gateway.store.state.notifications.length, notifications);
    if (process.env.OPENUI_SESSION_TOOLS_EVIDENCE) await writeFile(process.env.OPENUI_SESSION_TOOLS_EVIDENCE, JSON.stringify({ passed: true, sessionId: f.sessionId, nativeId: started.thread.id, checks: ['same public chat and native history after resume', 'actual Codex namespace calls through fixed MCP', 'agent share off refused', 'guest prompt cannot borrow host account', 'owner share produces existing inbox notification', 'final mutation rechecks agent switch', 'receiving runner does not transfer ownership', 'remote owner cannot borrow recipient account', 'OpenUI login keys absent from model requests'], physicalDevices: 1, provider: 'scripted loopback; fake login; no paid requests' }, null, 2));
  } finally { await seed?.close(); }
});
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
