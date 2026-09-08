import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, access } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
const exec = promisify(execFile), require = createRequire(import.meta.url), asar = require('@electron/asar');
const hash = data => createHash('sha256').update(data).digest('hex');

/** Test-only boot wrapper. The production archive remains byte-for-byte
 * unchanged, while all profile paths, bundle identity and links are isolated. */
export async function packagedDesktop(bundle, source, root) {
  bundle = resolve(bundle); source = resolve(source);
  const archive = join(bundle, 'Contents/Resources/app.asar'), fingerprint = hash(await readFile(archive));
  const packaged = JSON.parse(asar.extractFile(archive, 'package.json').toString()), expected = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'));
  assert.equal(packaged.version, expected.version); assert.equal(packaged.main, expected.main);
  const files = [];
  for (const entry of asar.listPackage(archive)) {
    const name = entry.replace(/^\//, '');
    if (!/^(dist\/|client\/dist\/|resources\/multiplayer\/|bin\/openui-)/.test(name) || asar.statFile(archive, name).files) continue;
    assert.equal(hash(asar.extractFile(archive, name)), hash(await readFile(join(source, name))), `Packaged code or UI is stale: ${name}`); files.push(name);
  }
  assert.ok(files.includes('dist/electron/server/services/nativeToolPage.js'));
  assert.ok(files.includes('dist/electron/server/services/desktopLocalRunners.js'));
  const info = JSON.parse((await exec('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(bundle, 'Contents/Info.plist')])).stdout);
  assert.equal(info.CFBundleIdentifier, 'com.openui.desktop');
  assert.equal(info.CFBundleExecutable, 'OpenUI');
  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
  const wire = await require('@electron/fuses').getCurrentFuseWire(bundle);
  assert.equal(wire[5], 48, 'This test boot wrapper requires Electron’s default app-folder loading');
  const testBundle = join(root, 'OpenUI Verification.app');
  await exec('/usr/bin/ditto', [bundle, testBundle]);
  const resources = join(testBundle, 'Contents/Resources'), codeRoot = join(resources, 'production.asar');
  await rename(join(resources, 'app.asar'), codeRoot);
  try { await access(join(resources, 'app.asar.unpacked')); await rename(join(resources, 'app.asar.unpacked'), join(resources, 'production.asar.unpacked')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const appRoot = join(resources, 'app'); await mkdir(appRoot);
  await writeFile(join(appRoot, 'package.json'), JSON.stringify({ name: 'openui-verification', productName: 'OpenUI Verification', version: packaged.version, main: 'native.cjs' }));
  // Electron locates the packaged Helper executables using CFBundleName.
  // Preserve it; isolate the test with its bundle ID, display name and profile.
  Object.assign(info, { CFBundleIdentifier: 'com.openui.desktop.verification', CFBundleDisplayName: 'OpenUI Verification', CFBundleURLTypes: [{ CFBundleURLName: 'OpenUI Verification', CFBundleURLSchemes: ['openui-run-here-test'] }] });
  delete info.ElectronAsarIntegrity; // Only the test wrapper is unarchived.
  const json = join(root, 'test-info.json'); await writeFile(json, JSON.stringify(info));
  await exec('/usr/bin/plutil', ['-convert', 'xml1', '-o', join(testBundle, 'Contents/Info.plist'), json]);
  return { codeRoot, fixture: join(appRoot, 'native.cjs'), executable: join(testBundle, 'Contents/MacOS/OpenUI'), async seal() { await exec('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', testBundle]); assert.equal(hash(await readFile(codeRoot)), fingerprint); }, evidence: { bundle, version: packaged.version, archiveSha256: fingerprint, checkedFiles: files.length, productionArchiveUnchanged: true, testOnlyChanges: ['separate bundle identity and link scheme', 'isolated boot wrapper and profile', 'scripted picker/login/model; real packaged modules'] } };
}
