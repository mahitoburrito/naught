import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, chmod, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { request as httpRequest } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MultiplayerTunnel } from '../dist/electron/server/services/multiplayerTunnel.js';
import { readFixedLink, saveFixedLink, fixedLinkRuntime } from '../dist/electron/server/services/fixedMultiplayerLink.js';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
const { setupRemoteLink } = createRequire(import.meta.url)('../bin/openui-remote-link.cjs');
const until = async (fn, message = 'condition', timeout = 8000) => { const end = Date.now() + timeout; while (Date.now() < end) { if (await fn()) return; await new Promise(r => setTimeout(r, 20)); } throw Error(message); };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'openui-fixed-link-')), binary = join(directory, 'cloudflared-fixture.cjs');
  const credentials = { AccountTag: 'a'.repeat(32), TunnelID: randomUUID(), TunnelSecret: randomBytes(32).toString('base64') };
  await writeFile(binary, `#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');const root=__dirname,args=process.argv.slice(2);
fs.appendFileSync(path.join(root,'commands'),JSON.stringify({args,pid:process.pid,env:Object.keys(process.env).filter(k=>k.startsWith('TUNNEL_')||k.startsWith('CF_')||k.startsWith('CLOUDFLARE_'))})+'\\n');
if(args.includes('create')){fs.writeFileSync(args[args.indexOf('--credentials-file')+1],JSON.stringify(${JSON.stringify(credentials)}),{mode:0o600});if(fs.existsSync(path.join(root,'lose-create-reply'))){fs.unlinkSync(path.join(root,'lose-create-reply'));process.exit(1);}process.exit(0);}
if(args.includes('route')){if(fs.existsSync(path.join(root,'dns-fails')))process.exit(1);process.exit(0);}
if(args.includes('run')){fs.appendFileSync(path.join(root,'pids'),process.pid+'\\n');if(fs.existsSync(path.join(root,'ignore-term')))process.on('SIGTERM',()=>{});console.log('Registered tunnel connection');setInterval(()=>{},1000);}
else process.exit(1);
`, { mode: 0o700 });
  const pids = async () => (await readFile(join(directory, 'pids'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
  t.after(async () => { for (const pid of await pids()) if (alive(pid)) process.kill(pid, 'SIGKILL'); await until(async () => (await pids()).every(pid => !alive(pid)), 'fixture connectors did not exit'); await rm(directory, { recursive: true, force: true }); });
  const config = { version: 1, hostname: 'openui.example.com', enabled: true, credentials };
  return { directory, binary, credentials, config, pids, options: { directory, binary, pollMs: 20, retryMs: 20, connectTimeoutMs: 5000, stopTimeoutMs: 60 }, commands: async () => (await readFile(join(directory, 'commands'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(JSON.parse) };
}

test('fixed link retries its connector and app restart with the same address; explicit Close stays closed', async t => {
  const f = await fixture(t);
  const addresses = []; let port = 21001;
  const tunnel = new MultiplayerTunnel(() => port, origin => addresses.push(origin), f.options); t.after(() => tunnel.close()); tunnel.watch();
  await new Promise(r => setTimeout(r, 80)); assert.deepEqual(await f.pids(), []);
  saveFixedLink(f.directory, f.config);
  await until(() => tunnel.status().active);
  const first = (await f.pids())[0]; process.kill(first, 'SIGTERM');
  await until(async () => (await f.pids()).length >= 2 && tunnel.status().active, 'connector recovery').catch(async error => { throw Error(error.message + ': ' + JSON.stringify({ status: tunnel.status(), pids: await f.pids(), commands: await f.commands() })); });
  assert.equal((await f.pids()).filter(alive).length, 1, 'only the replacement connector stays alive');
  assert.deepEqual(addresses, ['https://openui.example.com'], 'connector recovery does not change the URL or invalidate its login');
  const config = JSON.parse(await readFile(join(f.directory, 'remote-link-runtime.json'), 'utf8'));
  assert.deepEqual(config.ingress, [{ hostname: 'openui.example.com', service: 'http://127.0.0.1:21001' }, { service: 'http_status:404' }]);
  assert.equal((await stat(join(f.directory, 'remote-link.json'))).mode & 0o777, 0o600);
  tunnel.close(); await until(async () => (await f.pids()).every(pid => !alive(pid)));
  assert.equal(readFixedLink(f.directory).enabled, true);
  port = 21002;
  const reopened = new MultiplayerTunnel(() => port, origin => addresses.push(origin), f.options); t.after(() => reopened.close()); reopened.watch();
  await until(() => reopened.status().active);
  assert.equal(JSON.parse(await readFile(join(f.directory, 'remote-link-runtime.json'), 'utf8')).ingress[0].service, 'http://127.0.0.1:21002');
  reopened.stop(); await until(async () => (await f.pids()).every(pid => !alive(pid)));
  assert.equal(readFixedLink(f.directory).enabled, false); reopened.close();
  const count = (await f.pids()).length;
  const stopped = new MultiplayerTunnel(() => port, () => {}, f.options); t.after(() => stopped.close()); stopped.watch();
  await new Promise(r => setTimeout(r, 100)); assert.equal(stopped.status().active, false); assert.equal((await f.pids()).length, count);
  assert.equal(await stopped.start(), 'https://openui.example.com'); assert.equal(readFixedLink(f.directory).enabled, true);
  assert.ok((await f.commands()).every(row => !row.args.join(' ').includes(f.credentials.TunnelSecret) && !row.args.includes('--token') && row.env.length === 0));
});

test('a broken private setup cannot fall back to a temporary public URL, and an ignored stop is reaped', async t => {
  const f = await fixture(t); saveFixedLink(f.directory, f.config); await writeFile(join(f.directory, 'ignore-term'), 'yes');
  const tunnel = new MultiplayerTunnel(() => 22001, () => {}, f.options); t.after(() => tunnel.close()); tunnel.watch();
  await until(() => tunnel.status().active);
  await chmod(join(f.directory, 'remote-link.json'), 0o644);
  await until(() => !!tunnel.status().error);
  await until(async () => (await f.pids()).every(pid => !alive(pid)), 'ignored SIGTERM must receive a bounded forced stop');
  await assert.rejects(tunnel.start(), /saved remote link/);
  assert.equal((await f.commands()).filter(row => row.args.includes('run')).length, 1);
  assert.equal(tunnel.origin, ''); assert.equal(JSON.stringify(tunnel.status()).includes(f.credentials.TunnelSecret), false);
  assert.throws(() => fixedLinkRuntime(f.directory, f.config, 0), /gateway has not started/);
});

test('one-time setup resumes a saved creation after a lost reply or DNS failure without replacing DNS', async t => {
  const f = await fixture(t), certificate = join(f.directory, 'cert.pem'); await writeFile(certificate, 'Only a fixture');
  await writeFile(join(f.directory, 'lose-create-reply'), 'yes');
  const options = { directory: f.directory, binary: f.binary, certificate, nonInteractive: true };
  await assert.rejects(setupRemoteLink('openui.example.com', options), /Creating/);
  await writeFile(join(f.directory, 'dns-fails'), 'yes');
  await assert.rejects(setupRemoteLink('openui.example.com', options), /Connecting/);
  assert.equal(readFixedLink(f.directory), undefined, 'do not enable the address until DNS is ready');
  await rm(join(f.directory, 'dns-fails'));
  const done = await setupRemoteLink('openui.example.com', options);
  assert.deepEqual(done, { address: 'https://openui.example.com/multiplayer', saved: true, reconnectsWithOpenUI: true });
  assert.equal((await f.commands()).filter(row => row.args.includes('create')).length, 1);
  assert.ok((await f.commands()).every(row => !row.args.includes('--overwrite-dns') && row.env.length === 0));
  assert.equal(JSON.stringify(done).includes(f.credentials.TunnelSecret), false);
  const before = (await f.commands()).length; await rm(certificate);
  await setupRemoteLink('openui.example.com', options); assert.equal((await f.commands()).length, before, 'a saved setup needs no new Cloudflare sign-in');
  await assert.rejects(setupRemoteLink('other.example.com', options), /already has a link/);
});

test('fixed gateway restart keeps account access and hostname checks while exposing no native file API or tunnel secret', async t => {
  const f = await fixture(t); saveFixedLink(f.directory, f.config);
  const sandbox = { close() {}, health: async () => ({ ready: true }) };
  let runtime = await startMultiplayer({ port: 0, directory: f.directory, sandbox, tunnel: f.options }); t.after(async () => runtime.close());
  const user = await runtime.store.register({ username: 'host-test', name: 'Host', password: randomBytes(32).toString('base64url'), token: await readFile(runtime.store.setupFile, 'utf8') }, true);
  const headers = { Host: 'openui.example.com', Origin: 'https://openui.example.com', Cookie: `openui_multiplayer=${user.token}` };
  // Native HTTP preserves Host exactly like cloudflared. Browser fetch does not
  // allow callers to replace that header with another origin.
  const request = (path, options = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port: runtime.port, path, method: options.method || 'GET', headers: { ...headers, ...options.headers } }, res => {
      const chunks = []; res.on('data', chunk => chunks.push(chunk)); res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
    }); req.on('error', reject); req.end(options.body);
  });
  await until(() => runtime.store.state.publicOrigin === 'https://openui.example.com');
  const response = await request('/api/multiplayer/me'); assert.equal(response.status, 200, await response.clone().text());
  const me = await response.json();
  assert.equal(me.connection.fixed, true); assert.equal(me.connection.active, true);
  assert.equal(JSON.stringify(me).includes(f.credentials.TunnelSecret), false);
  assert.equal((await request('/api/files/read?path=/etc/passwd')).status, 404);
  assert.equal((await request('/api/multiplayer/connection', { method: 'DELETE', headers: { Origin: 'https://evil.example' } })).status, 403);
  await runtime.close(); await until(async () => (await f.pids()).every(pid => !alive(pid)));
  runtime = await startMultiplayer({ port: 0, directory: f.directory, sandbox, tunnel: f.options });
  await until(async () => (await f.pids()).length === 2);
  assert.equal((await request('/api/multiplayer/me')).status, 200, 'same login survives a new gateway port');
  const phone = await (await request('/api/multiplayer/phone-link', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } })).json();
  assert.equal(phone.url, 'https://openui.example.com/multiplayer'); assert.equal(phone.temporary, false);
});

test('the real Cloudflare CLI accepts the generated gateway-only route and denies other hostnames', async t => {
  const f = await fixture(t), path = fixedLinkRuntime(f.directory, f.config, 23001);
  const exec = promisify(execFile), binary = process.env.OPENUI_TEST_CLOUDFLARED_BINARY || '/opt/homebrew/bin/cloudflared';
  try { await exec(binary, ['version']); } catch (error) { if (error.code === 'ENOENT') return t.skip('cloudflared is not installed'); throw error; }
  const valid = await exec(binary, ['tunnel', '--config', path, 'ingress', 'validate']); assert.match(valid.stdout + valid.stderr, /OK/);
  const own = await exec(binary, ['tunnel', '--config', path, 'ingress', 'rule', 'https://openui.example.com/api/multiplayer/me']); assert.match(own.stdout + own.stderr, /http:\/\/127\.0\.0\.1:23001/);
  const other = await exec(binary, ['tunnel', '--config', path, 'ingress', 'rule', 'https://unrelated.example.com/']); assert.match(other.stdout + other.stderr, /http_status:404/);
});
