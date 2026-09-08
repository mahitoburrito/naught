import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, symlink, unlink } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { MultiplayerStore } from '../dist/electron/server/services/multiplayerStore.js';

test('named file/folder sharing scopes paths, updates saved versions, persists grants and revokes future reads', { timeout: 20000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openui-items-'));
  const folder = join(directory, 'chosen-project'); await mkdir(folder);
  const plan = join(folder, 'plan with spaces.md');
  await writeFile(plan, 'Ash first version');
  await writeFile(join(directory, 'outside.txt'), 'PRIVATE OUTSIDE ROOT');
  await writeFile(join(folder, '.env'), 'SECRET=DO_NOT_SHARE');
  await writeFile(join(folder, 'key.pem'), 'PRIVATE KEY');
  await mkdir(join(folder, 'src')); await writeFile(join(folder, 'src', 'app.txt'), 'Inside project');
  await mkdir(join(folder, '.git')); await writeFile(join(folder, '.git', 'config'), 'PRIVATE GIT');
  await symlink(join(directory, 'outside.txt'), join(folder, 'outside-link.txt'));
  await symlink(directory, join(folder, 'outside-directory'));
  if (process.platform !== 'win32') await promisify(execFile)('mkfifo', [join(folder, 'named-pipe')]);
  await writeFile(join(folder, 'page.html'), '<script>alert("never run")</script>');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64');
  await writeFile(join(folder, 'image.png'), png);
  const runtime = await startMultiplayer({ directory: join(directory, 'accounts'), port: 0, sandbox: { close() {} } });
  const { store } = runtime;
  const base = `http://localhost:${runtime.port}`;
  const register = async (name, setup = false) => store.register({ username: name.toLowerCase(), name, password: 'Private test accounts only', token: setup ? await readFile(store.setupFile, 'utf8') : store.invite(name).token }, setup);
  const ash = await register('Ash', true), mahit = await register('Mahit'), outsider = await register('Outsider');
  const request = (user, path, method = 'GET', body, headers = {}) => fetch(`${base}/api/multiplayer${path}`, {
    method, headers: { Origin: base, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = async (...args) => { const response = await request(...args); const data = await response.json(); assert.ok(response.ok, JSON.stringify(data)); return data; };
  const identity = join(directory, 'tool.json');
  const tool = async (name, args) => {
    const { stdout } = await promisify(execFile)(process.execPath, ['bin/openui-control.js', 'multiplayer', name, JSON.stringify(args)], {
      env: { ...process.env, OPENUI_MULTIPLAYER_IDENTITY: identity, OPENUI_SESSION_ID: '', OPENUI_MULTIPLAYER_SESSION_ID: '' },
    });
    return JSON.parse(stdout).data;
  };
  const enable = async scopes => { const token = store.issueAutomation(ash.user, scopes); await writeFile(identity, JSON.stringify({ origin: base, token: token.token }), { mode: 0o600 }); };
  try {
    const privateFile = await json(ash, '/items/publish', 'POST', { path: plan, kind: 'file' });
    assert.equal(privateFile.area, 'private'); assert.equal(privateFile.sourcePath, undefined);
    assert.deepEqual(await json(mahit, '/items'), []);
    assert.equal((await request(mahit, '/items/publish', 'POST', { path: plan, kind: 'file' })).status, 403);
    assert.equal((await request(ash, '/items/publish', 'POST', { path: homedir(), kind: 'folder' })).status, 400);
    assert.equal((await request(ash, '/items/publish', 'POST', { path: join(folder, '.env'), kind: 'file' })).status, 400);
    assert.equal((await request(ash, '/items/publish', 'POST', { path: join(folder, 'outside-link.txt'), kind: 'file' })).status, 400);

    await enable(['read']);
    const forbidden = await tool('openui_share', { items: [{ kind: 'file', path: plan }], with: ['mahit'] });
    assert.equal(forbidden.shared.length, 0); assert.match(forbidden.failed[0].error, /switched off/);
    assert.deepEqual(await json(mahit, '/items'), []);
    await enable(['share']);
    const shared = await tool('openui_share', { items: [{ kind: 'file', path: plan }], with: ['mahit'], message: 'Keep this plan handy' });
    assert.deepEqual(shared.failed, []); assert.equal(shared.shared[0].id, privateFile.id);
    const fileId = shared.shared[0].id;
    const item = await json(mahit, `/items/${fileId}`);
    assert.equal(item.kind, 'file'); assert.equal(item.entries.length, 1); assert.equal(item.sourcePath, undefined);
    assert.equal(JSON.stringify(item).includes(directory), false);
    assert.equal((await json(mahit, '/notifications'))[0].kind, 'item');
    assert.equal((await json(mahit, '/notifications'))[0].sessionId, fileId);
    await tool('openui_share', { items: [{ kind: 'file', path: plan }], with: ['mahit'], message: 'Keep this plan handy' });
    assert.equal((await json(mahit, '/notifications')).length, 1, 'one unread notification for retries');
    assert.equal(new MultiplayerStore(store.directory).canAccessResource(mahit.user, fileId), true);

    const path = encodeURIComponent('plan with spaces.md');
    const first = await request(mahit, `/items/${fileId}/preview?path=${path}`);
    const etag = first.headers.get('etag'); assert.equal((await first.json()).text, 'Ash first version');
    assert.equal((await request(mahit, `/items/${fileId}/preview?path=${path}`, 'GET', undefined, { 'If-None-Match': etag })).status, 304);
    await writeFile(plan, 'Ash second version');
    const next = await request(mahit, `/items/${fileId}/preview?path=${path}`, 'GET', undefined, { 'If-None-Match': etag });
    assert.equal(next.status, 200); assert.equal((await next.json()).text, 'Ash second version');
    assert.equal((await tool('item_read', { id: fileId })).text, 'Ash second version');
    for (const bad of ['../outside.txt', 'src/app.txt', '.env', plan, '/etc/passwd', '..\\outside.txt']) {
      assert.equal((await request(mahit, `/items/${fileId}/content?path=${encodeURIComponent(bad)}`)).status, 404, bad);
    }
    assert.equal((await request(outsider, `/items/${fileId}`)).status, 404);
    assert.equal((await request(outsider, `/items/${fileId}/content?path=${path}`)).status, 404);
    assert.equal((await request(mahit, `/items/${fileId}/send`, 'POST', { userId: outsider.user.id })).status, 403);
    assert.equal((await request(mahit, `/sessions/${fileId}/prompt`, 'POST', { text: 'Do not run' })).status, 403, 'file grants cannot prompt a host agent');

    const folderShared = await tool('openui_share', { items: [{ kind: 'folder', path: folder }], with: ['mahit'] });
    assert.deepEqual(folderShared.failed, []); const folderId = folderShared.shared[0].id;
    const inventory = await json(mahit, `/items/${folderId}`);
    assert.deepEqual(inventory.entries.map(entry => entry.path), ['image.png', 'page.html', 'plan with spaces.md', 'src/app.txt']);
    assert.equal(JSON.stringify(inventory).includes('PRIVATE'), false);
    for (const bad of ['../outside.txt', 'outside-link.txt', 'outside-directory/outside.txt', '.env', '.git/config', 'key.pem', 'named-pipe']) {
      assert.equal((await request(mahit, `/items/${folderId}/content?path=${encodeURIComponent(bad)}`)).status, 404, bad);
    }
    const download = await request(mahit, `/items/${folderId}/content?path=page.html`);
    assert.equal(download.headers.get('content-type'), 'application/octet-stream'); assert.match(download.headers.get('content-disposition'), /^attachment;/);
    assert.equal(await download.text(), '<script>alert("never run")</script>');
    assert.equal((await request(mahit, `/items/${folderId}/content?path=page.html&inline=1`)).status, 400);
    const image = await request(mahit, `/items/${folderId}/content?path=image.png&inline=1`);
    assert.equal(image.headers.get('content-type'), 'image/png'); assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    await writeFile(join(folder, 'new.txt'), 'A later addition');
    assert.ok((await json(mahit, `/items/${folderId}`)).entries.some(entry => entry.path === 'new.txt'));
    await unlink(join(folder, 'new.txt'));
    assert.ok(!(await json(mahit, `/items/${folderId}`)).entries.some(entry => entry.path === 'new.txt'));
    await json(mahit, '/layout', 'PUT', { positions: { [folderId]: { x: 20, y: 30 } }, areas: { [folderId]: 'shared' } });
    assert.deepEqual(store.user(mahit.user.id).layout[folderId], { x: 20, y: 30 });
    assert.equal(store.user(ash.user.id).layout, undefined);

    await unlink(plan); await symlink(join(directory, 'outside.txt'), plan);
    assert.equal((await request(mahit, `/items/${fileId}/content?path=${path}`)).status, 404, 'a later symlink cannot expose other files');
    await tool('openui_revoke', { id: fileId, with: 'mahit' });
    assert.equal((await request(mahit, `/items/${fileId}/preview?path=${path}`, 'GET', undefined, { 'If-None-Match': etag })).status, 404);
    await tool('openui_revoke', { id: folderId, with: 'mahit' });
    assert.deepEqual(await json(mahit, '/items'), []); assert.deepEqual(await json(mahit, '/notifications'), []);
    assert.equal((await json(ash, '/items')).every(item => item.area === 'private'), true);
    assert.equal((await request(mahit, `/items/${folderId}`, 'DELETE')).status, 404);
    await enable(['share', 'manage']); await tool('item_remove', { id: folderId });
    assert.equal((await request(ash, `/items/${folderId}`)).status, 404);
    assert.equal(await readFile(join(folder, 'src', 'app.txt'), 'utf8'), 'Inside project', 'removing a card leaves source files alone');
  } finally { await runtime.close(); await rm(directory, { recursive: true, force: true }); }
});
