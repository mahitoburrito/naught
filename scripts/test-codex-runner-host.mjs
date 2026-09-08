import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
import { CodexRunnerHost } from '../dist/electron/server/services/codexRunnerHost.js';
import { startMultiplayer } from '../dist/electron/server/multiplayer.js';
import { captureCodexCheckpoint } from '../dist/electron/server/services/codexCheckpoint.js';
import { tokenHash } from '../dist/electron/server/services/multiplayerStore.js';
import { RunnerDeviceClient, runnerHostId } from '../dist/electron/server/services/runnerTransport.js';
import { LocalRunnerProjects } from '../dist/electron/server/services/localRunnerProjects.js';

const exec = promisify(execFile);
const docker = async args => (await exec('docker', args, { timeout: 20000, maxBuffer: 8 * 1024 * 1024 })).stdout.trim();
const run = (id, args) => docker(['exec', '--user=1000:1000', id, ...args]);
const provider = { id: 'openui_fixture', requiresOpenaiAuth: false, settings: { name: 'Offline native runner test', base_url: 'http://127.0.0.1:48100/v1', wire_api: 'responses', requires_openai_auth: false } };
const recipientProvider = { id: 'mahit_fixture', requiresOpenaiAuth: true, settings: { ...provider.settings, requires_openai_auth: true } };
const providerParams = { modelProvider: provider.id, config: { [`model_providers.${provider.id}`]: provider.settings } };
const prefs = { theme: 'light', fontSize: 14, instructions: 'Use the selected project only.', model: '' };
async function eventually(label, check, timeout = 25000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(label);
}
// Only the seed uses direct native RPC. All receiving work uses the production
// CodexRunnerHost and fixed container service, through the real shared gateway.
class SeedRPC {
  pending = new Map(); events = []; buffer = ''; sequence = 0;
  constructor(id) {
    this.child = spawn('docker', ['exec', '-i', '--user=1000:1000', '--env=HOME=/home/node', id, 'codex', 'app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.exit = new Promise(resolve => this.child.once('exit', resolve));
    const fail = () => { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Seed Codex stopped')); } this.pending.clear(); };
    this.child.on('error', fail); this.child.on('exit', fail); this.child.stdin.on('error', fail);
    this.child.stdout.on('data', part => {
      this.buffer += part; let end;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
        let message; try { message = JSON.parse(line); } catch { continue; }
        const p = this.pending.get(message.id);
        if (p) { clearTimeout(p.timer); this.pending.delete(message.id); message.error ? p.reject(new Error(JSON.stringify(message.error))) : p.resolve(message.result); }
        else if (message.method) this.events.push(message);
      }
    });
  }
  request(method, params = {}) { return new Promise((resolve, reject) => { const id = ++this.sequence, timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Seed RPC timed out')); }, 20000); this.pending.set(id, { resolve, reject, timer }); this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); }); }
  async initialize() { await this.request('initialize', { clientInfo: { name: 'openui_native_host_test', version: '1' }, capabilities: { experimentalApi: true } }); this.child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n'); }
  async close() { this.child.stdin.end(); let timer; await Promise.race([this.exit, new Promise(resolve => { timer = setTimeout(() => { this.child.kill('SIGTERM'); resolve(); }, 2000); })]); clearTimeout(timer); }
}
async function model(id, reply, tool = false, hold = false) {
  const probe = `const fs=require('fs'),net=require('net');if(process.cwd()!=='/workspace/project'||fs.existsSync('/Users')||fs.existsSync('/var/run/docker.sock')||fs.existsSync('/workspace/ash/source-only.txt'))throw Error('Wrong project boundary');const readable=path=>{try{return fs.readFileSync(path).length>0}catch{return false}};fs.symlinkSync('/home/node/.codex/auth.json','/workspace/project/login-alias');const result={authReadable:readable('/home/node/.codex/auth.json'),aliasReadable:readable('/workspace/project/login-alias'),procReadable:readable('/proc/1/root/home/node/.codex/auth.json'),controlReadable:readable('/home/node/.openui-codex-runner.json')};fs.unlinkSync('/workspace/project/login-alias');const socket=net.connect('/tmp/openui-codex-runner.sock');let done=false;const finish=connected=>{if(done)return;done=true;result.socketConnected=connected;fs.writeFileSync('/workspace/project/privacy-proof.json',JSON.stringify(result));fs.appendFileSync('/workspace/project/plan.md','\\nwritten by shared agent\\n');socket.destroy()};socket.once('connect',()=>finish(true));socket.once('error',()=>finish(false));socket.setTimeout(3000,()=>finish(true));`;
  const toolCommand = "node -e '" + probe.replaceAll("'", "'\\''") + "'";
  const script = `const http=require('http'),fs=require('fs');http.createServer((req,res)=>{let raw='';req.on('data',part=>raw+=part);req.on('end',()=>{fs.appendFileSync('/tmp/model-requests.jsonl',raw+'\\n');const call=process.argv[2]==='tool'&&!JSON.parse(raw).input.some(item=>item.type==='function_call_output'&&item.call_id==='native_write');const item=call?{id:'tool_fixture',type:'function_call',name:'exec_command',call_id:'native_write',arguments:JSON.stringify({cmd:process.argv[4],workdir:'/workspace/project',max_output_tokens:2000,yield_time_ms:1000})}:{id:'reply_'+Date.now(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:process.argv[1]}]};const events=[{type:'response.created',response:{id:'fixture_'+Date.now(),status:'in_progress',output:[]}}];if(call){events.push({type:'response.output_item.added',output_index:0,item:{...item,arguments:''}},{type:'response.function_call_arguments.delta',output_index:0,item_id:item.id,delta:item.arguments},{type:'response.function_call_arguments.done',output_index:0,item_id:item.id,arguments:item.arguments});}events.push({type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{id:'fixture_'+Date.now(),status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}});const send=()=>{res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(x=>'data: '+JSON.stringify(x)+'\\n\\n').join(''));};if(call&&process.argv[3]==='hold'){const timer=setInterval(()=>{if(fs.existsSync('/tmp/release-model')){clearInterval(timer);send();}},25);}else send();});}).listen(48100,'127.0.0.1');`;
  await docker(['exec', '-d', '--user=1000:1000', id, 'node', '-e', script, reply, tool ? 'tool' : 'text', hold ? 'hold' : 'now', toolCommand]);
}

for (const remote of [false, true]) test(`real native session moves through the ${remote ? 'outbound device socket' : 'local gateway'}, writes the selected project and reconnects to the same service`, { timeout: 180000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openui-native-host-'));
  const sandbox = new MultiplayerSandbox(), sourceId = `mp-${randomUUID()}`, targetIds = [], accounts = join(directory, 'accounts');
  let runtime, seed, ash, mahit, sourceHost, targetHost;
  let client;
  const deviceId = randomUUID(), token = `our_${randomBytes(32).toString('base64url')}`;
  const selectedProject = join(directory, 'Selected local project'); await mkdir(selectedProject);
  await writeFile(join(selectedProject, 'plan.md'), 'Mahit selected this project.');
  let base;
  async function api(user, path, method = 'GET', body) {
    const response = await fetch(base + '/api/multiplayer' + path, { method, headers: { Origin: base, Cookie: `openui_multiplayer=${user.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }
  function makeHosts() {
    const projects = new LocalRunnerProjects({ directory: join(directory, 'mahit-projects'), origin: base, userId: mahit.user.id, hostId: remote ? runnerHostId(deviceId) : 'mahit-local' });
    projects.choose(sourceId, selectedProject);
    sourceHost = new CodexRunnerHost({ id: 'gateway', name: "Ash's computer", userId: ash.user.id, directory: join(directory, 'ash-runners'), sandbox, provider, prepareWorkspace: async () => { throw new Error('No return move requested'); } });
    targetHost = new CodexRunnerHost({ id: remote ? runnerHostId(deviceId) : 'mahit-local', name: "Mahit's computer", userId: mahit.user.id, directory: join(directory, 'mahit-runners'), sandbox, provider: recipientProvider,
    createWorkspace: async (binding, _checkpoint, preferences) => { targetIds.push(binding.runnerId); await sandbox.createForLocalProject(binding.runnerId, preferences, projects.plan(binding)); },
    validateWorkspace: async id => { await sandbox.validateLocalProject(id, projects.validate(id)); },
    prepareWorkspace: async id => {
      await run(id, ['node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'recipient-only-fake-login'}));"]);
      const ownConfig = 'model_provider = "mahit_fixture"\n[model_providers.mahit_fixture]\nname = "Offline native runner test"\nbase_url = "http://127.0.0.1:48100/v1"\nwire_api = "responses"\nrequires_openai_auth = true\n';
      await run(id, ['node', '-e', "require('fs').writeFileSync('/home/node/.codex/config.toml',process.argv[1]);", ownConfig]);
      // Even a broken provider override cannot reach a real model endpoint.
      await docker(['exec', '--user=0', id, 'iptables', '-I', 'OUTPUT', '1', '!', '-o', 'lo', '-j', 'DROP']);
      await model(id, 'Mahit continued the same native chat.', true, true);
      return { cwd: '/workspace/project' };
    } });
  }
  try {
    await sandbox.create(sourceId, prefs);
    await run(sourceId, ['node', '-e', "const fs=require('fs');fs.mkdirSync('/workspace/ash',{recursive:true});fs.writeFileSync('/workspace/ash/source-only.txt','Not in the selected project');"]);
    await model(sourceId, 'Ash finished the original turn.');
    seed = new SeedRPC(sourceId); await seed.initialize();
    const start = await seed.request('thread/start', { ...providerParams, cwd: '/workspace/ash', sandbox: 'workspace-write', approvalPolicy: 'never' });
    const nativeId = start.thread.id;
    const first = await seed.request('turn/start', { threadId: nativeId, input: [{ type: 'text', text: 'Remember this original chat from Ash.' }] });
    await eventually('The source turn did not finish', () => seed.events.some(e => e.method === 'turn/completed' && e.params.turn.id === first.turn.id));
    await run(sourceId, ['node', '-e', "require('fs').writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'source-only-fake-login'}));"]);
    console.log('Native identity header', await run(sourceId, ['node', '-e', "const fs=require('fs'),r=fs.readFileSync(process.argv[1],'utf8');process.stdout.write(JSON.stringify({firstLineBytes:r.indexOf('\\n'),totalBytes:Buffer.byteLength(r)}));", start.thread.path]));
    runtime = await startMultiplayer({ port: 0, directory: accounts, sandbox }); base = `http://localhost:${runtime.port}`;
    ash = await runtime.store.register({ username: 'ash', name: 'Ash', password: 'native host fixture password', token: await readFile(runtime.store.setupFile, 'utf8') }, true);
    mahit = await runtime.store.register({ username: 'mahit', name: 'Mahit', password: 'native host fixture password', token: runtime.store.invite('Mahit').token }, false);
    runtime.store.grant(sourceId, ash.user.id, ash.user.id, 'The same native chat', 'codex');
    runtime.store.state.grants[sourceId].sharedWith[mahit.user.id] = 'view'; runtime.store.save();
    makeHosts(); runtime.runners.register(sourceHost);
    if (remote) {
      const paired = await api(mahit, '/runner-devices', 'POST', { id: deviceId, name: "Mahit's computer", tokenHash: tokenHash(token) });
      assert.equal(paired.status, 201); assert.equal(paired.data.hostId, targetHost.id);
      client = new RunnerDeviceClient({ origin: base, token, host: targetHost }); const ready = once(client, 'connected'); client.start(); await ready;
    } else runtime.runners.register(targetHost);
    const sourceBinding = { hostId: 'gateway', runnerId: sourceId }, cancelled = randomUUID();
    const checkpoint = await sourceHost.checkpoint(sourceBinding, cancelled);
    assert.equal(checkpoint.nativeId, nativeId);
    assert.ok(!Buffer.from(checkpoint.rollout, 'base64').toString().includes('source-only-fake-login'));
    await sourceHost.restore(sourceBinding, cancelled);
    await assert.rejects(sourceHost.checkpoint(sourceBinding, cancelled), /no longer allowed/);
    const requestId = randomUUID(), path = `/sessions/${sourceId}`;
    const move = await api(mahit, path + '/move', 'POST', { requestId, hostId: targetHost.id });
    assert.equal(move.status, 200, JSON.stringify(move.data)); assert.equal(move.data.generation, 2);
    const binding = runtime.runners.binding(sourceId), targetId = binding.runnerId;
    assert.equal(await sandbox.inspectRunner(sourceId), null, 'old compute is removed before new agent work');
    assert.equal(await run(targetId, ['cat', '/home/node/.codex/auth.json']), '{"OPENAI_API_KEY":"recipient-only-fake-login"}');
    assert.equal((await api(mahit, path + '/prompt', 'POST', { text: 'Continue in my selected project.' })).status, 200);
    assert.equal((await api(ash, path + '/prompt', 'POST', { text: 'Keep the selected project name as it is.' })).status, 200, 'both members can prompt the same running native turn');
    const busy = await api(ash, path + '/move', 'POST', { requestId: randomUUID(), hostId: 'gateway' });
    assert.equal(busy.status, 409); assert.match(busy.data.error, /turn finish/);
    assert.equal(runtime.runners.summary(sourceId).state, 'active', 'a refused busy move does not strand the original chat');
    assert.equal((await sandbox.inspectRunner(targetId)).State.Paused, false);
    await run(targetId, ['node', '-e', "require('fs').writeFileSync('/tmp/release-model','go')"]);
    let messages;
    await eventually('Receiving native turn did not finish', async () => { const result = await api(mahit, path + '/messages'); messages = result.data; return result.status === 200 && !messages.working && messages.messages.some(m => m.text?.includes('Mahit continued')); });
    const contents = await run(targetId, ['cat', '/workspace/project/plan.md']);
    assert.ok(contents.includes('written by shared agent'), JSON.stringify(messages));
    assert.equal(await readFile(join(selectedProject, 'plan.md'), 'utf8'), contents + '\n', 'native agent edits reach the actual selected local folder');
    assert.throws(() => targetHost.prompt({ ...binding, sessionId: `mp-${randomUUID()}` }, 'Wrong chat', [], 2), /another shared chat/);
    assert.deepEqual(JSON.parse(await run(targetId, ['cat', '/workspace/project/privacy-proof.json'])), { authReadable: false, aliasReadable: false, procReadable: false, controlReadable: false, socketConnected: false }, 'real native agent commands cannot read login keys or reach their control socket');
    const requests = (await run(targetId, ['cat', '/tmp/model-requests.jsonl'])).split('\n').map(JSON.parse);
    const context = JSON.stringify(requests[0].input);
    assert.ok(context.includes('Remember this original chat from Ash.')); assert.ok(context.includes('Ash finished the original turn.'));
    assert.ok(JSON.stringify(requests).includes('/workspace/project'));
    assert.ok(JSON.stringify(requests).includes('Keep the selected project name as it is.'));
    assert.ok(messages.messages.some(m => m.text?.includes('Remember this original chat from Ash.')));
    const statusRequest = JSON.stringify({ action: 'status', nativeId, generation: 2 });
    const requestService = async request => JSON.parse(await run(targetId, ['node', '-e', "const {spawnSync}=require('child_process');const r=spawnSync('node',['/opt/openui/codex-runner.cjs','request'],{input:process.argv[1],encoding:'utf8'});if(r.status)throw Error(r.stderr);process.stdout.write(r.stdout);", request]));
    const inspectService = async () => (await requestService(statusRequest)).result;
    const before = await inspectService(); assert.equal(before.nativeId, nativeId);
    assert.equal(before.permissions, 'openui_shared');
    const journalPath = join(directory, 'mahit-runners', targetId + '.json'), protectedRecord = await readFile(journalPath, 'utf8');
    const older = JSON.parse(protectedRecord); delete older.permissions; await writeFile(journalPath, JSON.stringify(older));
    assert.equal(await targetHost.state(binding, 2), 'unknown', 'an older unprotected runner is not treated as ready');
    await assert.rejects(targetHost.prompt(binding, 'Do not accept this on an older runner', [], 2), /protected shared-session setup/);
    await writeFile(journalPath, protectedRecord);
    assert.equal(before.modelProvider, recipientProvider.id, 'the receiver uses its own provider instead of inheriting the source provider');
    assert.match((await requestService(JSON.stringify({ action: 'status', nativeId, generation: 1 }))).error, /old or different/);
    assert.match((await requestService(JSON.stringify({ action: 'status', nativeId: randomUUID(), generation: 2 }))).error, /old or different/);
    assert.match((await requestService(JSON.stringify({ action: 'process/spawn', nativeId, generation: 2, command: 'echo no' }))).error, /Invalid shared prompt/);
    const samePort = runtime.port;
    await runtime.close(); runtime = undefined;
    if (!remote) makeHosts();
    runtime = await startMultiplayer({ port: samePort, directory: accounts, sandbox, runnerHosts: remote ? [sourceHost] : [sourceHost, targetHost] }); base = `http://localhost:${runtime.port}`;
    if (remote) await eventually('Native device did not automatically reconnect', () => runtime.runnerTransport.online(deviceId));
    const after = await inspectService(); assert.equal(after.pid, before.pid, 'reconnect uses the same live native service');
    assert.equal((await api(mahit, path + '/move', 'POST', { requestId, hostId: targetHost.id })).data.generation, 2);
    await assert.rejects(targetHost.prompt(binding, 'Old request', [], 1), /old or inactive/);
    assert.equal((await api(ash, path + '/prompt', 'POST', { text: 'Ash can still prompt the same shared session.' })).status, 200);
    await eventually('Reconnected prompt did not finish', async () => !(await inspectService()).working);
    await rename(selectedProject, selectedProject + '-moved');
    assert.equal(await targetHost.state(binding, 2), 'unknown');
    await assert.rejects(targetHost.prompt(binding, 'Do not guess another folder', [], 2), /moved or changed/);
    await rename(selectedProject + '-moved', selectedProject);
    assert.equal(await targetHost.state(binding, 2), 'active', 'restoring the same directory restores its saved binding');
    const nextCheckpoint = await targetHost.checkpoint(binding, randomUUID());
    assert.equal(nextCheckpoint.nativeId, nativeId, 'a moved native session remains checkpointable');
    assert.ok(Buffer.from(nextCheckpoint.rollout, 'base64').toString().includes('Ash can still prompt the same shared session.'));
    console.log('Native runner evidence', JSON.stringify({ nativeIdPreserved: true, sourceRetired: true, realProjectWrite: true, sameServiceAfterRestart: true, outboundDeviceSocket: remote, modelReplies: 'scripted', physicalComputers: 1 }));
  } finally {
    client?.close(); await seed?.close(); await runtime?.close(); sandbox.close();
    await sandbox.remove(sourceId); for (const id of new Set(targetIds)) await sandbox.remove(id);
    await rm(directory, { recursive: true, force: true });
  }
});

test('receiving preflight requires its own Codex login and discarded destinations cannot be recreated by a retry', { timeout: 45000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'openui-native-login-')), sandbox = new MultiplayerSandbox();
  const moveId = randomUUID(), id = `mp-${moveId}`, nativeId = randomUUID();
  const checkpoint = captureCodexCheckpoint(Buffer.from(JSON.stringify({ type: 'session_meta', ordinal: 0, payload: { id: nativeId, session_id: nativeId, cli_version: '0.153.4', history_mode: 'paginated', cwd: '/workspace/ash', timestamp: '2026-09-08T12:00:00Z' } }) + '\n'), nativeId);
  const options = { id: 'recipient', name: 'Recipient', userId: randomUUID(), directory, sandbox, prepareWorkspace: async runner => { await run(runner, ['mkdir', '-p', '/workspace/selected']); return { cwd: '/workspace/selected' }; } };
  const host = new CodexRunnerHost(options);
  const binding = { hostId: host.id, runnerId: id };
  try {
    await assert.rejects(host.stage(binding, checkpoint, moveId), /Sign into Codex/);
    const invalidConfig = new CodexRunnerHost({ ...options, provider: { ...provider, id: 'openai' } });
    await assert.rejects(invalidConfig.stage(binding, checkpoint, moveId), /Check this computer's Codex settings/);
    assert.notEqual(await host.state(binding, 2), 'active');
    assert.equal(await run(id, ['node', '-e', "const fs=require('fs');process.stdout.write(String(fs.existsSync('/home/node/.openui-codex-runner.json'))); "]), 'false');
    await sandbox.retireRunner(id, (await sandbox.inspectRunner(id)).Id);
    await assert.rejects(host.stage(binding, checkpoint, moveId), /receiving runner stopped/);
    assert.equal(await sandbox.inspectRunner(id), null, 'a missing pinned container is not recreated on retry');
    await host.discard(binding, moveId); assert.equal(await sandbox.inspectRunner(id), null);
    await assert.rejects(host.stage(binding, checkpoint, moveId), /different or completed move/);
    await assert.rejects(host.activate(binding, checkpoint, 2, moveId), /no longer allowed|protected setup/);
    assert.equal(await sandbox.inspectRunner(id), null);
  } finally { sandbox.close(); await sandbox.remove(id); await rm(directory, { recursive: true, force: true }); }
});
