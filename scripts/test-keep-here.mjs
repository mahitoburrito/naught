import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { NativeFileSync, parseKeepLink } from '../dist/electron/server/services/nativeFileSync.js';

const binary = process.env.OPENUI_TEST_SYNCTHING_BINARY;
test('Share automatically publishes; Keep here pairs once and continues across both desktop and host restarts', { timeout: 120000, skip: !binary && 'Set OPENUI_TEST_SYNCTHING_BINARY to a verified engine' }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'openui-keep-here-'))), peerAddresses = {};
  const nativeSync = { binary: async () => binary, transport: { loopbackOnly: true, peerAddresses } };
  let gateway = await startMultiplayer({ directory: join(root, 'gateway'), port: 0, sandbox: { close() {} }, nativeSync });
  const origin = `http://localhost:${gateway.port}`;
  const register = async (name, setup = false) => gateway.store.register({ name, username: name.toLowerCase(), password: 'Disposable local sync test', token: setup ? await readFile(gateway.store.setupFile, 'utf8') : gateway.store.invite(name).token }, setup);
  const api = async (user, path, method = 'GET', body, bearer) => {
    const response = await fetch(`${origin}/api/multiplayer${path}`, { method, headers: { Origin: origin, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json(); return { status: response.status, data };
  };
  const notices = [], opened = []; let approvals = 0, manager;
  const eventually = async (name, condition) => {
    const until = Date.now() + 30000;
    while (Date.now() < until) { if (await condition()) return; await new Promise(resolve => setTimeout(resolve, 200)); }
    throw new Error(`${name}: ${JSON.stringify({ notices, items: manager.items() })}`);
  };
  const content = path => readFile(path, 'utf8').catch(() => null);
  try {
    const ash = await register('Ash', true), mahit = await register('Mahit');
    const options = { ...nativeSync, directory: join(root, 'recipient'), incomingDirectory: join(root, 'kept'), notify: notice => notices.push(notice), openLocal: async path => { assert.ok(await content(path)); opened.push(path); }, openBrowser: async url => {
      approvals++; const id = new URLSearchParams(new URL(url).hash.slice(1)).get('connect');
      assert.equal((await api(mahit, `/device-pairing/${id}/approve`, 'POST')).status, 200);
    } };
    manager = new NativeFileSync(options);
    const source = join(root, 'source'); await mkdir(source);
    const plan = join(source, 'plan.md'); await writeFile(plan, 'Ash first draft'); await writeFile(join(source, 'private.txt'), 'PRIVATE SIBLING');
    const shared = await api(ash, '/items/publish', 'POST', { path: plan, kind: 'file', userId: mahit.user.id }); assert.equal(shared.status, 200);
    const id = shared.data.id;
    const metadata = (await api(mahit, `/items/${id}`)).data;
    assert.equal(metadata.localSync.origin, origin);
    const request = parseKeepLink(`openui://keep?origin=${encodeURIComponent(origin)}&item=${id}`);
    const [local, duplicate] = await Promise.all([manager.keep(request), manager.keep(request)]); assert.equal(local, duplicate);
    await eventually('file opens locally', async () => await content(local) === 'Ash first draft' && opened.length === 1);
    assert.equal(approvals, 1); assert.equal(await content(join(local, '..', 'private.txt')), null);
    await writeFile(local, 'Mahit continued the draft');
    await eventually('recipient edit in original file', async () => await content(plan) === 'Mahit continued the draft');
    assert.equal((await api(mahit, '/notifications')).data.length, 1);
    assert.equal(Object.values(gateway.store.state.logins).filter(login => login.userId === ash.user.id).length, 1, 'publisher did not create another owner login');
    const readKey = gateway.store.issueAutomation(mahit.user, ['read']);
    assert.equal((await api(mahit, '/native-copy-intents', 'POST', { id }, readKey.token)).status, 403);
    const manageKey = gateway.store.issueAutomation(mahit.user, ['manage']);
    assert.equal((await api(mahit, '/native-copy-intents', 'POST', { id }, manageKey.token)).status, 200);
    await manager.stop(); manager = new NativeFileSync(options); await manager.restore();
    assert.equal(await manager.keep(request), local); assert.equal(approvals, 1, 'no second browser approval after desktop restart');
    const port = gateway.port; await gateway.close(); gateway = null;
    await writeFile(plan, 'Saved while the host was closed');
    await new Promise(resolve => setTimeout(resolve, 1800));
    gateway = await startMultiplayer({ directory: join(root, 'gateway'), port, sandbox: { close() {} }, nativeSync });
    await eventually('host restart catches up', async () => await content(local) === 'Saved while the host was closed');
    assert.equal(approvals, 1);
    await api(ash, `/items/${id}/shares/${mahit.user.id}`, 'DELETE');
    await eventually('local copy reports that sharing ended', () => manager.items()[0]?.syncState === 'unshared');
    await writeFile(plan, 'Private after unsharing');
    await new Promise(resolve => setTimeout(resolve, 2000));
    assert.equal(await content(local), 'Saved while the host was closed');
  } finally { await manager?.stop(); await gateway?.close(); await rm(root, { recursive: true, force: true }); }
});

test('app links cannot name local paths, carry credentials, or call a different action', () => {
  const id = 'item-00000000-0000-0000-0000-000000000000';
  const valid = `openui://keep?origin=${encodeURIComponent('https://example.test')}&item=${id}`;
  assert.deepEqual(parseKeepLink(valid), { origin: 'https://example.test', id });
  for (const bad of [valid + '&path=/etc/passwd', valid + '&origin=https://other.test', valid.replace('://keep?', '://shell?'), valid.replace('openui:', 'javascript:'), valid.replace(encodeURIComponent('https://example.test'), encodeURIComponent('file:///tmp')), valid.replace(encodeURIComponent('https://example.test'), encodeURIComponent('https://user:password@example.test'))]) assert.throws(() => parseKeepLink(bad));
});
