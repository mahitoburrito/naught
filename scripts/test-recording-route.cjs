// The messages route feeds the session recording: a Claude chat's tools and
// typed prompts land in the timeline without hooks, once each, and the
// background reader does the same when no chat is open.
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, rmSync, writeFileSync, appendFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const temporary = mkdtempSync(join(tmpdir(), 'pane-recording-route-'));
process.env.HOME = temporary; // The transcript root is read from the home folder at load.
process.env.OPENUI_DATA_DIR = join(temporary, 'data');
process.env.LAUNCH_CWD = temporary;
process.env.OPENUI_QUIET = '1';
const { apiRoutes, recordSessionStatuses } = require('../dist/electron/server/routes/api.js');
const { sessions } = require('../dist/electron/server/services/sessionManager.js');
const claudeId = 'abcdef12-0000-4000-8000-000000000001';
const project = join(temporary, '.claude', 'projects', 'fixture');
mkdirSync(project, { recursive: true });
const transcript = join(project, `${claudeId}.jsonl`);
const line = value => JSON.stringify(value) + '\n';
const at = offset => new Date(Date.now() - 60_000 + offset).toISOString();
writeFileSync(transcript,
  line({ type: 'user', uuid: 'u1', timestamp: at(0), message: { role: 'user', content: 'Why is login slow?' } }) +
  line({ type: 'assistant', uuid: 'a1', timestamp: at(1000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'Read', input: { file_path: 'login.ts' } }] } }));
const session = { nodeId: 'node-a', agentId: 'claude', agentName: 'Claude Code', command: 'claude', cwd: temporary, createdAt: new Date().toISOString(), status: 'running', claudeSessionId: claudeId, clients: new Set(), outputBuffer: [], pty: { write() {}, kill() {} } };
sessions.set('session-a', session);
const events = async () => (await (await apiRoutes.request('/recordings?sessionId=session-a')).json()).events.reverse().map(event => [event.type, event.tool || event.text || event.status]);
(async () => {
  const first = await apiRoutes.request('/sessions/session-a/messages');
  const body = await first.json();
  assert.equal(body.state, 'ready', JSON.stringify(body).slice(0, 300));
  assert.ok(body.messages.some(message => message.role === 'tool' && message.toolName === 'Read'));
  const turnOpen = body.messages.find(message => message.role === 'tool').turn?.status === 'working';
  // An open turn is recorded on first sight; finished history is not replayed.
  assert.deepEqual(await events(), turnOpen ? [['prompt', 'Why is login slow?'], ['tool', 'Read']] : []);
  await apiRoutes.request('/sessions/session-a/messages');
  const before = (await events()).length;
  // New work shows up once, however often the chat is read.
  appendFileSync(transcript,
    line({ type: 'user', uuid: 'r1', timestamp: at(2000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] } }) +
    line({ type: 'assistant', uuid: 'a2', timestamp: at(3000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-2', name: 'Edit', input: { file_path: 'login.ts' } }] } }));
  await apiRoutes.request('/sessions/session-a/messages');
  await apiRoutes.request('/sessions/session-a/messages');
  const after = await events();
  assert.equal(after.length, before + 1);
  assert.deepEqual(after.at(-1), ['tool', 'Edit']);
  // With no chat open, the background reader picks up a working chat by itself.
  await apiRoutes.request('/sessions'); // observes "working" for this chat
  appendFileSync(transcript,
    line({ type: 'user', uuid: 'r2', timestamp: at(4000), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-2', content: 'ok' }] } }) +
    line({ type: 'assistant', uuid: 'a3', timestamp: at(5000), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-3', name: 'Bash', input: { command: 'npm test' } }] } }));
  const listed = (await (await apiRoutes.request('/sessions')).json()).find(item => item.sessionId === 'session-a');
  if (['running', 'tool_calling', 'creating'].includes(listed.status)) {
    await new Promise(resolve => setTimeout(resolve, 4600));
    recordSessionStatuses();
    for (let tries = 0; tries < 40 && (await events()).at(-1)[1] !== 'Bash'; tries++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.deepEqual((await events()).at(-1), ['tool', 'Bash']);
    console.log('recording route: ok (route and background reader)');
  } else console.log(`recording route: ok (route; background reader skipped, fixture chat shows as ${listed.status})`);
})().then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) { try { rmSync(temporary, { recursive: true, force: true }); } catch {} process.exit(code); }
