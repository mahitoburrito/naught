// Two real local Codex TUIs, same folder, private test homes and loopback replies.
// Run with Electron's Node mode to use this app's node-pty build.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { createServer } = require('node:http');
const { execFileSync } = require('node:child_process');
const pty = require('node-pty');
const { findLiveCodexTranscript } = require('../dist/electron/server/services/localCodexIdentity.js');

(async () => {
  const root = await fs.mkdtemp(join(tmpdir(), 'openui-native-identity-')), project = join(root, 'same-project');
  const binary = process.env.OPENUI_TEST_CODEX_BINARY || 'codex', owned = [], requests = [];
  assert.equal(execFileSync(binary, ['--version'], { encoding: 'utf8' }).trim(), 'codex-cli 0.153.4');
  await fs.mkdir(project);
  const model = createServer((req, res) => {
    let body = ''; req.on('data', chunk => body += chunk); req.on('end', () => {
      requests.push(body);
      const text = body.includes('SECOND_NATIVE_TEST') ? 'Second chat stayed separate.' : 'First chat stayed separate.';
      const item = { id: 'reply_' + requests.length, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
      const frames = [{ type: 'response.created', response: { id: 'native_fixture', status: 'in_progress', output: [] } }, { type: 'response.output_item.done', output_index: 0, item }, { type: 'response.completed', response: { id: 'native_fixture', status: 'completed', output: [item], usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } }];
      res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(frames.map(frame => 'data: ' + JSON.stringify(frame) + '\n\n').join(''));
    });
  });
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve));
  const until = async (label, action) => { const end = Date.now() + 30000; while (Date.now() < end) { const result = await action(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 150)); } throw Error(label); };
  const start = async (marker, directory = project, nativeId) => {
    const home = join(root, marker), codexHome = join(home, '.codex'); await fs.mkdir(codexHome, { recursive: true });
    const canonical = await fs.realpath(directory);
    await fs.writeFile(join(codexHome, 'config.toml'), `model_provider = "openui_local_fixture"\ncheck_for_update_on_startup = false\n[model_providers.openui_local_fixture]\nname = "Disposable local model"\nbase_url = "http://127.0.0.1:${model.address().port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n[projects.${JSON.stringify(canonical)}]\ntrust_level = "trusted"\n`);
    const terminal = pty.spawn(binary, ['--no-alt-screen', '--dangerously-bypass-approvals-and-sandbox', '-C', directory, ...(nativeId ? ['resume', nativeId] : []), marker], { name: 'xterm-256color', cwd: directory, cols: 120, rows: 40, env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: codexHome, TMPDIR: root, TERM: 'xterm-256color', LANG: 'en_US.UTF-8' } });
    const state = { terminal, ended: false, output: '' }; state.exit = new Promise(resolve => terminal.onExit(() => { state.ended = true; resolve(); }));
    terminal.onData(data => { state.output = (state.output + data).slice(-32000); if (data.includes('\x1b[6n')) terminal.write('\x1b[1;1R'); });
    owned.push(state); return state;
  };
  try {
    const first = await start('FIRST_NATIVE_TEST'), second = await start('SECOND_NATIVE_TEST');
    const identities = [];
    for (const [state, reply] of [[first, 'First chat stayed separate.'], [second, 'Second chat stayed separate.']]) {
      identities.push(await until('Native TUI did not save its own reply', async () => {
        if (state.ended) throw Error('Native TUI ended: ' + state.output);
        const identity = await findLiveCodexTranscript(state.terminal.pid);
        return identity && (await fs.readFile(identity.path, 'utf8')).includes(reply) ? identity : null;
      }));
    }
    assert.notEqual(identities[0].nativeId, identities[1].nativeId);
    process.env.OPENUI_DATA_DIR = join(root, 'openui-data');
    const { sessions } = require('../dist/electron/server/services/sessionManager.js');
    const { apiRoutes } = require('../dist/electron/server/routes/api.js');
    const ids = ['local-native-first', 'local-native-second'];
    for (let i = 0; i < owned.length; i++) sessions.set(ids[i], { nodeId: ids[i], pty: owned[i].terminal, agentId: 'codex', agentName: 'Codex', cwd: project, command: 'codex', createdAt: new Date().toISOString(), clients: new Set(), outputBuffer: [], status: 'idle', lastInputTime: 0, lastOutputTime: 0, recentOutputSize: 0, codexSessionId: identities[1 - i].nativeId });
    const messages = [];
    for (let i = 0; i < ids.length; i++) {
      const body = await until('Local chat did not finish linking', async () => {
        const response = await apiRoutes.request(`/sessions/${ids[i]}/messages`); assert.equal(response.status, 200);
        const value = await response.json();
        if (value.state === 'connecting') { assert.deepEqual(value.messages, []); return null; }
        assert.equal(value.codexSessionId, identities[i].nativeId, 'a stale saved ID cannot select the other live chat'); return value;
      });
      assert.ok(body.messages.some(message => message.text?.includes(i ? 'Second chat stayed separate.' : 'First chat stayed separate.')));
      assert.ok(!body.messages.some(message => message.text?.includes(i ? 'First chat stayed separate.' : 'Second chat stayed separate.')));
      messages.push({ id: ids[i], nativeId: body.codexSessionId, ownReplyOnly: true });
      sessions.get(ids[i]).pty = { pid: 1073741824 };
      const gone = await (await apiRoutes.request(`/sessions/${ids[i]}/messages`)).json();
      assert.equal(gone.codexSessionId, undefined);
      assert.deepEqual(gone.messages, [], 'a missing writer cannot fall back to either nearby history');
      sessions.delete(ids[i]);
    }
    first.terminal.kill(); await first.exit;
    const nextProject = join(root, 'moved-project'); await fs.mkdir(nextProject);
    const resumed = await start('FIRST_NATIVE_TEST', nextProject, identities[0].nativeId);
    const resumedIdentity = await until('Resumed local TUI lost its native history', async () => {
      if (resumed.ended) throw Error('Resumed TUI ended: ' + resumed.output);
      return await findLiveCodexTranscript(resumed.terminal.pid);
    });
    assert.equal(resumedIdentity.nativeId, identities[0].nativeId);
    const currentDirectory = execFileSync('/usr/sbin/lsof', ['-a', '-p', String(resumed.terminal.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' });
    assert.ok(currentDirectory.includes('n' + await fs.realpath(nextProject) + '\n'), 'the resumed process actually runs in the new folder');
    const metadata = JSON.parse((await fs.readFile(resumedIdentity.path, 'utf8')).split('\n')[0]).payload;
    assert.equal(await fs.realpath(metadata.cwd), await fs.realpath(project), 'the resumed history still names its original project');
    const evidence = { sameProject: true, realCodexTuis: 3, resumeInAnotherFolder: true, staleIdsCorrected: true, missingWriterNoFallback: true, messages, modelRequests: requests.length, provider: 'scripted loopback; no provider credentials', limitations: ['One Mac; no device handoff or process retirement tested'] };
    if (process.env.OPENUI_TEST_ARTIFACTS) { await fs.mkdir(process.env.OPENUI_TEST_ARTIFACTS, { recursive: true }); await fs.writeFile(join(process.env.OPENUI_TEST_ARTIFACTS, 'native-identity.json'), JSON.stringify(evidence, null, 2)); }
    console.log(JSON.stringify(evidence));
  } catch (error) { for (const state of owned) console.error(state.output.slice(-1500)); throw error; }
  finally {
    for (const state of owned) if (!state.ended) state.terminal.kill();
    await Promise.all(owned.map(async state => { let timer; await Promise.race([state.exit, new Promise(resolve => timer = setTimeout(resolve, 2000))]); clearTimeout(timer); if (!state.ended) { state.terminal.kill('SIGKILL'); await state.exit; } }));
    model.closeAllConnections(); await new Promise(resolve => model.close(resolve)); await fs.rm(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
