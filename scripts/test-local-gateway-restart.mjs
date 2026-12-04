// A person whose saved connection is this computer's own sharing service must
// still have sharing after the app restarts. Nothing used to start that
// service again, so every sharing request answered "unavailable".
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
const require = createRequire(import.meta.url);
const { DesktopConnections } = require('../dist/electron/server/services/desktopConnections.js');

test('a saved connection to the local sharing service starts that service again after a restart', { timeout: 30000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'pane-local-gateway-'));
  const freePort = async () => { const listener = createServer(); await new Promise(r => listener.listen(0, '127.0.0.1', r)); const port = listener.address().port; await new Promise(r => listener.close(r)); return port; };
  const dummy = { close() {}, health: async () => ({ ready: true }) };
  const gatewayPort = await freePort(), port = await freePort();
  // First run: sign in to the local sharing service and keep that connection.
  const gateway = await startMultiplayer({ directory: join(root, 'accounts'), port: gatewayPort, sandbox: dummy });
  const ash = await gateway.store.register({ name: 'Ash', username: 'ash', password: 'Only test accounts here', token: await readFile(gateway.store.setupFile, 'utf8') }, true);
  const connections = new DesktopConnections(join(root, 'connections'));
  await connections.adoptLocal({ origin: `http://localhost:${gatewayPort}`, accountId: ash.user.id, cookie: `openui_multiplayer=${ash.token}`, expiresAt: Date.now() + 86400000, quiet: true }, async () => true);
  assert.equal(connections.active.local, true);
  // Quit: the sharing service stops with the app.
  await gateway.close();
  await assert.rejects(fetch(`http://localhost:${gatewayPort}/api/multiplayer/status`, { signal: AbortSignal.timeout(1000) }));
  // Next launch: only the desktop server starts.
  const base = `http://localhost:${port}`; let logs = '';
  const code = `const { DesktopConnections } = require('./dist/electron/server/services/desktopConnections.js'); const { configureDesktopConnections, startServer } = require('./dist/electron/server/index.js'); configureDesktopConnections(new DesktopConnections(process.env.OPENUI_CONNECTIONS_DIR)); startServer();`;
  const child = spawn(process.execPath, ['-e', code], { cwd: resolve('.'), env: { ...process.env, PORT: String(port), LAUNCH_CWD: root, OPENUI_QUIET: '1', OPENUI_DATA_DIR: join(root, 'desktop'), OPENUI_CONTROL_DIR: join(root, 'control'), OPENUI_CONNECTIONS_DIR: join(root, 'connections'), OPENUI_MULTIPLAYER_DIR: join(root, 'accounts'), OPENUI_RUNNERS_DIR: join(root, 'runners'), OPENUI_MULTIPLAYER_PORT: String(gatewayPort) } });
  child.stdout.on('data', data => logs += data); child.stderr.on('data', data => logs += data);
  const api = path => fetch(base + path, { headers: { Origin: base }, signal: AbortSignal.timeout(8000) });
  try {
    for (let tries = 0; ; tries++) { try { if ((await api('/api/config')).ok) break; } catch {} if (tries > 100) throw new Error('Desktop did not start\n' + logs); await new Promise(r => setTimeout(r, 100)); }
    const status = await api('/api/multiplayer/status');
    assert.equal(status.status, 200, 'sharing answers after a restart\n' + logs.slice(-600));
    assert.equal((await status.json()).needsSetup, false);
    // The saved sign-in still works, so the person is not asked to log in again.
    const me = await api('/api/multiplayer/me');
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.name, 'Ash');
    assert.equal((await api('/api/multiplayer/sessions')).status, 200);
  } finally {
    if (child.exitCode === null) { const end = once(child, 'exit'); child.kill('SIGTERM'); await end; }
    await rm(root, { recursive: true, force: true });
  }
});
