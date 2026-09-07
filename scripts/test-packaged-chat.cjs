const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const { createServer } = require('node:net');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
(async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'openui-packaged-chat-'));
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  const bundle = resolve('release/mac-arm64/OpenUI.app');
  const child = spawn(join(bundle, 'Contents/MacOS/OpenUI'), [join(bundle, 'Contents/Resources/app.asar/dist/electron/server/index.js')], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', LAUNCH_CWD: temporary, PORT: String(port), OPENUI_QUIET: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = ''; child.stdout.on('data', value => log += value); child.stderr.on('data', value => log += value);
  try {
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 10_000;
    let html;
    while (Date.now() < deadline) {
      try { const response = await fetch(base); if (response.ok) { html = await response.text(); break; } } catch {}
      if (child.exitCode !== null) throw new Error(log);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(html, log || 'Packaged server did not start');
    const expected = readFileSync('client/dist/index.html', 'utf8').match(/\/assets\/[^" ]+\.(js|css)/g);
    for (const asset of expected) {
      assert.ok(html.includes(asset), `Packaged HTML is stale: ${asset}`);
      assert.equal((await fetch(`${base}${asset}`)).status, 200);
    }
    assert.deepEqual(await (await fetch(`${base}/api/sessions`)).json(), []);
    console.log('Packaged app check passed: isolated server, current chat assets, and no agent sessions.');
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => {
      if (child.exitCode !== null) return resolve();
      const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
      child.once('exit', () => { clearTimeout(timer); resolve(); });
    });
    rmSync(temporary, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
