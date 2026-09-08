import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { MultiplayerDevices } from '../dist/electron/server/services/multiplayerDevices.js';

test('one browser approval pairs a scoped computer, retries safely, filters private items and revokes across restart', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openui-devices-'));
  const runtime = await startMultiplayer({ directory: join(root, 'gateway'), port: 0, sandbox: { close() {} } });
  const { store } = runtime, origin = `http://localhost:${runtime.port}`;
  const register = async (name, setup = false) => store.register({ name, username: name.toLowerCase(), password: 'Fake accounts only please', token: setup ? await readFile(store.setupFile, 'utf8') : store.invite(name).token }, setup);
  const call = async (user, path, method = 'GET', body, bearer) => {
    const response = await fetch(`${origin}/api/multiplayer${path}`, { method, headers: { Origin: origin, ...(user ? { Cookie: `openui_multiplayer=${user.token}` } : {}), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  try {
    const ash = await register('Ash', true), mahit = await register('Mahit'), eve = await register('Outsider');
    assert.equal((await call(null, '/device-pairing', 'POST', { name: 'Bad transport identity', deviceId: Array(8).fill('BBBBBBB').join('-'), challenge: 'x'.repeat(43) })).status, 400);
    assert.equal((await call(null, '/device-pairing', 'POST', null)).status, 400);
    const folder = join(root, 'chosen'); await mkdir(folder); await writeFile(join(folder, 'plan.txt'), 'Shared');
    const item = (await call(ash, '/items/publish', 'POST', { path: folder, kind: 'folder' })).data;
    await call(ash, `/items/${item.id}/send`, 'POST', { userId: mahit.user.id });
    const pair = async (user, letter) => {
      const verifier = randomBytes(32).toString('base64url'), challenge = createHash('sha256').update(verifier).digest('base64url');
      // A published Syncthing format-test vector. Reordering complete checksum
      // blocks gives a second independent identity without changing its format.
      const vector = 'P56IOI7MZJNU2YIQGDREYDM2MGTIMGL3BXNPQ6W5BMTBBZ4TJXZWICQ2'.match(/.{14}/g);
      const ordered = letter === 'A' ? vector : [vector[1], vector[0], vector[2], vector[3]];
      const deviceId = ordered.join('').match(/.{7}/g).join('-');
      const started = await call(null, '/device-pairing', 'POST', { name: 'Test laptop', deviceId, challenge });
      assert.equal(started.status, 201); const id = started.data.requestId;
      assert.equal((await call(null, `/device-pairing/${id}`)).status, 401);
      assert.deepEqual((await call(null, `/device-pairing/${id}/exchange`, 'POST', { verifier })).data, { pending: true });
      assert.equal((await call(user, `/device-pairing/${id}/approve`, 'POST')).status, 200);
      assert.equal((await call(eve, `/device-pairing/${id}`)).status, 404);
      assert.equal((await call(null, `/device-pairing/${id}/exchange`, 'POST', { verifier: 'x'.repeat(43) })).status, 403);
      const credential = (await call(null, `/device-pairing/${id}/exchange`, 'POST', { verifier })).data;
      assert.deepEqual((await call(null, `/device-pairing/${id}/exchange`, 'POST', { verifier })).data, credential, 'retry returns same identity');
      return { ...credential, requestId: id, verifier, deviceId };
    };
    const a = await pair(ash, 'A'), b = await pair(mahit, 'B');
    assert.equal((await call(null, '/sessions', 'GET', undefined, b.token)).status, 401, 'sync credential is not an agent/login key');
    assert.deepEqual((await call(null, '/device-sync/plan', 'GET', undefined, b.token)).data, { folders: [] }, 'no folders adopted automatically');
    assert.equal((await call(null, `/device-sync/items/${item.id}`, 'POST', {}, b.token)).status, 200);
    await call(null, `/device-sync/items/${item.id}`, 'POST', {}, a.token);
    const plan = (await call(null, '/device-sync/plan', 'GET', undefined, b.token)).data;
    assert.equal(plan.folders[0].peers[0].deviceId, a.deviceId); assert.equal(JSON.stringify(plan).includes(root), false);
    const local = new MultiplayerDevices(store);
    assert.equal(local.authenticate(b.token).userId, mahit.user.id);
    assert.equal(local.plan(local.authenticate(b.token))[0].id, item.id);
    const automation = store.issueAutomation(mahit.user, ['read', 'settings']);
    assert.equal((await call(null, `/device-pairing/${a.requestId}/approve`, 'POST', {}, automation.token)).status, 403, 'agents cannot pair new computers');
    await call(ash, `/items/${item.id}/shares/${mahit.user.id}`, 'DELETE');
    assert.deepEqual((await call(null, '/device-sync/plan', 'GET', undefined, b.token)).data, { folders: [] });
    assert.deepEqual((await call(null, '/device-sync/plan', 'GET', undefined, a.token)).data.folders[0].peers, []);
    assert.equal((await call(null, `/device-sync/items/${item.id}`, 'POST', {}, b.token)).status, 404);
    assert.equal((await call(ash, `/devices/${b.id}`, 'DELETE')).status, 404);
    assert.equal((await call(mahit, `/devices/${b.id}`, 'DELETE')).status, 200);
    assert.equal((await call(null, '/device-sync/plan', 'GET', undefined, b.token)).status, 401);
    assert.equal((await call(null, `/device-pairing/${b.requestId}/exchange`, 'POST', { verifier: b.verifier })).status, 403, 'retry never resurrects a revoked computer');
    assert.equal(new MultiplayerDevices(store).authenticate(b.token), undefined);
  } finally { await runtime.close(); await rm(root, { recursive: true, force: true }); }
});
