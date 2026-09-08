import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, link, unlink, readdir, realpath } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { SharedFileBridge } from '../dist/electron/server/services/sharedFileBridge.js';

test('checked copies preserve conflicts, exclude unsafe files, resume and stop if a folder was replaced', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'openui-bridge-')));
  const local = join(root, 'local'), stage = join(root, 'stage'), journal = join(root, 'state', 'journal.json');
  await mkdir(local); await mkdir(stage);
  try {
    await writeFile(join(local, 'plan.txt'), 'Ash first');
    await writeFile(join(local, '.env'), 'PRIVATE');
    await writeFile(join(root, 'secret'), 'DO NOT COPY');
    await symlink(join(root, 'secret'), join(local, 'shortcut'));
    await link(join(root, 'secret'), join(local, 'hardlink'));
    const bridge = new SharedFileBridge(local, stage, journal);
    let status = bridge.tick(); assert.equal(status.changed, 1); assert.deepEqual(status.blocked.sort(), ['hardlink', 'shortcut']);
    await assert.rejects(readFile(join(stage, '.env'))); await assert.rejects(readFile(join(stage, 'hardlink')));
    await writeFile(join(stage, 'plan.txt'), 'Mahit changed'); bridge.tick();
    assert.equal(await readFile(join(local, 'plan.txt'), 'utf8'), 'Mahit changed');
    const versions = await readdir(join(root, 'state', 'versions'));
    assert.ok((await Promise.all(versions.map(name => readFile(join(root, 'state', 'versions', name), 'utf8')))).includes('Ash first'));
    await writeFile(join(local, 'plan.txt'), 'Ash independent'); await writeFile(join(stage, 'plan.txt'), 'Mahit independent');
    assert.deepEqual(bridge.tick().conflicts, ['plan.txt']);
    assert.equal(await readFile(join(local, 'plan.txt'), 'utf8'), 'Ash independent'); assert.equal(await readFile(join(stage, 'plan.txt'), 'utf8'), 'Mahit independent');
    const resumed = new SharedFileBridge(local, stage, journal); assert.deepEqual(resumed.tick().conflicts, ['plan.txt']);
    await writeFile(join(local, 'plan.txt'), 'Mahit independent'); resumed.tick();
    await unlink(join(stage, 'plan.txt')); resumed.tick(); await assert.rejects(readFile(join(local, 'plan.txt')));
    await mkdir(join(stage, 'src')); await writeFile(join(stage, 'src', 'new.txt'), 'Later addition'); resumed.tick();
    assert.equal(await readFile(join(local, 'src', 'new.txt'), 'utf8'), 'Later addition');
    // A hostile peer's link cannot make a local write escape the root.
    await symlink(root, join(stage, 'outside')); resumed.tick(); await assert.rejects(readFile(join(local, 'outside')));
    await writeFile(join(local, '__proto__'), 'A valid filename'); resumed.tick();
    assert.equal(await readFile(join(stage, '__proto__'), 'utf8'), 'A valid filename');
    const marker = (await readdir(stage)).find(name => name.endsWith('.marker')); await unlink(join(stage, marker));
    assert.throws(() => resumed.tick(), /marker is missing/);
    assert.equal(await readFile(join(local, 'src', 'new.txt'), 'utf8'), 'Later addition');
    assert.throws(() => new SharedFileBridge(homedir(), stage, join(root, 'bad.json')), /one project/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('one-file binding never adopts siblings or incoming extra files', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'openui-one-file-'))); const local = root, stage = join(root, '.openui-helper', 'stage');
  await mkdir(stage, { recursive: true });
  try {
    await writeFile(join(local, 'chosen.md'), 'chosen'); await writeFile(join(local, 'sibling.txt'), 'PRIVATE');
    const bridge = new SharedFileBridge(local, stage, join(root, 'state', 'journal.json'), 'chosen.md'); bridge.tick();
    assert.throws(() => new SharedFileBridge(local, stage, join(root, 'folder.json')), /must be separate/);
    await assert.rejects(readFile(join(stage, 'sibling.txt')));
    assert.deepEqual((await readdir(stage)).filter(name => !name.startsWith('.openui')), ['chosen.md']);
    await writeFile(join(stage, 'extra.txt'), 'Remote extra'); await writeFile(join(stage, 'chosen.md'), 'Later chosen'); bridge.tick();
    assert.equal(await readFile(join(local, 'chosen.md'), 'utf8'), 'Later chosen'); await assert.rejects(readFile(join(local, 'extra.txt')));
  } finally { await rm(root, { recursive: true, force: true }); }
});
