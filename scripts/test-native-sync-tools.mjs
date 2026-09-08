import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';

test('native-copy tools enforce agent scopes and filter other local accounts before returning paths', async () => {
  const root = await mkdtemp(join(tmpdir(), 'openui-native-tools-'));
  const gateway = await startMultiplayer({ directory: join(root, 'accounts'), port: 0, sandbox: { close() {} }, nativeSync: { binary: async () => { throw new Error('No file engine in this tool permission test'); } } });
  const origin = `http://localhost:${gateway.port}`, requests = [], identity = join(root, 'identity.json');
  let localItems = [];
  const native = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    requests.push({ path: req.url, body: body && JSON.parse(body) });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.method === 'POST' ? { accepted: true } : { enabled: true, items: localItems, notice: { path: '/another-account/private' } }));
  });
  await new Promise(resolve => native.listen(0, '127.0.0.1', resolve));
  const tool = async (name, args = {}) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['bin/openui-control.js', 'multiplayer', name, JSON.stringify(args)], { env: { ...process.env, OPENUI_PORT: String(native.address().port), OPENUI_MULTIPLAYER_IDENTITY: identity } });
    return JSON.parse(stdout).data;
  };
  try {
    const ash = await gateway.store.register({ name: 'Ash', username: 'ash', password: 'Temporary test password', token: await readFile(gateway.store.setupFile, 'utf8') }, true);
    const plan = join(root, 'plan.md'); await writeFile(plan, 'Test plan');
    const published = await fetch(`${origin}/api/multiplayer/items/publish`, { method: 'POST', headers: { Origin: origin, Cookie: `openui_multiplayer=${ash.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ path: plan, kind: 'file' }) });
    assert.equal(published.status, 201); const item = await published.json();
    const enable = async scopes => { const key = gateway.store.issueAutomation(ash.user, scopes); await writeFile(identity, JSON.stringify({ origin, token: key.token }), { mode: 0o600 }); return key; };
    await enable(['read']);
    await assert.rejects(tool('openui_keep_local', { id: item.id }), /switched off/);
    assert.equal(requests.length, 0);
    await enable(['manage']);
    assert.deepEqual(await tool('openui_keep_local', { id: item.id }), { accepted: true });
    assert.deepEqual(requests[0], { path: '/api/file-sync/keep', body: { id: item.id, origin } });
    await assert.rejects(tool('openui_keep_local', { id: item.id, origin: 'https://another.example' }), /this OpenUI connection/);
    await assert.rejects(tool('openui_keep_local', { id: 'item-00000000-0000-0000-0000-000000000000' }), /not found/i);
    assert.equal(requests.length, 1);
    localItems = [
      { id: item.id, origin, userId: ash.user.id, path: '/ash/kept/plan.md', syncState: 'connected' },
      { id: item.id, origin, userId: 'another-user', path: '/private/other-account' },
      { id: item.id, origin: 'https://another.example', userId: ash.user.id, path: '/private/other-server' },
    ];
    await enable(['read']);
    assert.deepEqual(await tool('openui_local_items'), { items: [localItems[0]] });
    await writeFile(identity, JSON.stringify({ origin, token: 'x'.repeat(43) }));
    await assert.rejects(tool('openui_local_items'), /sign in|unauthorized|authentication|log in/i);
    assert.equal(requests.length, 2, 'invalid identity never reaches the native endpoint');
  } finally { await new Promise(resolve => native.close(resolve)); await gateway.close(); await rm(root, { recursive: true, force: true }); }
});
