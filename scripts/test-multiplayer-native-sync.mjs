import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { SharedSyncClient } from '../dist/electron/server/services/sharedSyncClient.js';

const binary = process.env.OPENUI_TEST_SYNCTHING_BINARY;
test('real supervised engines sync chosen working copies both ways, recover after restart and enforce OpenUI revocation', { timeout: 90000, skip: !binary && 'Set OPENUI_TEST_SYNCTHING_BINARY to a verified Syncthing binary' }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'openui-native-sync-')));
  const runtime = await startMultiplayer({ directory: join(root, 'gateway'), port: 0, sandbox: { close() {} } });
  const { store } = runtime, origin = `http://localhost:${runtime.port}`;
  const peers = {};
  const a = new SharedSyncClient({ binary, directory: join(root, 'ash-device'), incomingDirectory: join(root, 'ash-incoming'), loopbackOnly: true, peerAddresses: peers });
  let b = new SharedSyncClient({ binary, directory: join(root, 'mahit-device'), incomingDirectory: join(root, 'mahit-incoming'), loopbackOnly: true, peerAddresses: peers });
  const register = async (name, setup = false) => store.register({ name, username: name.toLowerCase(), password: 'Fake sync accounts only', token: setup ? await readFile(store.setupFile, 'utf8') : store.invite(name).token }, setup);
  const api = async (user, path, method = 'GET', body) => {
    const response = await fetch(`${origin}/api/multiplayer${path}`, { method, headers: { Origin: origin, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await response.json(); assert.ok(response.ok, JSON.stringify(data)); return data;
  };
  const pair = async (client, user) => client.pair(origin, 'Disposable test computer', async url => {
    const id = new URLSearchParams(new URL(url).hash.slice(1)).get('connect');
    await api(user, `/device-pairing/${id}/approve`, 'POST');
  });
  const content = async path => readFile(path, 'utf8').catch(() => null);
  const eventually = async (label, predicate, seconds = 20) => {
    const deadline = Date.now() + seconds * 1000;
    while (Date.now() < deadline) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 200)); }
    throw new Error(`Timed out: ${label}; ${JSON.stringify({ a: a.status, b: b.status })}`);
  };
  try {
    const ash = await register('Ash', true), mahit = await register('Mahit'), outsider = await register('Outsider');
    const chosen = join(root, 'project'); await mkdir(chosen);
    await writeFile(join(chosen, 'plan.md'), 'Ash initial'); await writeFile(join(chosen, '.env'), 'NEVER SHARE');
    await writeFile(join(root, 'private.txt'), 'PRIVATE OUTSIDE');
    const folder = await api(ash, '/items/publish', 'POST', { path: chosen, kind: 'folder' });
    await api(ash, `/items/${folder.id}/send`, 'POST', { userId: mahit.user.id });
    const fileRoot = join(root, 'one-file'); await mkdir(fileRoot);
    const brief = join(fileRoot, 'brief.md'); await writeFile(brief, 'One chosen file'); await writeFile(join(fileRoot, 'private-sibling.txt'), 'PRIVATE SIBLING');
    const file = await api(ash, '/items/publish', 'POST', { path: brief, kind: 'file' });
    await api(ash, `/items/${file.id}/send`, 'POST', { userId: mahit.user.id });
    await pair(a, ash); await pair(b, mahit);
    peers[a.engine.deviceId] = [`tcp://127.0.0.1:${a.engine.syncPort}`]; peers[b.engine.deviceId] = [`tcp://127.0.0.1:${b.engine.syncPort}`];
    await a.keep(folder.id, chosen); const received = await b.keep(folder.id);
    await a.keep(file.id, brief); const receivedFile = await b.keep(file.id);
    a.start();
    await eventually('configured share waits for the other computer', () => a.keptItems().find(item => item.id === folder.id)?.syncState === 'waiting');
    b.start();
    await eventually('initial working copy', async () => await content(join(received, 'plan.md')) === 'Ash initial');
    await eventually('status sees the other copy online', () => [a, b].every(client => client.keptItems().find(item => item.id === folder.id)?.syncState === 'connected'));
    assert.equal(await content(join(received, '.env')), null); assert.equal(await content(join(received, 'private.txt')), null);
    await eventually('chosen file without its parent', async () => await content(receivedFile) === 'One chosen file');
    assert.equal(await content(join(receivedFile, '..', 'private-sibling.txt')), null);
    await writeFile(receivedFile, 'Mahit changed the one file');
    await eventually('one-file edit reaches exact source', async () => await content(brief) === 'Mahit changed the one file');
    await writeFile(join(received, 'plan.md'), 'Mahit improved');
    await eventually('recipient edit in original working folder', async () => await content(join(chosen, 'plan.md')) === 'Mahit improved');
    await writeFile(join(chosen, 'later.md'), 'Added later');
    await eventually('later addition without sharing again', async () => await content(join(received, 'later.md')) === 'Added later');
    await b.stop();
    assert.equal(b.keptItems().find(item => item.id === folder.id)?.syncState, 'disconnected', 'a stopped helper must not still claim live sync');
    await eventually('sender notices the recipient went offline', () => a.keptItems().find(item => item.id === folder.id)?.syncState === 'waiting');
    await writeFile(join(chosen, 'offline.md'), 'Written while disconnected');
    b = new SharedSyncClient({ binary, directory: join(root, 'mahit-device'), incomingDirectory: join(root, 'mahit-incoming'), loopbackOnly: true, peerAddresses: peers });
    // Transport can discover a changed listening address without re-pairing.
    await b.engine.start(); peers[b.engine.deviceId] = [`tcp://127.0.0.1:${b.engine.syncPort}`]; await b.engine.stop();
    b.start();
    await eventually('persistent identity and offline catch-up', async () => await content(join(received, 'offline.md')) === 'Written while disconnected');
    await eventually('connection returns without another share', () => [a, b].every(client => client.keptItems().find(item => item.id === folder.id)?.syncState === 'connected'));
    await unlink(join(received, 'later.md'));
    await eventually('recipient deletion reached source', async () => await content(join(chosen, 'later.md')) === null);
    await api(ash, `/items/${folder.id}/shares/${mahit.user.id}`, 'DELETE');
    await eventually('publisher removes recipient transport', async () => {
      const folders = await a.engine.request('config/folders');
      return folders.find(value => value.id === folder.id)?.devices.length === 1 && !b.status.items[folder.id];
    });
    await eventually('another item being online does not mark a private folder connected', () => a.keptItems().find(item => item.id === folder.id)?.syncState === 'waiting' && a.keptItems().find(item => item.id === file.id)?.syncState === 'connected');
    await writeFile(join(chosen, 'after-revoke.md'), 'PRIVATE AGAIN');
    await new Promise(resolve => setTimeout(resolve, 2500));
    assert.equal(await content(join(received, 'after-revoke.md')), null);
    assert.equal(await content(join(received, 'plan.md')), 'Mahit improved', 'received copies remain local');
    await writeFile(brief, 'The separate file is still shared');
    await eventually('revoking one item keeps the other connected', async () => await content(receivedFile) === 'The separate file is still shared');
    const devices = await api(mahit, '/devices'); await api(mahit, `/devices/${devices[0].id}`, 'DELETE');
    await eventually('device credential removed', async () => b.status.state === 'disconnected');
    const response = await fetch(`${origin}/api/multiplayer/items/${folder.id}`, { headers: { Origin: origin, Cookie: `openui_multiplayer=${outsider.token}` } }); assert.equal(response.status, 404);
  } finally { await a.stop(); await b.stop(); await runtime.close(); await rm(root, { recursive: true, force: true }); }
});
