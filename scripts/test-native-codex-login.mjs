import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { NativeCodexLogin } from '../dist/electron/server/services/nativeCodexLogin.js';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';

const exec = promisify(execFile);
const until = async fn => { const end = Date.now() + 5000; while (Date.now() < end) { if (fn()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error('Native sign-in condition timed out'); };
function fixture(mode = 'device') {
  let child, launchArgs;
  const script = `const readline=require('readline');let signed=false;const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);let result={};if(m.method==='account/read')result={account:signed?{type:'chatgpt',email:'fake@example.test'}:null};if(m.method==='account/login/start'){result={type:'chatgptDeviceCode',loginId:'fixture-login',verificationUrl:${JSON.stringify(mode === 'unsafe-url' ? 'https://not-openai.example/sign-in' : 'https://auth.openai.com/codex/device')},userCode:'ABCD-EFGH'};}if(m.id)send({id:m.id,result});if(m.method==='account/login/start'&&${JSON.stringify(mode)}==='device')setTimeout(()=>{signed=true;send({method:'account/login/completed',params:{loginId:'fixture-login',success:true}})},80);}).on('close',()=>process.exit());`;
  const client = new NativeCodexLogin({ containerId: 'a'.repeat(64), proxyIP: '172.18.0.2', createProcess: args => { launchArgs = args; child = spawn(process.execPath, ['-e', script], { stdio: ['pipe', 'pipe', 'pipe'] }); return child; } });
  return { client, args: () => launchArgs, async close() { const ended = child?.exitCode === null ? once(child, 'exit') : Promise.resolve(); await client.close(); await ended; } };
}

test('native device sign-in shows only the code and finishes on the matching native login event', async () => {
  const f = fixture(), states = []; f.client.on('change', value => states.push(value));
  try {
    assert.deepEqual(await f.client.start(), { state: 'sign-in', verificationUrl: 'https://auth.openai.com/codex/device', userCode: 'ABCD-EFGH' });
    await until(() => f.client.snapshot().state === 'ready');
    assert.deepEqual(f.client.snapshot(), { state: 'ready' });
    assert.ok(!JSON.stringify(states).includes('fake@example.test'), 'account details and tokens are not renderer state');
    assert.ok(f.args().includes('cli_auth_credentials_store="file"'));
    assert.ok(!f.args().some(value => value.includes('chatgptAuthTokens')));
  } finally { await f.close(); }
});

test('a non-OpenAI verification URL is refused and cancellation prevents late completion', async () => {
  const unsafe = fixture('unsafe-url');
  try { assert.equal((await unsafe.client.start()).state, 'failed'); assert.equal(unsafe.client.snapshot().verificationUrl, undefined); }
  finally { await unsafe.close(); }
  const cancelled = fixture();
  try { await cancelled.client.start(); await cancelled.client.close(); await new Promise(r => setTimeout(r, 120)); assert.deepEqual(cancelled.client.snapshot(), { state: 'closed' }); }
  finally { await cancelled.close(); }
});

test('the real pinned Codex account protocol recognizes only the login-only container\'s fake account', { timeout: 45000 }, async () => {
  const sandbox = new MultiplayerSandbox(), id = `mp-${randomUUID()}`; let client;
  try {
    await sandbox.create(id, { theme: 'light', fontSize: 14, instructions: 'Only a disposable native login test', model: '' });
    const info = await sandbox.inspectRunner(id);
    await exec('docker', ['exec', '--user=1000:1000', id, 'node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'only-a-fake-native-login'}),{mode:384});"]);
    const proxyIP = info.Config.Env.find(value => value.startsWith('OPENUI_PROXY_IP=')).slice('OPENUI_PROXY_IP='.length);
    client = new NativeCodexLogin({ containerId: info.Id, proxyIP });
    assert.deepEqual(await client.start(), { state: 'ready' }, 'real account/read works without a provider or paid model request');
  } finally { await client?.close(); sandbox.close(); await sandbox.remove(id); }
});
