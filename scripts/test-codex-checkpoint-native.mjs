import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
import { readCodexCheckpoint } from '../dist/electron/server/services/codexCheckpoint.js';

const exec = promisify(execFile);
const docker = async args => (await exec('docker', args, { timeout: 15000, maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
const run = (id, args) => docker(['exec', '--user=1000:1000', id, ...args]);
const prefs = { theme: 'light', fontSize: 14, instructions: 'Use the chosen project only.', model: '' };
const provider = { modelProvider: 'openui_fixture', config: { 'model_providers.openui_fixture': { name: 'Offline OpenUI fixture', base_url: 'http://127.0.0.1:48100/v1', wire_api: 'responses', requires_openai_auth: false } } };

class RPC {
  pending = new Map(); events = []; buffer = ''; sequence = 0;
  constructor(container) {
    this.child = spawn('docker', ['exec', '-i', '--user=1000:1000', '--env=HOME=/home/node', container, 'codex', 'app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.exit = new Promise(resolve => this.child.once('exit', resolve));
    this.child.on('error', error => { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); } this.pending.clear(); });
    this.child.stdout.on('data', bytes => {
      this.buffer += bytes; let end;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
        let message; try { message = JSON.parse(line); } catch { continue; }
        const pending = this.pending.get(message.id);
        if (pending) { clearTimeout(pending.timer); this.pending.delete(message.id); message.error ? pending.reject(new Error(JSON.stringify(message.error))) : pending.resolve(message.result); }
        else if (message.method) this.events.push(message);
      }
    });
  }
  request(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.sequence, timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Codex RPC timed out: ${method}`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer }); this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  async initialize() {
    await this.request('initialize', { clientInfo: { name: 'openui_checkpoint_native_test', version: '1' }, capabilities: { experimentalApi: true } });
    this.child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
  }
  async close() {
    this.child.stdin.end();
    let timer; await Promise.race([this.exit, new Promise(resolve => { timer = setTimeout(() => { this.child.kill('SIGTERM'); resolve(); }, 4000); })]); clearTimeout(timer);
    for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Test runtime closed')); } this.pending.clear();
  }
}
async function eventually(label, predicate) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
  throw new Error(label);
}
async function fixtureModel(container, reply) {
  // Real Codex, scripted model responses, no API credentials or model spending.
  const code = `const http=require('http'),fs=require('fs');http.createServer((req,res)=>{let body='';req.on('data',d=>body+=d);req.on('end',()=>{fs.appendFileSync('/tmp/model-requests.jsonl',body+'\\n');const item={id:'reply_'+Date.now(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:process.argv[1]}]};const events=[{type:'response.created',response:{id:'fixture_response',status:'in_progress',output:[]}},{type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{id:'fixture_response',status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}}];res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(x=>'data: '+JSON.stringify(x)+'\\n\\n').join(''));})}).listen(48100,'127.0.0.1');`;
  await docker(['exec', '-d', '--user=1000:1000', container, 'node', '-e', code, reply]);
}

test('real Codex resumes the exact checkpoint in another isolated host with full model-visible history', { timeout: 120000 }, async () => {
  const sandbox = new MultiplayerSandbox(), source = `mp-${randomUUID()}`, target = `mp-${randomUUID()}`;
  let original, recipient;
  const toolOutput = 'Earlier exact tool output, longer than the UI preview. '.repeat(1800);
  try {
    await sandbox.create(source, prefs); await sandbox.create(target, prefs);
    await run(source, ['mkdir', '-p', '/workspace/ash']); await run(target, ['mkdir', '-p', '/workspace/mahit']);
    await fixtureModel(source, 'Ash completed the first turn.');
    original = new RPC(source); await original.initialize();
    const started = await original.request('thread/start', { ...provider, cwd: '/workspace/ash', sandbox: 'workspace-write', approvalPolicy: 'never' });
    assert.equal(started.modelProvider, 'openui_fixture');
    const nativeId = started.thread.id;
    await original.request('thread/inject_items', { threadId: nativeId, items: [
      { type: 'function_call', call_id: 'source_tool_call', name: 'exec_command', arguments: '{"cmd":"cat plan.md"}' },
      { type: 'function_call_output', call_id: 'source_tool_call', output: toolOutput },
    ] });
    const first = await original.request('turn/start', { threadId: nativeId, input: [{ type: 'text', text: 'Keep the shared project plan from Ash.' }] });
    await eventually('source turn did not finish', () => original.events.some(e => e.method === 'turn/completed' && e.params.turn.id === first.turn.id && e.params.turn.status === 'completed'));
    const sourceRequest = JSON.parse((await run(source, ['cat', '/tmp/model-requests.jsonl'])).split('\n')[0]);
    const sourceTool = sourceRequest.input.find(item => item.type === 'function_call_output' && item.call_id === 'source_tool_call')?.output;
    assert.equal(typeof sourceTool, 'string');
    await original.request('thread/unsubscribe', { threadId: nativeId }); await original.close(); original = undefined;
    await run(source, ['node', '-e', "const fs=require('fs'),p=process.argv[1],raw=fs.readFileSync(p,'utf8'),rows=raw.trim().split('\\n').map(JSON.parse);fs.writeFileSync('/tmp/before-checkpoint.jsonl',raw);fs.appendFileSync(p,JSON.stringify({type:'event_msg',ordinal:rows.at(-1).ordinal+1,payload:{type:'task_started'}})+'\\n');", started.thread.path]);
    await assert.rejects(sandbox.checkpointCodex(source, nativeId), /turn finish/);
    assert.equal(JSON.parse(await docker(['inspect', source]))[0].State.Paused, false, 'a refused checkpoint restores the prior runner state');
    await run(source, ['node', '-e', "const fs=require('fs');fs.copyFileSync('/tmp/before-checkpoint.jsonl',process.argv[1]);fs.unlinkSync('/tmp/before-checkpoint.jsonl');", started.thread.path]);
    await run(source, ['node', '-e', "require('fs').writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'source-only-fake-login'}));"]);
    const checkpoint = await sandbox.checkpointCodex(source, nativeId);
    assert.equal(JSON.parse(await docker(['inspect', source]))[0].State.Paused, true, 'the entire old runner stays frozen');
    assert.ok(readCodexCheckpoint(checkpoint).raw.toString().includes(toolOutput));
    assert.ok(!readCodexCheckpoint(checkpoint).raw.toString().includes('source-only-fake-login'));
    assert.equal(checkpoint.sourceCwd, '/workspace/ash');
    await run(target, ['node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'recipient-only-fake-login'}));"]);
    await assert.rejects(sandbox.stageCodexCheckpoint(target, { ...checkpoint, sha256: '0'.repeat(64) }), /changed/);
    const staged = await sandbox.stageCodexCheckpoint(target, checkpoint);
    assert.equal(staged.state, 'staged'); assert.equal(staged.nativeId, nativeId);
    assert.equal(await run(target, ['cat', '/home/node/.codex/auth.json']), '{"OPENAI_API_KEY":"recipient-only-fake-login"}');
    await assert.rejects(sandbox.stageCodexCheckpoint(target, checkpoint), /fresh isolated host/);
    assert.equal(await run(target, ['sh', '-c', 'test ! -e /workspace/ash && test ! -d /Users && test ! -e /var/run/docker.sock && echo isolated']), 'isolated');
    await fixtureModel(target, 'Mahit continued the same native session.');
    recipient = new RPC(target); await recipient.initialize();
    const resumed = await recipient.request('thread/resume', { ...provider, threadId: nativeId, path: staged.path, cwd: '/workspace/mahit', runtimeWorkspaceRoots: ['/workspace/mahit'], sandbox: 'workspace-write', approvalPolicy: 'never', excludeTurns: true });
    assert.equal(resumed.thread.id, nativeId); assert.equal(resumed.cwd, '/workspace/mahit'); assert.deepEqual(resumed.runtimeWorkspaceRoots, ['/workspace/mahit']);
    assert.equal(resumed.modelProvider, 'openui_fixture');
    const next = await recipient.request('turn/start', { threadId: nativeId, input: [{ type: 'text', text: 'Continue here with Mahit.' }] });
    await eventually('recipient turn did not finish', () => recipient.events.some(e => e.method === 'turn/completed' && e.params.turn.id === next.turn.id && e.params.turn.status === 'completed'));
    const captured = JSON.parse((await run(target, ['cat', '/tmp/model-requests.jsonl'])).split('\n')[0]);
    const receivedTool = captured.input.find(item => item.type === 'function_call_output' && item.call_id === 'source_tool_call')?.output;
    assert.equal(typeof receivedTool, 'string');
    // Codex itself limits tool output when building model input. The archive
    // retains every byte; model context must match the source's own native view.
    console.log('Native tool context bytes', JSON.stringify({ raw: toolOutput.length, source: sourceTool.length, received: receivedTool.length }));
    const digest = value => createHash('sha256').update(value).digest('hex');
    assert.equal(digest(receivedTool), digest(sourceTool), 'handoff must not lose anything beyond Codex’s own context policy');
    const inputText = JSON.stringify(captured.input);
    assert.ok(inputText.includes('Keep the shared project plan from Ash.')); assert.ok(inputText.includes('Ash completed the first turn.')); assert.ok(inputText.includes('Continue here with Mahit.'));
    const turns = await recipient.request('thread/turns/list', { threadId: nativeId });
    assert.ok(turns.data.some(turn => turn.id === first.turn.id)); assert.ok(turns.data.some(turn => turn.id === next.turn.id));
    assert.equal(JSON.parse(await docker(['inspect', source]))[0].State.Paused, true, 'destination work cannot quietly unfreeze the old runner');
    await recipient.request('thread/unsubscribe', { threadId: nativeId });
  } finally {
    await original?.close(); await recipient?.close(); sandbox.close();
    await sandbox.remove(source); await sandbox.remove(target);
  }
});
