// The work log: Pane keeps its own copy of each conversation and the
// decisions made in it, and finds them again. Real server, real `pane log`.
// Run: npm run build:electron && ELECTRON_RUN_AS_NODE=1 electron scripts/test-work-log.cjs
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, existsSync, statSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawn } = require('node:child_process');
const { createServer } = require('node:net');
const temporary = mkdtempSync(join(tmpdir(), 'pane-work-log-'));
process.env.LAUNCH_CWD = temporary;
process.env.OPENUI_DATA_DIR = join(temporary, 'data');
process.env.OPENUI_MULTIPLAYER_DIR = join(temporary, 'multiplayer');
process.env.OPENUI_RUNNERS_DIR = join(temporary, 'runners');
process.env.OPENUI_QUIET = '1';
const { sessions } = require('../dist/electron/server/services/sessionManager.js');
const { archiveChat, searchLog, readArchivedChat } = require('../dist/electron/server/services/workLog.js');
const cli = join(__dirname, '..', 'bin', 'pane.cjs');
const make = (name, agentId = 'claude') => ({ nodeId: `node-${name}`, agentId, agentName: agentId === 'claude' ? 'Claude Code' : 'Codex', customName: name, command: agentId, cwd: temporary, createdAt: '2026-12-01T10:00:00Z', clients: new Set(), outputBuffer: [], status: 'idle', lastInputTime: 0, lastOutputTime: 0, recentOutputSize: 0, pty: { write() {}, kill() {} } });

