// Isolated title lifecycle checks; never starts an agent or calls a model.
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const temporary = mkdtempSync(join(tmpdir(), 'pane-title-lifecycle-'));
process.env.LAUNCH_CWD = temporary;
process.env.OPENUI_DATA_DIR = join(temporary, 'data');
process.env.OPENUI_MULTIPLAYER_DIR = join(temporary, 'multiplayer');
const generator = require('../dist/electron/server/services/titleGenerator.js');
const pending = [];
generator.generateSessionTitle = () => new Promise(resolve => pending.push(resolve));
const { sessions, scheduleSessionTitleGeneration, nameSessionFromTranscript, restoreSessions } = require('../dist/electron/server/services/sessionManager.js');
const { saveState, loadState } = require('../dist/electron/server/services/persistence.js');
const { apiRoutes } = require('../dist/electron/server/routes/api.js');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const row = { nodeId: 'title-node', pty: null, agentId: 'test', agentName: 'Test', command: 'test', cwd: temporary, createdAt: '2026-10-20T00:00:00Z', clients: new Set(), outputBuffer: [], status: 'disconnected', lastInputTime: 1792900000000, lastOutputTime: 0, recentOutputSize: 0 };
(async () => {
  sessions.set('title-chat', row);
  scheduleSessionTitleGeneration('title-chat', 'Please can you fix the Stripe spinner');
  assert.equal(row.customName, 'Fix the Stripe spinner', 'a readable fallback appears immediately');
  await pause(1250); assert.equal(pending.length, 1);
  scheduleSessionTitleGeneration('title-chat', 'Also add a regression test');
  pending[0]('Stale result'); await pause(10);
  assert.notEqual(row.customName, 'Stale result', 'an older provider reply cannot rename a newer turn');
  await pause(1250); pending[1]('Fix Stripe spinner'); await pause(10);
  assert.equal(row.customName, 'Fix Stripe spinner');
  scheduleSessionTitleGeneration('title-chat', 'Check the final change');
  await pause(1250);
  const patch = await apiRoutes.request('/sessions/title-chat', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customName: 'Fix Stripe spinner' }) });
  assert.equal(patch.status, 200); assert.equal(row.generatedTitle, undefined, 'a manual name stays manual even when its text matches');
  pending[2]('Unwanted new name'); await pause(10);
  assert.equal(row.customName, 'Fix Stripe spinner');
  for (const customName of [42, null, 'x'.repeat(121)]) {
    assert.equal((await apiRoutes.request('/sessions/title-chat', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ customName }) })).status, 400);
  }
  row.generatedTitle = row.customName;
  for (let i = 0; i < 10; i++) scheduleSessionTitleGeneration('title-chat', `Follow up ${i}`, { localOnly: true });
  assert.equal(row.titlePromptHistory.length, 8);
  assert.equal(row.titlePromptHistory[0], 'Please can you fix the Stripe spinner', 'bounded history keeps the original task');
  await pause(1250);
  saveState(sessions);
  assert.equal(loadState().nodes[0].lastActivityAt, row.lastInputTime);
  sessions.clear(); await restoreSessions();
  const list = await (await apiRoutes.request('/sessions')).json();
  assert.equal(list[0].lastActivityAt, row.lastInputTime, 'recency survives a restart');
  assert.equal(list.length, 1);
  // A prompt that never went through the composer still names its chat: the
  // first real request in the conversation does, and only while it has no name.
  const quiet = { ...row, nodeId: 'quiet-node', customName: undefined, generatedTitle: undefined, titlePromptHistory: undefined, clients: new Set() };
  sessions.set('quiet-chat', quiet);
  nameSessionFromTranscript('quiet-chat', [{ role: 'assistant', text: 'Ready.' }, { role: 'user', text: '/model' }, { role: 'user', text: 'Please can you fix the login redirect' }, { role: 'user', text: 'Also rename the button' }]);
  assert.equal(quiet.customName, 'Fix the login redirect');
  assert.deepEqual(quiet.titlePromptHistory, ['Please can you fix the login redirect']);
  nameSessionFromTranscript('quiet-chat', [{ role: 'user', text: 'Something else entirely' }]);
  assert.equal(quiet.customName, 'Fix the login redirect', 'a named chat is left alone');
  const renamed = { ...row, nodeId: 'renamed-node', customName: 'My own name', generatedTitle: undefined, titlePromptHistory: undefined, clients: new Set() };
  sessions.set('renamed-chat', renamed);
  nameSessionFromTranscript('renamed-chat', [{ role: 'user', text: 'Fix the login redirect' }]);
  assert.equal(renamed.customName, 'My own name');
  console.log('Title lifecycle passed: immediate fallback, stale replies, manual names, history, persisted recency, names from the first prompt.');
})().then(() => { sessions.clear(); rmSync(temporary, { recursive: true, force: true }); process.exit(0); }, error => { console.error(error); sessions.clear(); rmSync(temporary, { recursive: true, force: true }); process.exit(1); });
