import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncthingRelease, extractSyncthingRelease, ensureSyncthing } from '../dist/electron/server/services/syncthingInstall.js';

test('installer refuses unknown builds and unverified bytes before extracting anything', () => {
  assert.throws(() => syncthingRelease('other', 'x64'), /not available/);
  assert.throws(() => extractSyncthingRelease(Buffer.from('untrusted archive'), syncthingRelease()), /security check/);
});

test('official release installs without a shell, reuses its cache, and repairs a modified executable', { timeout: 90000, skip: process.env.OPENUI_TEST_DOWNLOADS !== '1' && 'Opt in with OPENUI_TEST_DOWNLOADS=1' }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openui-install-test-'));
  const originalFetch = globalThis.fetch; let downloads = 0;
  globalThis.fetch = (...args) => { downloads++; return originalFetch(...args); };
  try {
    const binary = await ensureSyncthing(directory);
    assert.match(execFileSync(binary, ['--version'], { encoding: 'utf8' }), /syncthing v2\.1\.3/);
    assert.match(await readFile(join(binary, '..', 'LICENSE.txt'), 'utf8'), /Mozilla Public License/);
    assert.equal(await ensureSyncthing(directory), binary); assert.equal(downloads, 1);
    await writeFile(binary, 'Modified executable; must never run');
    assert.equal(await ensureSyncthing(directory), binary); assert.equal(downloads, 2);
    assert.match(execFileSync(binary, ['--version'], { encoding: 'utf8' }), /syncthing v2\.1\.3/);
  } finally { globalThis.fetch = originalFetch; await rm(directory, { recursive: true, force: true }); }
});
