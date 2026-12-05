// Like Rex: a chat whose agent was running when Pane closed starts again by
// itself. A chat the user had stopped stays stopped, and nothing is tried twice.
// Run: npm run build:electron && ELECTRON_RUN_AS_NODE=1 electron scripts/test-resume-on-start.cjs
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { createServer } = require('node:net');
const { join } = require('node:path');
const temporary = mkdtempSync(join(tmpdir(), 'pane-resume-'));
process.env.LAUNCH_CWD = temporary;
process.env.OPENUI_DATA_DIR = join(temporary, 'data');
process.env.OPENUI_MULTIPLAYER_DIR = join(temporary, 'multiplayer');
process.env.OPENUI_RUNNERS_DIR = join(temporary, 'runners');
process.env.OPENUI_QUIET = '1';
const { saveState, loadState } = require('../dist/electron/server/services/persistence.js');
const { restoreSessions, sessions } = require('../dist/electron/server/services/sessionManager.js');
const chat = (id, extra = {}) => ({ nodeId: `node-${id}`, agentId: 'claude', agentName: 'Claude Code', command: 'claude', cwd: temporary, createdAt: new Date().toISOString(), outputBuffer: [], ...extra });
const running = () => Object.fromEntries(loadState().nodes.map(node => [node.sessionId, node.running]));
(async () => {
  try {
    saveState(new Map([
      ['live-claude', chat('a', { pty: {} })],
      ['live-codex', chat('b', { pty: {}, agentId: 'codex', command: 'codex' })],
      ['stopped-claude', chat('c', { pty: null })],
      // Still waiting on its Resume button from the launch before: not running.
      ['unresumed-claude', chat('d', { pty: null, isRestored: true })],
      // Gemini has no conversation to reopen, so it waits for "Start again".
      ['live-gemini', chat('e', { pty: {}, agentId: 'gemini', command: 'gemini' })],
    ]));
    assert.deepEqual(running(), { 'live-claude': true, 'live-codex': true, 'stopped-claude': false, 'unresumed-claude': false, 'live-gemini': true });
    assert.deepEqual(await restoreSessions(), ['live-claude', 'live-codex']);
    assert.equal([...sessions.values()].every(session => session.pty === null && session.status === 'disconnected'), true);
    // The server saves once before it starts anything: a second launch after a crash resumes nothing.
    saveState(sessions);
    assert.equal(Object.values(running()).some(Boolean), false);

    // The real server, end to end: a harmless command stands in for the agent.
    sessions.clear();
    saveState(new Map([['was-live', chat('live', { pty: {}, command: 'echo resumed-by-itself' })], ['was-stopped', chat('stopped', { pty: null, command: 'echo must-not-run' })]]));
    const listener = createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    process.env.PORT = String(listener.address().port); await new Promise(resolve => listener.close(resolve));
    await require('../dist/electron/server/index.js').startServer();
    assert.equal(Object.values(running()).some(Boolean), false, 'flags are cleared on disk before any chat starts');
    const live = sessions.get('was-live'), stopped = sessions.get('was-stopped');
    for (let tries = 0; tries < 100 && !live.outputBuffer.join('').includes('resumed-by-itself'); tries++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.match(live.outputBuffer.join(''), /resumed-by-itself/);
    assert.equal(live.isRestored, false);
    assert.equal(stopped.pty, null);
    assert.equal(stopped.outputBuffer.join('').includes('must-not-run'), false);
    live.pty.kill();
    console.log('Resume on start passed: running Claude and Codex chats come back, stopped chats and Gemini wait, nothing is tried twice.');
  } finally { rmSync(temporary, { recursive: true, force: true }); }
})().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
