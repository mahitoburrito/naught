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
const { startMultiplayer } = require('../dist/electron/server/multiplayer.js');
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
  const owned = [], captures = [], requests = [], sourceId = 'local-' + randomUUID(), moveId = randomUUID();
  let publicId, targetId, runtime, source, binding;
  const sandbox = new MultiplayerSandbox();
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
    source = await start('ORIGINAL_LOCAL_CHAT'); const unrelated = await start('UNRELATED_CHAT');
    sessions.set(sourceId, { nodeId: sourceId, pty: source.terminal, customName: 'Disposable local handoff', agentId: 'codex', agentName: 'Codex', cwd: project, command: 'codex', createdAt: new Date().toISOString(), clients: new Set(), outputBuffer: [], status: 'idle', lastInputTime: 0, lastOutputTime: 0, recentOutputSize: 0, codexSessionId: source.identity.nativeId });
    const first = capture(source, randomUUID());
    const checkpoint = await until('Source history did not settle before capture', async () => {
      try { return await first.instance.checkpoint(); }
      catch (error) { if (error.message === 'Wait for the original chat to finish starting') return null; throw error; }
    });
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
    const { apiRoutes } = require('../dist/electron/server/routes/api.js');
    const directory = join(root, 'multiplayer');
    const localChat = {
      info: async id => id === sourceId && !source.ended ? { sessionId: id, name: 'Same local chat', agent: 'codex', status: 'idle' } : undefined,
      messages: async id => (await apiRoutes.request(`/sessions/${id}/messages`)).json(),
      prompt: submitSessionChat,
      image: async () => { throw Error('No fixture images'); }, upload: async () => { throw Error('No fixture images'); },
    };
    const localSource = { terminal: id => id === sourceId && !source.ended ? source.terminal : undefined, drain: drainSessionChat };
    runtime = await startMultiplayer({ directory, port: 0, sandbox, localChat, localSource });
    const register = async (name, owner = false) => runtime.store.register({ username: name.toLowerCase(), name, password: 'Only disposable test accounts', token: owner ? await fs.readFile(runtime.store.setupFile, 'utf8') : runtime.store.invite(name).token }, owner);
    const ash = await register('Ash', true), mahit = await register('Mahit'), stranger = await register('Stranger');
    const api = async (user, path, method = 'GET', body) => {
      const origin = `http://localhost:${runtime.port}`;
      const response = await global.fetch(origin + '/api/multiplayer' + path, { method, headers: { Origin: origin, Cookie: `openui_multiplayer=${user.token}`, Connection: 'close', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).catch(error => { throw new Error(method + ' ' + path + ': ' + error.message, { cause: error }); });
      return { status: response.status, data: await response.json() };
    };
    const share = () => api(ash, `/local-sessions/${sourceId}/share`, 'POST', { userId: mahit.user.id, message: 'Keep working with me.' });
    const identityFile = join(root, 'agent-identity.json'), key = runtime.store.issueAutomation(ash.user, ['share']);
    await fs.writeFile(identityFile, JSON.stringify({ origin: `http://localhost:${runtime.port}`, token: key.token }), { mode: 0o600 });
    const agentSend = await exec(process.execPath, ['bin/openui-control.js', 'multiplayer', 'openui_send_session', JSON.stringify({ with: 'mahit', message: 'Keep working with me.' })], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENUI_MULTIPLAYER_IDENTITY: identityFile, OPENUI_SESSION_ID: sourceId, OPENUI_MULTIPLAYER_SESSION_ID: '' } });
    let preparation = { status: 202, data: JSON.parse(agentSend.stdout).data }; publicId = preparation.data.id;
    assert.equal(preparation.data.mode, 'preparing');

    assert.equal(preparation.data.needsLocalSetup, true);
    const ownerRow = (await api(ash, '/sessions')).data.find(row => row.id === publicId);
    assert.equal(ownerRow.area, 'private'); assert.equal(ownerRow.preparingShare, true);
    assert.deepEqual((await api(mahit, '/sessions')).data, []);
    assert.deepEqual((await api(mahit, '/notifications')).data, []);
    assert.equal((await api(ash, `/sessions/${publicId}/share-preparation`, 'DELETE')).status, 200);
    assert.equal(localChatBlocked(sourceId), false); assert.equal(source.ended, false);
    assert.equal(runtime.store.state.grants[publicId].pendingShares, undefined);
    preparation = await share(); assert.equal(preparation.data.id, publicId);
    const userId = ash.user.id, hostId = 'ash-protected';
    const projects = new LocalRunnerProjects({ directory: join(root, 'projects'), origin: 'http://localhost:12345', userId, hostId }); projects.choose(publicId, selected);
    const provider = { id: 'mahit_fixture', requiresOpenaiAuth: true, settings: { name: 'Disposable receiver model', base_url: 'http://127.0.0.1:48100/v1', wire_api: 'responses', requires_openai_auth: true } };
    host = new CodexRunnerHost({ id: hostId, name: 'Ash protected test computer', userId, directory: join(root, 'runners'), sandbox, provider,
      createWorkspace: async (next, _checkpoint, preferences) => { binding = next; targetId = next.runnerId; return sandbox.createForLocalProject(next.runnerId, preferences, projects.plan(next)); },
      validateWorkspace: async id => sandbox.validateLocalProject(id, projects.validate(id)),
      prepareWorkspace: async id => {
        await docker(['exec', '--user=1000:1000', id, 'node', '-e', "const fs=require('fs');fs.mkdirSync('/home/node/.codex',{recursive:true});fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'recipient-test-login-only'}));"]);
        await offline(id, 'Continued the local chat in my project.', true); return { cwd: '/workspace/project' };
      } });
    const activate = host.activate.bind(host); let releaseActivation, enteredActivation;
    const held = new Promise(resolve => { releaseActivation = resolve; });
    const entered = new Promise(resolve => { enteredActivation = resolve; });
    host.activate = async (...args) => { enteredActivation(); await held; return activate(...args); };
    runtime.runners.register(host);
    const moving = api(ash, `/sessions/${publicId}/move`, 'POST', { requestId: moveId, hostId });
    try {
      await Promise.race([entered, moving.then(result => { throw Error('Move ended before activation: ' + JSON.stringify(result)); })]);
      await source.exit;
      assert.ok(localChatBlocked(sourceId));
      await assert.rejects(submitSessionChat(sourceId, 'NO_OLD_SHELL_FALLBACK'), /moving/);
      for (const p of source.processes) { const now = (await localProcessInspector.processes()).find(row => same(p, row)); assert.ok(!now || now.state.includes('Z'), 'old processes positively stopped before activation'); }
      assert.notEqual(await host.state(binding, 2), 'active');
      assert.deepEqual((await api(mahit, '/sessions')).data, []);
      assert.deepEqual((await api(mahit, '/notifications')).data, []);
      assert.equal((await api(mahit, `/sessions/${publicId}/prompt`, 'POST', { text: 'TOO_EARLY' })).status, 403);
      assert.equal((await api(ash, `/sessions/${publicId}/send`, 'POST', { userId: mahit.user.id })).status, 409);
      assert.equal((await api(ash, `/sessions/${publicId}/shares/${mahit.user.id}`, 'PUT', { permission: 'prompt' })).status, 409);
    } finally { releaseActivation(); }
    const moved = await moving; assert.equal(moved.status, 200, JSON.stringify(moved)); assert.equal(moved.data.state, 'completed');
    assert.equal(runtime.store.state.grants[publicId].localSessionId, undefined);
    assert.equal(runtime.store.state.grants[publicId].sourceSessionId, sourceId);
    assert.equal(runtime.store.state.grants[publicId].pendingShares, undefined);
    assert.equal((await api(mahit, '/notifications')).data.length, 1);
    const sharedRow = (await api(mahit, '/sessions')).data[0];
    assert.equal(sharedRow.id, publicId); assert.equal(sharedRow.sourceSessionId, undefined); assert.equal(sharedRow.area, 'shared');
    assert.deepEqual((await api(stranger, '/sessions')).data, []);
    for (const [account, text] of [[mahit, 'Continue the original chat and save plan.md.'], [ash, 'Keep the same shared history.']]) {
      const prompt = await api(account, `/sessions/${publicId}/prompt`, 'POST', { text }); assert.equal(prompt.status, 200, JSON.stringify(prompt));
      await until('Native receiver did not finish shared prompt', async () => {
        const history = await host.messages(binding);
        return !history.working && history.messages.some(m => m.text?.includes(text)) && history.messages.some(m => m.text?.includes('Continued the local chat in my project.'));
      });
    }
    assert.deepEqual((await api(ash, `/sessions/${publicId}/messages`)).data, (await api(mahit, `/sessions/${publicId}/messages`)).data);
    const port = runtime.port; await runtime.close();
    runtime = await startMultiplayer({ directory, port, sandbox, localChat, localSource, runnerHosts: [host] });
    assert.ok(localChatBlocked(sourceId), 'retired local input fence survives gateway restart');
    const sentAgain = await share(); assert.equal(sentAgain.status, 200); assert.equal(sentAgain.data.id, publicId);
    assert.equal((await api(mahit, '/notifications')).data.length, 1, 'same unread invitation is not duplicated');
    assert.equal((await api(mahit, `/sessions/${publicId}/messages`)).status, 200);
    assert.match(await fs.readFile(join(selected, 'plan.md'), 'utf8'), /saved in my own project/);
    const context = await docker(['exec', '--user=1000:1000', targetId, 'cat', '/tmp/requests.jsonl']);
    for (const text of ['ORIGINAL_LOCAL_CHAT', 'Our original local answer.', 'AFTER_CANCEL', 'Our local chat still works.']) assert.ok(context.includes(text), 'receiver retained ' + text);
    assert.ok(!context.includes('UNRELATED_CHAT'));
    const resumed = await host.checkpoint(binding, randomUUID()); assert.equal(resumed.nativeId, source.identity.nativeId);
    const stillSeparate = await findLiveCodexTranscript(unrelated.terminal.pid); assert.equal(stillSeparate.nativeId, unrelated.identity.nativeId);
    assert.deepEqual(outsideRequests, [], 'no outside title or other model requests');
    const evidence = { realLocalTuis: 2, agentToolStartsPrivatePreparation: true, shareApiPreparationPrivate: true, cancelledPreparationReusable: true, earlyShareBypassesDenied: true, bothAccountsPromptSameNativeChat: true, restartKeepsShareAndFence: true, sourceTreePaused: true, fullNativeBytesPreserved: true, cancellationRestoredOriginal: true, originalInputFenced: true, sourceRetiredBeforeActivation: true, nativeIdPreserved: true, chosenProjectWritten: true, unrelatedChatUnaffected: true, provider: 'scripted loopback; fake receiver login; no paid requests', limitations: ['One Mac', 'Production Share API; native folder/sign-in UI tested separately', 'Previously detached processes are outside the inspected terminal tree'] };
    if (process.env.OPENUI_TEST_ARTIFACTS) { await fs.mkdir(process.env.OPENUI_TEST_ARTIFACTS, { recursive: true }); await fs.writeFile(join(process.env.OPENUI_TEST_ARTIFACTS, 'native-local-capture.json'), JSON.stringify(evidence, null, 2)); }
    console.log(JSON.stringify(evidence));
  } catch (error) { for (const s of owned) console.error(s.output.slice(-1200)); throw error; }
  finally {
    if (runtime) await runtime.close();
    sessions.delete(sourceId);
    for (const { instance, id } of captures) { if (['freezing', 'frozen', 'restoring'].includes(instance.phase)) await instance.restore().catch(() => {}); releaseLocalChat(sourceId, id); }
    for (const s of owned) {
      for (const p of [...s.processes].reverse()) {
        const now = (await localProcessInspector.processes()).find(row => same(p, row));
        if (now && !now.state.includes('Z')) process.kill(p.pid, 'SIGKILL');
      }
      await until('Disposable terminal did not exit', () => s.ended, 5000);
    }
    if (targetId) await sandbox.remove(targetId); sandbox.close();
    model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
