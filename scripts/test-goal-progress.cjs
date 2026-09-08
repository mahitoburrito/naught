// Real SQLite + HTTP routes, with a disposable home and no live agent.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'openui-goal-progress-'));
const originalHome = os.homedir;
os.homedir = () => temporary;
process.env.OPENUI_DATA_DIR = path.join(temporary, 'data');
const { readCodexGoal } = require('../dist/electron/server/services/chatGoal.js');
const { parseCodexConversation } = require('../dist/electron/server/services/chatTranscript.js');
const { apiRoutes } = require('../dist/electron/server/routes/api.js');
const { sessions } = require('../dist/electron/server/services/sessionManager.js');
const home = path.join(temporary, '.codex'), nativeId = randomUUID(), otherId = randomUUID();
let db;
(async () => {
  assert.deepEqual(readCodexGoal(home, nativeId), { available: false, goal: null });
  assert.equal(fs.existsSync(home), false, 'reading must not create a Codex home or database');
  const directory = path.join(home, 'sessions/2026/09/08'); fs.mkdirSync(directory, { recursive: true });
  db = new DatabaseSync(path.join(home, 'goals_1.sqlite'));
  db.exec('CREATE TABLE thread_goals(thread_id TEXT PRIMARY KEY,objective TEXT,status TEXT,token_budget INTEGER,tokens_used INTEGER,time_used_seconds INTEGER,created_at_ms INTEGER,updated_at_ms INTEGER)');
  const insert = db.prepare('INSERT INTO thread_goals VALUES(?,?,?,?,?,?,?,?)');
  insert.run(nativeId, 'Make chat goals visible', 'active', 50000, 12000, 125, 100000, 225000);
  insert.run(otherId, 'OTHER PRIVATE GOAL', 'active', null, 50, 1, 100000, 101000);
  const snapshot = readCodexGoal(home, nativeId);
  assert.equal(snapshot.available, true); assert.equal(snapshot.goal.tokensUsed, 12000);
  assert.equal(JSON.stringify(snapshot).includes('OTHER PRIVATE GOAL'), false);
  assert.equal(snapshot.goal.threadId, undefined, 'native IDs are not needed by the shared UI');
  assert.deepEqual(readCodexGoal(home, "' OR 1=1 --"), { available: false, goal: null });
  const rows = [
    { type: 'session_meta', payload: { id: nativeId, cwd: temporary } },
    { type: 'event_msg', payload: { type: 'thread_goal_updated', threadId: nativeId, goal: { threadId: nativeId, ...snapshot.goal } } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<codex_internal_context source="goal">Continue the goal</codex_internal_context>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Show goal progress' }] } },
  ];
  const raw = rows.map(JSON.stringify).join('\n') + '\n';
  const parsed = parseCodexConversation(raw);
  assert.equal(parsed.goal.objective, 'Make chat goals visible');
  assert.equal(parsed.messages.filter(row => row.role === 'user').length, 1, 'internal goal instructions stay out of the chat');
  const foreign = { type: 'event_msg', payload: { type: 'thread_goal_updated', threadId: otherId, goal: { threadId: otherId, ...snapshot.goal, objective: 'OTHER PRIVATE GOAL' } } };
  assert.equal(parseCodexConversation(raw + JSON.stringify(foreign)).goal.objective, snapshot.goal.objective);
  const file = path.join(directory, `rollout-2026-09-08T00-00-00-${nativeId}.jsonl`); fs.writeFileSync(file, raw);
  const id = 'goal-api';
  sessions.set(id, { id, sessionId: id, nodeId: id, codexSessionId: nativeId, agentId: 'codex', agentName: 'Codex', cwd: temporary, command: 'codex', status: 'idle', createdAt: new Date().toISOString(), isRestored: true, clients: new Set(), outputBuffer: [] });
  const request = etag => apiRoutes.request(`/sessions/${id}/messages`, { headers: etag ? { 'If-None-Match': etag } : {} });
  let response = await request(), body = await response.json(), etag = response.headers.get('etag');
  assert.equal(body.goal.tokensUsed, 12000); assert.equal(body.goalState, 'live');
  assert.equal((await request(etag)).status, 304);
  const before = fs.statSync(file).mtimeMs;
  db.prepare('UPDATE thread_goals SET tokens_used=?,time_used_seconds=?,status=? WHERE thread_id=?').run(21000, 190, 'paused', nativeId);
  response = await request(etag); assert.equal(response.status, 200, 'goal-only changes must invalidate the chat cache');
  body = await response.json(); etag = response.headers.get('etag');
  assert.equal(body.goal.status, 'paused'); assert.equal(body.goal.tokensUsed, 21000); assert.equal(body.goal.timeUsedSeconds, 190);
  assert.equal(fs.statSync(file).mtimeMs, before, 'the transcript was not touched');
  for (const status of ['blocked', 'usage_limited', 'budget_limited', 'complete']) {
    db.prepare('UPDATE thread_goals SET status=? WHERE thread_id=?').run(status, nativeId);
    response = await request(etag); assert.equal(response.status, 200); assert.equal((await response.json()).goal.status, status); etag = response.headers.get('etag');
  }
  db.prepare('DELETE FROM thread_goals WHERE thread_id=?').run(nativeId);
  response = await request(etag); body = await response.json();
  assert.equal(response.status, 200); assert.equal(body.goal, null, 'deleted goal must not reappear from old transcript events');
  db.close(); db = undefined;
  fs.writeFileSync(path.join(home, 'goals_1.sqlite'), 'unreadable database');
  body = await (await request()).json(); assert.equal(body.state, 'ready'); assert.equal(body.goalState, 'unavailable');
  assert.equal(body.goal.objective, 'Make chat goals visible', 'old snapshot is explicitly marked unavailable');
  console.log('Goal progress passed: real SQLite, exact thread isolation, live counter/status changes, ETag invalidation, deletion, unavailable reads, and hidden control messages.');
})().then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) { db?.close(); sessions.clear(); os.homedir = originalHome; fs.rmSync(temporary, { recursive: true, force: true }); process.exit(code); }
