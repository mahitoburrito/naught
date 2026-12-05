// An agent may start other chats only after it says how many and the user
// allows it. Real server and the real `pane` command; the "agents" are a
// stand-in shell that only echoes, so no model is ever called.
// Run: npm run build:electron && ELECTRON_RUN_AS_NODE=1 electron scripts/test-agent-chats.cjs
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, writeFileSync, chmodSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const temporary = mkdtempSync(join(tmpdir(), 'pane-agent-chats-'));
process.env.LAUNCH_CWD = temporary;
process.env.OPENUI_DATA_DIR = join(temporary, 'data');
process.env.OPENUI_MULTIPLAYER_DIR = join(temporary, 'multiplayer');
process.env.OPENUI_RUNNERS_DIR = join(temporary, 'runners');
process.env.OPENUI_QUIET = '1';
// Every "agent" is this shell: it reads what is typed and runs nothing.
const shell = join(temporary, 'echo-shell');
writeFileSync(shell, '#!/bin/sh\nexec cat\n'); chmodSync(shell, 0o755);
process.env.SHELL = shell;
const { sessions } = require('../dist/electron/server/services/sessionManager.js');
const { loadState, saveState } = require('../dist/electron/server/services/persistence.js');
const cli = join(__dirname, '..', 'bin', 'pane.cjs');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  const listener = createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  process.env.PORT = String(listener.address().port); await new Promise(resolve => listener.close(resolve));
  const port = await require('../dist/electron/server/index.js').startServer();
  const parentId = 'parent-chat';
  sessions.set(parentId, { nodeId: 'parent-node', agentId: 'gemini', agentName: 'Gemini', command: 'gemini', cwd: temporary, createdAt: new Date().toISOString(), clients: new Set(), outputBuffer: [], status: 'idle', lastInputTime: 0, lastOutputTime: 0, recentOutputSize: 0, pty: { write() {}, kill() {} } });
  const api = (path, options = {}) => fetch(`http://127.0.0.1:${port}/api${path}`, options);
  const pane = (...args) => new Promise(resolve => {
    const child = spawn(process.execPath, [cli, 'chats', ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENUI_PORT: String(port), OPENUI_SESSION_ID: parentId } });
    let out = '', err = ''; child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { err += data; });
    child.on('exit', code => resolve({ code, out: out.trim(), err: err.trim() }));
  });
  const listed = async () => (await (await api('/sessions')).json()).find(session => session.sessionId === parentId);
  try {
    // The launcher agents call is on their PATH.
    const { agentBinDir } = require('../dist/electron/server/services/agentCli.js');
    assert.equal(existsSync(join(agentBinDir(), 'pane')), true);

    // Nothing starts without asking first.
    const early = await pane('start', 'codex', 'Fix the login redirect');
    assert.equal(early.code, 1); assert.match(early.err, /Ask first/);
    assert.equal((await pane('request', '99', 'too many')).code, 1);
    assert.equal(sessions.size, 1);

    // The agent asks for two and waits. The chat shows as waiting on its person.
    const asking = pane('request', '2', 'compare', 'two', 'fixes');
    let request; for (let tries = 0; tries < 50 && !request; tries++) { await pause(100); request = (await listed()).spawnRequest; }
    assert.deepEqual({ count: request.count, reason: request.reason }, { count: 2, reason: 'compare two fixes' });
    assert.equal((await listed()).status, 'waiting_input');
    // A command typed in a shell cannot say yes for the user; the app can.
    const answer = (headers = {}) => api(`/agent-chats/requests/${request.id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ allow: true }) });
    assert.equal((await answer()).status, 403);
    assert.equal((await answer({ Origin: `http://localhost:${port}` })).status, 200);
    const asked = await asking;
    assert.equal(asked.code, 0); assert.match(asked.out, /Allowed: you may start 2 chats/);
    assert.equal((await listed()).spawnRequest, undefined);

    // Two chats start, tied to the chat that asked. A third does not.
    const first = await pane('start', 'codex', '--name', 'Fix A', 'Try', 'the', 'first', 'fix');
    assert.equal(first.code, 0, first.err);
    const second = await pane('start', 'claude', 'Try the second fix');
    assert.equal(second.code, 0, second.err);
    const third = await pane('start', 'codex', 'One too many');
    assert.equal(third.code, 1); assert.match(third.err, /Ask first/);
    const child = sessions.get(first.out);
    assert.equal(child.parentSessionId, parentId);
    assert.equal(child.customName, 'Fix A');
    assert.equal(child.cwd, temporary);
    assert.equal(sessions.get(second.out).agentId, 'claude');
    assert.equal(sessions.size, 3);
    const all = await (await api('/sessions')).json();
    assert.equal(all.find(session => session.sessionId === first.out).parentSessionId, parentId);

    // It can see and steer its own chats, and no one else's.
    const list = await pane('list');
    assert.equal(list.code, 0); assert.match(list.out, new RegExp(`${first.out}\\tcodex`)); assert.match(list.err, /You may start 0 more/);
    const read = await pane('read', first.out);
    assert.equal(read.code, 0); assert.match(read.out, /state: starting/);
    assert.equal((await pane('read', parentId)).code, 1);
    assert.equal((await pane('send', parentId, 'hello')).code, 1);
    const outsider = await api(`/agent-chats/${first.out}?parent=someone-else`);
    assert.equal(outsider.status, 404);

    // Saying no leaves the agent with nothing to start.
    const refused = pane('request', '1', 'one more');
    let again; for (let tries = 0; tries < 50 && !again; tries++) { await pause(100); again = (await listed()).spawnRequest; }
    await api(`/agent-chats/requests/${again.id}/answer`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}` }, body: JSON.stringify({ allow: false }) });
    assert.equal((await refused).code, 2);
    assert.equal((await pane('start', 'codex', 'Still no')).code, 1);

    // Who started a chat is remembered across a restart.
    saveState(sessions);
    assert.equal(loadState().nodes.find(node => node.sessionId === first.out).parentSessionId, parentId);
    console.log('Agent chats passed: ask first, the user answers, a counted allowance, started chats are tied to their starter and stay private to it.');
  } finally {
    for (const session of sessions.values()) try { session.pty?.kill(); } catch { /* already gone */ }
    rmSync(temporary, { recursive: true, force: true });
  }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