(async () => {
  const listener = createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  process.env.PORT = String(listener.address().port); await new Promise(resolve => listener.close(resolve));
  const port = await require('../dist/electron/server/index.js').startServer();
  sessions.set('tunnel-chat', make('Design the server mode'));
  sessions.set('names-chat', make('Fix chat names', 'codex'));
  const api = (path, options = {}) => fetch(`http://127.0.0.1:${port}/api${path}`, options);
  const pane = (sessionId, ...args) => new Promise(resolve => {
    const child = spawn(process.execPath, [cli, 'log', ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENUI_PORT: String(port), OPENUI_SESSION_ID: sessionId } });
    let out = '', err = ''; child.stdout.on('data', data => { out += data; }); child.stderr.on('data', data => { err += data; });
    child.on('exit', code => resolve({ code, out: out.trim(), err: err.trim() }));
  });
  try {
    // A conversation is copied as it is read: questions, answers and tool names, not tool output.
    const messages = [
      { id: 'u1', role: 'user', text: 'How should the laptop reach the server?', timestamp: '2026-12-01T10:00:00Z' },
      { id: 't1', role: 'tool', toolName: 'Read', toolSummary: 'server/index.ts', toolOutput: 'SECRET FILE BODY', timestamp: '2026-12-01T10:00:05Z' },
      { id: 'a1', role: 'assistant', text: 'Use an SSH tunnel. Pane keeps listening only on loopback, so nothing new is exposed.', timestamp: '2026-12-01T10:01:00Z' },
    ];
    archiveChat('tunnel-chat', sessions.get('tunnel-chat'), messages);
    const file = join(process.env.OPENUI_DATA_DIR, 'worklog', 'chats', 'tunnel-chat.json');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(readFileSync(file, 'utf8').includes('SECRET FILE BODY'), false);
    assert.deepEqual(readArchivedChat('tunnel-chat').messages.map(message => [message.role, message.text.slice(0, 20)]), [['user', 'How should the lapto'], ['tool', 'Read: server/index.t'], ['assistant', 'Use an SSH tunnel. P']]);
    const written = statSync(file).mtimeMs;
    archiveChat('tunnel-chat', sessions.get('tunnel-chat'), messages);
    assert.equal(statSync(file).mtimeMs, written, 'an unchanged chat is not written again');
    archiveChat('names-chat', sessions.get('names-chat'), [{ id: 's', role: 'system', text: 'startup' }]);
    assert.equal(existsSync(join(process.env.OPENUI_DATA_DIR, 'worklog', 'chats', 'names-chat.json')), false, 'a chat with nothing asked is not kept');

    // Agents write decisions down from inside their chat.
    const saved = await pane('tunnel-chat', 'decision', 'Reach the server through an SSH tunnel,', 'not a public port, because nothing new is exposed.');
    assert.equal(saved.code, 0, saved.err);
    assert.equal((await pane('names-chat', 'note', 'Chat names come from the first real request.')).code, 0);
    assert.equal((await pane('tunnel-chat', 'decision')).code, 1);
    assert.equal((await pane('no-such-chat', 'decision', 'From nowhere')).code, 1);

    // Search needs every word, and puts decisions before the talk around them.
    const found = await pane('names-chat', 'search', 'ssh', 'tunnel');
    assert.equal(found.code, 0);
    const kinds = [...found.out.matchAll(/^\[(\w+)\]/gm)].map(match => match[1]);
    assert.deepEqual(kinds, ['decision', 'answered']);
    assert.match(found.out, /Design the server mode/);
    assert.match((await pane('names-chat', 'search', 'ssh', 'giraffe')).err, /Nothing found/);
    assert.deepEqual(searchLog('first real request').map(hit => hit.kind), ['note']);
    const recent = await pane('tunnel-chat', 'recent');
    assert.match(recent.out, /\[note\].*Fix chat names[\s\S]*\[decision\].*Design the server mode/);

    // The record outlives the chat, and only the person in the app can remove it.
    sessions.delete('tunnel-chat');
    assert.equal((await (await api('/worklog/search?q=loopback')).json()).hits.length, 1);
    assert.equal((await (await api('/worklog/chats/tunnel-chat')).json()).chat, 'Design the server mode');
    assert.equal((await api('/worklog/chats/tunnel-chat', { method: 'DELETE' })).status, 403);
    assert.equal((await api('/worklog/chats/../notes', { method: 'DELETE', headers: { Origin: `http://localhost:${port}` } })).status, 404);
    const removed = await api('/worklog/chats/tunnel-chat', { method: 'DELETE', headers: { Origin: `http://localhost:${port}` } });
    assert.deepEqual(await removed.json(), { removed: true });
    assert.deepEqual(searchLog('tunnel'), []);
    assert.deepEqual(searchLog('first real request').map(hit => hit.kind), ['note'], 'other chats keep their notes');
    // What has not gone to the team yet comes back oldest first, a few at a time.
    const { notesSince } = require('../dist/electron/server/services/workLog.js');
    const unsent = notesSince(0, 1);
    assert.equal(unsent.length, 1); assert.equal(unsent[0].kind, 'note');
    assert.deepEqual(notesSince(unsent[0].at, 5), []);
    assert.equal((await (await api('/worklog/notes?since=0&limit=5')).json()).notes[0].id, unsent[0].id);

    // An agent also finds a teammate's decision, through the agent key the user switched on.
    const { startMultiplayer } = require('../dist/electron/server/multiplayer.js');
    const teamDirectory = join(temporary, 'team');
    const team = await startMultiplayer({ port: 0, directory: teamDirectory, sandbox: { async health() { return { ready: true }; }, async create() {}, async attach() {}, replay() { return ''; }, close() {}, input() {}, resize() {}, async remove() {}, async pause() {} } });
    const base = `http://localhost:${team.port}`;
    const account = (path, { method = 'GET', body, cookie } = {}) => fetch(`${base}/api/multiplayer${path}`, { method, headers: { Origin: base, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const join_ = async (token, name, path) => { const response = await account(path, { method: 'POST', body: { token, name, username: name.toLowerCase(), password: 'a long test password!' } }); return response.headers.get('set-cookie').split(';')[0]; };
    try {
      const ash = await join_(readFileSync(join(teamDirectory, 'setup-key'), 'utf8'), 'Ash', '/setup');
      const invite = await (await account('/invites', { method: 'POST', cookie: ash, body: { name: 'Mahit' } })).json();
      const mahit = await join_(invite.token, 'Mahit', '/accept');
      await account('/log', { method: 'POST', cookie: mahit, body: { entries: [{ id: '0f8fad5b-d9cb-469f-a165-70867728950e', kind: 'decision', text: 'Use Postgres, because the data is relational.', chat: 'Pick a database', agentId: 'codex', project: 'api', at: Date.now() - 5000 }] } });
      assert.match((await pane('names-chat', 'search', 'postgres')).err, /Nothing found/, 'without an agent key, only this computer is searched');
      const key = await (await account('/automation', { method: 'POST', cookie: ash, body: { scopes: [] } })).json();
      const { mkdirSync, writeFileSync } = require('node:fs');
      mkdirSync(process.env.OPENUI_MULTIPLAYER_DIR, { recursive: true });
      writeFileSync(join(process.env.OPENUI_MULTIPLAYER_DIR, 'tool-identity.json'), JSON.stringify({ origin: base, token: key.token, userId: key.userId }));
      const shared = await pane('names-chat', 'search', 'postgres');
      assert.match(shared.out, /\[decision\] \d{4}-\d\d-\d\d · Mahit · Pick a database\nUse Postgres/);
      assert.equal((await (await api('/worklog/search?q=postgres')).json()).hits.length, 0, 'the app asks the team itself; this route adds teammates only when asked');
    } finally { await team.close(); }
    console.log('Work log passed: conversations are copied without tool output, decisions are written and found, records outlive chats and only the user removes them, and agents find teammates\' decisions with their own key.');
  } finally { rmSync(temporary, { recursive: true, force: true }); }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
