// Real local PTY -> full native checkpoint -> isolated chosen-project runner.
// Every local process, account and model endpoint below is disposable.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createServer } = require('node:http');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { randomUUID } = require('node:crypto');
const pty = require('node-pty');
const { LocalCodexCapture } = require('../dist/electron/server/services/localCodexCapture.js');
const { findLiveCodexTranscript, localProcessInspector, localProcessTree } = require('../dist/electron/server/services/localCodexIdentity.js');
const { localChatBlocked, releaseLocalChat } = require('../dist/electron/server/services/localChatFence.js');
const { CodexRunnerHost } = require('../dist/electron/server/services/codexRunnerHost.js');
const { LocalRunnerProjects } = require('../dist/electron/server/services/localRunnerProjects.js');
const { MultiplayerSandbox } = require('../dist/electron/server/services/multiplayerSandbox.js');
const exec = promisify(execFile);
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const same = (a, b) => b && a.pid === b.pid && a.started === b.started;

(async () => {
  const root = await fs.realpath(await fs.mkdtemp(join(tmpdir(), 'openui-native-capture-')));
  const fetch = global.fetch, outsideRequests = [];
  global.fetch = (input, options) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) { outsideRequests.push(url.hostname); throw Error('This fixture only permits loopback requests'); }
    return fetch(input, options);
  };
  process.env.OPENUI_DATA_DIR = join(root, 'openui-data');
  const { sessions } = require('../dist/electron/server/services/sessionManager.js');
  const { submitSessionChat, drainSessionChat } = require('../dist/electron/server/services/chatSubmission.js');
  const { offline } = await import('./fixtures/native-sign-in.mjs');
  const binary = process.env.OPENUI_TEST_CODEX_BINARY || 'codex';
  assert.equal(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), 'codex-cli 0.153.4');
  const project = join(root, 'Original project'), selected = join(root, 'Mahit project');
  await fs.mkdir(project); await fs.mkdir(selected); await fs.writeFile(join(selected, 'plan.md'), 'Selected project only.');
  await fs.writeFile(join(root, 'private.txt'), 'Unshared file');
  const owned = [], captures = [], requests = [], sourceId = 'local-' + randomUUID(), publicId = 'mp-' + randomUUID(), moveId = randomUUID();
  const targetId = 'mp-' + moveId, sandbox = new MultiplayerSandbox();
  const model = createServer((req, res) => {
    let raw = ''; req.on('data', chunk => raw += chunk); req.on('end', () => {
      requests.push(raw);
      const text = raw.includes('UNRELATED_CHAT') ? 'Unrelated chat stays separate.' : raw.includes('AFTER_CANCEL') ? 'Our local chat still works.' : 'Our original local answer.';
      const item = { id: 'reply_' + requests.length, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
      const frames = [{ type: 'response.created', response: { id: 'fixture', status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { id: 'fixture', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''));
    });
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const until = async (label, action, milliseconds = 30000) => {
    const end = Date.now() + milliseconds;
    while (Date.now() < end) { const value = await action(); if (value) return value; await new Promise(resolve => setTimeout(resolve, 150)); }
    throw Error(label);
  };
  const docker = async args => (await exec('docker', args, { timeout: 30000, maxBuffer: 4 * 1024 * 1024 })).stdout;
  async function start(marker) {
    const home = join(root, marker), codexHome = join(home, '.codex'); await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(join(codexHome, 'config.toml'), `model_provider = "openui_local_fixture"\ncheck_for_update_on_startup = false\n[model_providers.openui_local_fixture]\nname = "Disposable local model"\nbase_url = "http://127.0.0.1:${model.address().port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n[projects.${JSON.stringify(project)}]\ntrust_level = "trusted"\n`);
    // A shell plus a live child verifies that capture handles a real tree.
    const command = 'sleep 600 &\n' + [binary, '--no-alt-screen', '--dangerously-bypass-approvals-and-sandbox', '-C', project, marker].map(quote).join(' ') + '\nwait';
    const terminal = pty.spawn('/bin/zsh', ['-f', '-c', command], { name: 'xterm-256color', cwd: project, cols: 120, rows: 40, env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome, TMPDIR: root, TERM: 'xterm-256color', LANG: 'en_US.UTF-8' } });
    const state = { terminal, ended: false, output: '', processes: [] };
    state.exit = new Promise(resolve => terminal.onExit(() => { state.ended = true; resolve(); }));
    terminal.onData(data => { state.output = (state.output + data).slice(-32000); if (data.includes('\x1b[6n')) terminal.write('\x1b[1;1R'); });
    owned.push(state);
    const identity = await until('Local TUI did not finish its first turn', async () => {
      state.processes = [...localProcessTree(await localProcessInspector.processes(), terminal.pid).values()];
      if (state.ended) throw Error('Disposable source ended: ' + state.output);
      const found = await findLiveCodexTranscript(terminal.pid);
      if (!found) return;
      const lines = (await fs.readFile(found.path, 'utf8')).trim().split('\n').map(JSON.parse);
      return lines.some(x => x.type === 'event_msg' && x.payload.type === 'task_complete') ? found : null;
    });
    state.identity = identity; return state;
  }
  function capture(source, id) {
    const options = { directory: join(root, 'moves', id), sessionId: sourceId, moveId: id, terminal: () => source.terminal, drain: () => drainSessionChat(sourceId) };
    const instance = new LocalCodexCapture(options); captures.push({ instance, id }); return { instance, options };
  }
  let host;
  try {
    const source = await start('ORIGINAL_LOCAL_CHAT'), unrelated = await start('UNRELATED_CHAT');
    sessions.set(sourceId, { nodeId: sourceId, pty: source.terminal, customName: 'Disposable local handoff', agentId: 'codex', agentName: 'Codex', cwd: project, command: 'codex', createdAt: new Date().toISOString(), clients: new Set(), outputBuffer: [], status: 'idle', lastInputTime: 0, lastOutputTime: 0, recentOutputSize: 0, codexSessionId: source.identity.nativeId });
    const first = capture(source, randomUUID());
    const checkpoint = await first.instance.checkpoint();
    assert.deepEqual(Buffer.from(checkpoint.rollout, 'base64'), await fs.readFile(source.identity.path));
    assert.equal(checkpoint.nativeId, source.identity.nativeId);
    const frozen = await localProcessInspector.processes();
    assert.ok(source.processes.length >= 3, 'real shell, Codex and child process');
    for (const p of source.processes) { const now = frozen.find(row => same(p, row)); assert.ok(!now || /[TZ]/.test(now.state), 'every selected process is stopped'); }
    assert.ok(!frozen.find(p => p.pid === unrelated.identity.writer.pid).state.includes('T'));
    await assert.rejects(submitSessionChat(sourceId, 'MUST_NOT_RUN'), /moving/);
    assert.ok(!requests.some(raw => raw.includes('MUST_NOT_RUN')));
    const recovered = new LocalCodexCapture(first.options); await recovered.restore();
    assert.equal(localChatBlocked(sourceId), false);
    await submitSessionChat(sourceId, 'AFTER_CANCEL');
    await until('Cancelled move did not restore the original chat', async () => {
      const text = await fs.readFile(source.identity.path, 'utf8');
      return text.includes('Our local chat still works.') && text.lastIndexOf('task_complete') > text.lastIndexOf('task_started');
    });
    const transfer = capture(source, moveId), saved = await transfer.instance.checkpoint();
    const userId = randomUUID(), hostId = 'mahit-local', binding = { hostId, runnerId: targetId, sessionId: publicId };
    const projects = new LocalRunnerProjects({ directory: join(root, 'projects'), origin: 'http://localhost:12345', userId, hostId }); projects.choose(publicId, selected);
    const provider = { id: 'mahit_fixture', requiresOpenaiAuth: true, settings: { name: 'Disposable receiver model', base_url: 'http://127.0.0.1:48100/v1', wire_api: 'responses', requires_openai_auth: true } };
    host = new CodexRunnerHost({ id: hostId, name: 'Mahit test computer', userId, directory: join(root, 'runners'), sandbox, provider,
      createWorkspace: async (binding, _checkpoint, preferences) => sandbox.createForLocalProject(binding.runnerId, preferences, projects.plan(binding)),
      validateWorkspace: async id => sandbox.validateLocalProject(id, projects.validate(id)),
      prepareWorkspace: async id => {
        await docker(['exec', '--user=1000:1000', id, 'node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'recipient-test-login-only'}));"]);
        await offline(id, 'Continued the local chat in my project.', true); return { cwd: '/workspace/project' };
      } });
    await host.stage(binding, saved, moveId);
    assert.notEqual(await host.state(binding, 2), 'active', 'staging cannot start a second active agent');
    const retiring = new LocalCodexCapture(transfer.options); await retiring.retire(); await source.exit;
    assert.equal(retiring.phase, 'retired'); assert.ok(localChatBlocked(sourceId));
    await assert.rejects(transfer.instance.restore(), /handoff changed/);
    await assert.rejects(submitSessionChat(sourceId, 'NO_OLD_SHELL_FALLBACK'), /moving/);
    for (const p of source.processes) { const now = (await localProcessInspector.processes()).find(row => same(p, row)); assert.ok(!now || now.state.includes('Z'), 'old processes positively stopped'); }
    await host.activate(binding, saved, 2, moveId);
    await host.prompt(binding, 'Continue the original chat and save plan.md.', [], 2, userId);
    await until('Native receiver did not continue the full local conversation', async () => {
      const history = await host.messages(binding);
      return !history.working && history.messages.some(m => m.text?.includes('Continued the local chat in my project.'));
    });
    assert.match(await fs.readFile(join(selected, 'plan.md'), 'utf8'), /saved in my own project/);
    const context = await docker(['exec', '--user=1000:1000', targetId, 'cat', '/tmp/requests.jsonl']);
    for (const text of ['ORIGINAL_LOCAL_CHAT', 'Our original local answer.', 'AFTER_CANCEL', 'Our local chat still works.']) assert.ok(context.includes(text), 'receiver retained ' + text);
    assert.ok(!context.includes('UNRELATED_CHAT'));
    const resumed = await host.checkpoint(binding, randomUUID()); assert.equal(resumed.nativeId, saved.nativeId);
    const stillSeparate = await findLiveCodexTranscript(unrelated.terminal.pid); assert.equal(stillSeparate.nativeId, unrelated.identity.nativeId);
    assert.deepEqual(outsideRequests, [], 'no outside title or other model requests');
    const evidence = { realLocalTuis: 2, sourceTreePaused: true, fullNativeBytesPreserved: true, cancellationRestoredOriginal: true, originalInputFenced: true, sourceRetiredBeforeActivation: true, nativeIdPreserved: true, chosenProjectWritten: true, unrelatedChatUnaffected: true, provider: 'scripted loopback; fake receiver login; no paid requests', limitations: ['One Mac', 'Direct production adapters; Share button orchestration still pending', 'Previously detached processes are outside the inspected terminal tree'] };
    if (process.env.OPENUI_TEST_ARTIFACTS) { await fs.mkdir(process.env.OPENUI_TEST_ARTIFACTS, { recursive: true }); await fs.writeFile(join(process.env.OPENUI_TEST_ARTIFACTS, 'native-local-capture.json'), JSON.stringify(evidence, null, 2)); }
    console.log(JSON.stringify(evidence));
  } catch (error) { for (const s of owned) console.error(s.output.slice(-1200)); throw error; }
  finally {
    sessions.delete(sourceId);
    for (const { instance, id } of captures) { if (['freezing', 'frozen', 'restoring'].includes(instance.phase)) await instance.restore().catch(() => {}); releaseLocalChat(sourceId, id); }
    for (const s of owned) {
      for (const p of [...s.processes].reverse()) {
        const now = (await localProcessInspector.processes()).find(row => same(p, row));
        if (now && !now.state.includes('Z')) process.kill(p.pid, 'SIGKILL');
      }
      await until('Disposable terminal did not exit', () => s.ended, 5000);
    }
    await sandbox.remove(targetId); sandbox.close();
    model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
