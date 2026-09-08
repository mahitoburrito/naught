import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
import { LocalCodexLogins } from '../dist/electron/server/services/localCodexLogins.js';

const exec = promisify(execFile), id = () => `mp-${randomUUID()}`;
const docker = async args => (await exec('docker', args, { timeout: 20000, maxBuffer: 65536 })).stdout.trim();
const run = (runner, args) => docker(['exec', '--user=1000:1000', runner.runnerId, ...args]);
const auth = key => JSON.stringify({ OPENAI_API_KEY: key });
const install = (runner, key, extra = false) => run(runner, ['node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',process.argv[1],{mode:384});if(process.argv[2]==='extra'){fs.writeFileSync('/home/node/.codex/config.toml','private configuration');fs.mkdirSync('/home/node/.codex/sessions');fs.writeFileSync('/home/node/.codex/sessions/private.jsonl','private history')}", auth(key), extra ? 'extra' : '']);
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'openui-local-logins-')), sandbox = new MultiplayerSandbox(), runners = [];
  const options = { directory, origin: 'https://openui.example', userId: randomUUID(), hostId: 'my-computer', sandbox };
  const create = async () => {
    const runnerId = id(); runners.push(runnerId);
    await sandbox.create(runnerId, { theme: 'light', fontSize: 14, instructions: 'Disposable login fixture', model: '' });
    return { runnerId, containerId: (await sandbox.inspectRunner(runnerId)).Id };
  };
  t.after(async () => { sandbox.close(); for (const runner of runners) await sandbox.remove(runner); await rm(directory, { recursive: true, force: true }); });
  return { directory, sandbox, options, create, logins: new LocalCodexLogins(options) };
}

test('a local chat keeps its newest login across return moves, with one live consumer and no config/history copying', { timeout: 90000 }, async t => {
  const f = await fixture(t), session = id(), other = id(), seed = await f.create();
  await install(seed, 'only-the-initial-fake-login', true);
  await f.logins.remember(session, seed);
  assert.equal(await f.sandbox.inspectRunner(seed.runnerId), null, 'login helper is positively stopped');
  await f.logins.remember(session, seed); // Stable completion retry.
  await assert.rejects(f.logins.remember(other, seed), /another local chat/);
  const first = await f.create();
  await f.logins.prepare(session, first.runnerId);
  assert.equal(await run(first, ['cat', '/home/node/.codex/auth.json']), auth('only-the-initial-fake-login'));
  assert.equal(await run(first, ['node', '-e', "const fs=require('fs');process.stdout.write(JSON.stringify({config:fs.existsSync('/home/node/.codex/config.toml'),history:fs.existsSync('/home/node/.codex/sessions/private.jsonl')}));"]), '{"config":false,"history":false}');
  await install(first, 'only-a-simulated-refreshed-login');
  await f.logins.prepare(session, first.runnerId);
  assert.equal(await run(first, ['cat', '/home/node/.codex/auth.json']), auth('only-a-simulated-refreshed-login'), 'retry never overwrites a refreshed native file');
  await assert.rejects(f.logins.remember(session, first), /already owns/);
  const second = await f.create();
  await assert.rejects(f.logins.prepare(session, second.runnerId), /Stop this chat/);
  assert.equal(await run(second, ['node', '-e', "process.stdout.write(String(require('fs').existsSync('/home/node/.codex/auth.json')))"]), 'false');
  await f.sandbox.retireRunner(first.runnerId, first.containerId);
  const restored = new LocalCodexLogins(f.options);
  await restored.prepare(session, second.runnerId);
  assert.equal(await run(second, ['cat', '/home/node/.codex/auth.json']), auth('only-a-simulated-refreshed-login'));
  await assert.rejects(restored.remember(other, seed), /another local chat/, 'a retired source cannot be reassigned to another chat');
  await assert.rejects(restored.prepare(other, second.runnerId), /another local chat/);
  for (const change of [{ userId: randomUUID() }, { origin: 'https://another.example' }, { hostId: 'another-computer' }]) assert.throws(() => new LocalCodexLogins({ ...f.options, ...change }), /another account/);
  const saved = await readFile(join(f.directory, 'local-logins.json'), 'utf8');
  assert.ok(!saved.includes('fake-login') && !saved.includes('refreshed-login'), 'journal contains ownership, never credentials');
  assert.equal((await stat(join(f.directory, 'local-logins.json'))).mode & 0o777, 0o600);
});

test('an interrupted credential copy preserves the original source and cannot overwrite another login', { timeout: 90000 }, async t => {
  const f = await fixture(t), session = id(), seed = await f.create(), target = await f.create();
  await install(seed, 'only-the-source-fake-login'); await f.logins.remember(session, seed);
  await install(target, 'only-the-different-fake-login');
  await assert.rejects(f.logins.prepare(session, target.runnerId), error => error.message === 'This local chat needs a fresh Codex sign-in');
  assert.equal(await run(target, ['cat', '/home/node/.codex/auth.json']), auth('only-the-different-fake-login'));
  const next = await f.create(), restored = new LocalCodexLogins(f.options);
  await assert.rejects(restored.prepare(session, next.runnerId), /Stop this chat/);
  await f.sandbox.retireRunner(target.runnerId, target.containerId);
  await restored.prepare(session, next.runnerId);
  assert.equal(await run(next, ['cat', '/home/node/.codex/auth.json']), auth('only-the-source-fake-login'));
});

test('a restart completes verified native-login stop intent before the credential can be used', { timeout: 90000 }, async t => {
  const f = await fixture(t), session = id(), seed = await f.create();
  await install(seed, 'fake-login-before-restart');
  const retire = f.sandbox.retireRunner.bind(f.sandbox);
  f.sandbox.retireRunner = async () => { throw new Error('Fixture lost the stop reply'); };
  await assert.rejects(f.logins.remember(session, seed), /lost the stop reply/);
  assert.equal(JSON.parse(await readFile(join(f.directory, 'local-logins.json'), 'utf8')).chats[session].phase, 'stopping-login');
  f.sandbox.retireRunner = retire;
  const restored = new LocalCodexLogins(f.options);
  await restored.recoverPendingLogin(session, seed.runnerId);
  assert.equal(await f.sandbox.inspectRunner(seed.runnerId), null);
  assert.equal(JSON.parse(await readFile(join(f.directory, 'local-logins.json'), 'utf8')).chats[session].phase, 'ready');
  const target = await f.create(); await restored.prepare(session, target.runnerId);
  assert.equal(await run(target, ['cat', '/home/node/.codex/auth.json']), auth('fake-login-before-restart'));
});
