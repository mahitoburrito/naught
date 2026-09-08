import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LocalRunnerProjects, LOCAL_PROJECT_CWD } from '../dist/electron/server/services/localRunnerProjects.js';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';

const id = () => `mp-${randomUUID()}`;
const exec = promisify(execFile);
const docker = async args => (await exec('docker', args, { timeout: 20000, maxBuffer: 1024 * 1024 })).stdout.trim();
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'openui-local-projects-')));
  const first = join(root, 'Website, "one" $(literal)'), second = join(root, 'Other project');
  await mkdir(first); await mkdir(second);
  const options = { directory: join(root, 'private-state'), origin: 'https://openui.example', userId: randomUUID(), hostId: 'my-desktop' };
  const projects = new LocalRunnerProjects(options);
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, first, second, options, projects, binding: sessionId => ({ hostId: options.hostId, runnerId: id(), sessionId }) };
}

test('each chat remembers its own local folder across restarts and later moves; existing runners never change folders', async t => {
  const f = await fixture(t), a = id(), b = id(), binding = f.binding(a);
  assert.throws(() => f.projects.plan(binding), /Choose this shared chat/);
  f.projects.choose(a, f.first); f.projects.choose(b, f.second);
  const first = f.projects.plan(binding);
  assert.equal(f.projects.plan(f.binding(b)).path, f.second);
  f.projects.choose(a, f.second);
  assert.deepEqual(f.projects.plan(binding), first, 'an already planned runner is pinned');
  const restored = new LocalRunnerProjects(f.options);
  assert.deepEqual(restored.validate(binding.runnerId), first);
  assert.equal(restored.plan(f.binding(a)).path, f.second, 'a future runner uses the latest explicit choice');
  assert.throws(() => restored.plan({ ...binding, sessionId: b }), /another shared chat/);
  assert.throws(() => restored.plan({ hostId: binding.hostId, runnerId: id() }), /Choose this shared chat/);
  assert.throws(() => restored.plan({ ...binding, hostId: 'another-desktop' }), /Choose this shared chat/);
  for (const change of [{ origin: 'https://another.example' }, { userId: randomUUID() }, { hostId: 'another-desktop' }]) assert.throws(() => new LocalRunnerProjects({ ...f.options, ...change }), /another account/);
  assert.equal((await stat(join(f.options.directory, 'local-projects.json'))).mode & 0o777, 0o600);
});

test('home, shortcuts, missing and replaced roots never silently become an agent project', async t => {
  const f = await fixture(t), session = id(), binding = f.binding(session);
  for (const path of ['/', homedir(), join(f.root, 'missing')]) assert.throws(() => f.projects.choose(session, path));
  const link = join(f.root, 'shortcut'); await symlink(f.first, link);
  assert.throws(() => f.projects.choose(session, link), /shortcut/);
  f.projects.choose(session, f.first); f.projects.plan(binding);
  await rename(f.first, f.first + '-moved'); await mkdir(f.first);
  assert.throws(() => f.projects.validate(binding.runnerId), /moved or changed/);
  f.projects.choose(session, f.first);
  assert.throws(() => f.projects.validate(binding.runnerId), /moved or changed/, 'choosing again does not redirect an old runner');
  assert.equal(f.projects.plan(f.binding(session)).path, f.first);
});

test('real local project mount exchanges saved edits and keeps unrelated host files outside the runner', { timeout: 60000 }, async t => {
  const f = await fixture(t), session = id(), binding = f.binding(session), sandbox = new MultiplayerSandbox();
  f.projects.choose(session, f.first); const project = f.projects.plan(binding);
  await writeFile(join(f.first, 'plan.md'), 'first saved edit');
  await writeFile(join(f.second, 'private.txt'), 'not selected');
  await symlink(join(f.second, 'private.txt'), join(f.first, 'outside-link'));
  try {
    await sandbox.createForLocalProject(binding.runnerId, { theme: 'light', fontSize: 14, instructions: 'Only this project', model: '' }, project);
    const info = await sandbox.validateLocalProject(binding.runnerId, project);
    const run = args => docker(['exec', '--user=1000:1000', info.Id, ...args]);
    assert.equal(await run(['cat', `${LOCAL_PROJECT_CWD}/plan.md`]), 'first saved edit');
    await writeFile(join(f.first, 'plan.md'), 'later local edit');
    assert.equal(await run(['cat', `${LOCAL_PROJECT_CWD}/plan.md`]), 'later local edit');
    await run(['node', '-e', "const fs=require('fs');fs.appendFileSync('/workspace/project/plan.md','\\nagent edit');for(const p of ['/workspace/project/outside-link',process.argv[1],'/var/run/docker.sock']){try{fs.readFileSync(p);throw Error('Outside file exposed')}catch(e){if(e.message==='Outside file exposed')throw e}}", join(f.second, 'private.txt')]);
    assert.equal(await readFile(join(f.first, 'plan.md'), 'utf8'), 'later local edit\nagent edit');
    assert.equal(await readFile(join(f.second, 'private.txt'), 'utf8'), 'not selected');
    assert.ok(!(await readdir(f.first)).some(name => name.startsWith('.openui-project-check-')));
    await rename(f.first, f.first + '-moved'); await mkdir(f.first);
    await assert.rejects(sandbox.validateLocalProject(binding.runnerId, project), /moved or changed/);
    await sandbox.retireRunner(binding.runnerId, info.Id);
    assert.equal(await sandbox.inspectRunner(binding.runnerId), null, 'a missing project cannot block stopping its old runner');
  } finally { sandbox.close(); await sandbox.remove(binding.runnerId); }
});
