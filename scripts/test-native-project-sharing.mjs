import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, lstat, realpath, symlink, link, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { selectedProjectItem } from '../dist/electron/server/services/localRunnerProjects.js';
import { publishFromAgentDesktop } from '../dist/electron/server/services/desktopPublishing.js';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';

test('an agent can publish only a regular item inside its pinned chosen project', async t => {
  const root = await mkdtemp(join(tmpdir(), 'openui-project-paths-')); t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(await realpath(root), 'project'); await mkdir(path);
  const stat = await lstat(path, { bigint: true }), project = { path, device: stat.dev.toString(), inode: stat.ino.toString() };
  await writeFile(join(path, 'plan.md'), 'Only this file'); await writeFile(join(root, 'private.md'), 'Outside');
  await mkdir(join(path, 'docs')); await writeFile(join(path, '.env'), 'Fake secret');
  await symlink(root, join(path, 'outside')); await symlink(join(path, 'docs'), join(path, 'shortcut'));
  await link(join(root, 'private.md'), join(path, 'hard.md'));
  assert.equal(selectedProjectItem(project, 'plan.md', 'file').path, join(path, 'plan.md'));
  assert.equal(selectedProjectItem(project, '/workspace/project/plan.md', 'file').path, join(path, 'plan.md'));
  assert.equal(selectedProjectItem(project, '.', 'folder').path, path);
  for (const [item, kind] of [['../private.md','file'],['/etc/passwd','file'],[join(path,'plan.md'),'file'],['outside/private.md','file'],['shortcut','folder'],['shortcut/thing.md','file'],['.env','file'],['hard.md','file'],['docs/../plan.md','file'],['docs\\plan.md','file']]) assert.throws(() => selectedProjectItem(project, item, kind), undefined, item);
  await rename(path, path + '-old'); await mkdir(path);
  assert.throws(() => selectedProjectItem(project, '.', 'folder'), /project moved or changed/);
});

test('native publishing checks each step and never sends a grant after its deadline', async () => {
  const requests = [], id = `item-${randomUUID()}`; let checks = 0;
  const account = { origin: 'http://localhost:4000', request: async (path, method, body) => { requests.push({ path, body }); return path.includes('intents') ? { userId: 'owner' } : { id }; } };
  const sync = { publish: async (input, register) => { assert.equal(input.path, '/chosen/plan.md'); await register({ name: 'plan.md', kind: 'file' }); return id; } };
  const input = { path: '/chosen/plan.md', kind: 'file', userId: 'recipient' }, deadline = Date.now() + 30000;
  await publishFromAgentDesktop(sync, account, input, deadline, () => { checks++; });
  assert.equal(checks, 3); assert.deepEqual(requests.map(x => x.path), ['/agent-native-publish-intents','/items/agent-register',`/items/${id}/agent-send`]);
  assert.ok(requests.every(x => x.body.agentDeadline === deadline && !JSON.stringify(x).includes('/chosen')));
  requests.length = 0; checks = 0;
  await assert.rejects(publishFromAgentDesktop(sync, account, input, deadline, () => { if (++checks === 3) throw new Error('The account changed'); }), /account changed/);
  assert.equal(requests.length, 2, 'an account change before sending creates no recipient grant');
  requests.length = 0;
  await assert.rejects(publishFromAgentDesktop(sync, account, input, Date.now() - 1, () => {}), /expired/);
  assert.equal(requests.length, 0);
});

test('file sharing mutations enforce live agent permission, deadline, and the file owner', async t => {
  const root = await mkdtemp(join(tmpdir(), 'openui-file-agent-routes-'));
  const gateway = await startMultiplayer({ port: 0, directory: root, sandbox: { close() {} }, nativeSync: { binary: async () => { throw new Error('No engine in route permission test'); } } });
  t.after(async () => { await gateway.close(); await rm(root, { recursive: true, force: true }); });
  const origin = `http://localhost:${gateway.port}`, password = 'only route test accounts';
  const ash = await gateway.store.register({ username: 'ash', name: 'Ash', password, token: await readFile(gateway.store.setupFile, 'utf8') }, true);
  const mahit = await gateway.store.register({ username: 'mahit', name: 'Mahit', password, token: gateway.store.invite('Mahit').token }, false);
  const id = `item-${randomUUID()}`;
  gateway.store.state.items = { [id]: { userId: mahit.user.id, name: 'plan.md', kind: 'file', sourcePath: join(root,'plan.md'), createdAt: Date.now(), sharedWith: {} } }; gateway.store.save();
  const call = async (user, path, input) => {
    const response = await fetch(origin + '/api/multiplayer' + path, { method: 'POST', headers: { Origin: origin, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
    return { status: response.status, data: await response.json() };
  };
  const body = { kind: 'file', userId: ash.user.id, agentDeadline: Date.now() + 90000 };
  assert.equal((await call(mahit, '/agent-native-publish-intents', body)).status, 403);
  gateway.store.issueAutomation(mahit.user, ['share']);
  assert.equal((await call(mahit, '/agent-native-publish-intents', body)).status, 200);
  assert.equal((await call(mahit, `/items/${id}/agent-send`, { ...body, agentDeadline: Date.now() - 1 })).status, 409);
  gateway.store.revokeAutomation(mahit.user.id);
  assert.equal((await call(mahit, '/items/agent-register', body)).status, 403);
  assert.equal((await call(mahit, `/items/${id}/agent-send`, body)).status, 403);
  assert.equal(gateway.store.state.items[id].sharedWith[ash.user.id], undefined);
  gateway.store.issueAutomation(mahit.user, ['share']);
  const sent = await call(mahit, `/items/${id}/agent-send`, body); assert.equal(sent.status, 200); assert.ok(sent.data.notificationId);
  assert.equal(gateway.store.state.items[id].sharedWith[ash.user.id], 'prompt');
  gateway.store.issueAutomation(ash.user, ['share']);
  assert.equal((await call(ash, `/items/${id}/agent-send`, { ...body, userId: mahit.user.id })).status, 403, 'viewing the file does not transfer ownership');
});
