// Pane on a computer that stays on: "serve" runs it without a window and only
// for its own machine; "connect" reaches it through ssh and nothing else.
// A stand-in ssh records how it was called. No real server or agent is used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cli = join(root, 'bin', 'pane-server.cjs');
const electron = createRequire(import.meta.url)('electron');
const freePort = () => new Promise(resolve => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const until = async (check, what, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await check()) return; await new Promise(r => setTimeout(r, 100)); } throw new Error(`Timed out waiting for ${what}`); };
function run(args, { env = {}, node = false } = {}) {
  // The server loads node-pty, which this checkout builds for Electron.
  const child = node ? spawn(process.execPath, [cli, ...args], { env: { ...process.env, ...env } })
    : spawn(electron, [cli, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...env } });
  let output = '';
  child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { output += data; });
  const exit = new Promise(resolve => child.on('exit', code => resolve(code)));
  return { child, exit, output: () => output };
}

test('serve runs Pane without a window, for its own machine only', async t => {
  if (!existsSync(join(root, 'client', 'dist', 'index.html'))) return t.skip('client is not built');
  const temporary = mkdtempSync(join(tmpdir(), 'pane-server-'));
  const port = await freePort();
  const server = run(['serve', '--port', String(port)], { env: { OPENUI_DATA_DIR: join(temporary, 'data'), LAUNCH_CWD: temporary, OPENUI_MULTIPLAYER_DIR: join(temporary, 'multiplayer'), OPENUI_RUNNERS_DIR: join(temporary, 'runners') } });
  try {
    await until(() => server.output().includes('pane-server connect'), 'the server to start');
    const page = await fetch(`http://localhost:${port}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<div id="root">/);
    assert.deepEqual(await (await fetch(`http://localhost:${port}/api/sessions`)).json(), []);
    // A request that names any other host is refused: only ssh from the laptop gets in.
    const other = await new Promise((resolve, reject) => { import('node:http').then(({ request }) => { const r = request({ host: '127.0.0.1', port, path: '/api/sessions', headers: { Host: 'pane.example.com' } }, response => resolve(response.statusCode)); r.on('error', reject); r.end(); }); });
    assert.equal(other, 403);
    // A second server on the same port stops instead of quietly taking another port.
    const second = run(['serve', '--port', String(port)], { env: { OPENUI_DATA_DIR: join(temporary, 'data2'), LAUNCH_CWD: temporary, OPENUI_MULTIPLAYER_DIR: join(temporary, 'multiplayer2'), OPENUI_RUNNERS_DIR: join(temporary, 'runners2') } });
    assert.equal(await second.exit, 1);
    assert.match(second.output(), /already in use/);
  } finally { server.child.kill('SIGTERM'); await server.exit; rmSync(temporary, { recursive: true, force: true }); }
});

test('connect forwards one local port through ssh and refuses anything that is not a host', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'pane-connect-'));
  const port = await freePort();
  const calls = join(temporary, 'calls.txt');
  // Stand-in ssh: note the arguments, then play the forwarded Pane until stopped.
  const ssh = join(temporary, 'ssh');
  writeFileSync(ssh, `#!${process.execPath}\nrequire('node:fs').appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nrequire('node:http').createServer((q, s) => { s.setHeader('Content-Type', 'text/html'); s.end('<div id="root"></div>'); }).listen(${port}, '127.0.0.1');\n`);
  chmodSync(ssh, 0o755);
  try {
    for (const bad of ['-oProxyCommand=touch pwned', 'host;rm -rf', '']) {
      const refused = run(['connect', bad, '--port', String(port), '--no-open'].filter(Boolean), { env: { PANE_SSH: ssh }, node: true });
      assert.equal(await refused.exit, 1, `"${bad}" must be refused`);
    }
    assert.equal(existsSync(calls), false, 'ssh never starts for a bad host');
    const link = run(['connect', 'me@my-server', '--port', String(port), '--no-open'], { env: { PANE_SSH: ssh }, node: true });
    await until(() => link.output().includes('Connected.'), 'the link to come up');
    assert.deepEqual(JSON.parse(readFileSync(calls, 'utf8').trim()), ['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', '-L', `127.0.0.1:${port}:127.0.0.1:${port}`, '--', 'me@my-server']);
    assert.match(link.output(), new RegExp(`http://localhost:${port}`));
    link.child.kill('SIGINT'); await link.exit;
    // With something already on the port, connect says so instead of fighting over it.
    const taken = createServer((q, s) => { s.setHeader('Content-Type', 'text/html'); s.end('x'); });
    await new Promise(resolve => taken.listen(port, '127.0.0.1', resolve));
    const blocked = run(['connect', 'me@my-server', '--port', String(port), '--no-open'], { env: { PANE_SSH: ssh }, node: true });
    assert.equal(await blocked.exit, 1);
    assert.match(blocked.output(), /already answers on port/);
    await new Promise(resolve => taken.close(resolve));
  } finally { rmSync(temporary, { recursive: true, force: true }); }
});

test('service prints a unit that restarts the server', async () => {
  const unit = run(['service', '--port', '7999'], { node: true });
  assert.equal(await unit.exit, 0);
  assert.match(unit.output(), /ExecStart=.*pane-server\.cjs serve --port 7999/);
  assert.match(unit.output(), /Restart=on-failure/);
});
