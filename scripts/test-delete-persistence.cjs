// A chat inside its undo window must not be written back to disk, and a
// finished delete leaves no console buffer behind.
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, existsSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const temporary = mkdtempSync(join(tmpdir(), 'pane-delete-'));
process.env.OPENUI_DATA_DIR = join(temporary, 'data');
process.env.OPENUI_QUIET = '1';
const { saveState, loadState, deleteBuffer } = require('../dist/electron/server/services/persistence.js');
const chat = (id, extra = {}) => ({ nodeId: `node-${id}`, agentId: 'claude', agentName: 'Claude Code', command: 'claude', cwd: temporary, createdAt: new Date().toISOString(), outputBuffer: [`output of ${id}`], ...extra });
try {
  const sessions = new Map([['session-keep', chat('keep')], ['session-gone', chat('gone')]]);
  saveState(sessions);
  assert.deepEqual(loadState().nodes.map(node => node.sessionId), ['session-keep', 'session-gone']);
  // Soft delete: the chat is hidden at once. Quitting now must keep it deleted.
  sessions.get('session-gone').pendingDelete = true;
  saveState(sessions);
  assert.deepEqual(loadState().nodes.map(node => node.sessionId), ['session-keep']);
  // Undo writes it back.
  sessions.get('session-gone').pendingDelete = false;
  saveState(sessions);
  assert.deepEqual(loadState().nodes.map(node => node.sessionId), ['session-keep', 'session-gone']);
  const buffer = join(process.env.OPENUI_DATA_DIR, 'buffers', 'session-gone.txt');
  assert.equal(readFileSync(buffer, 'utf8'), 'output of gone');
  deleteBuffer('session-gone');
  assert.equal(existsSync(buffer), false);
  // Only a plain session id names a buffer; a path never does.
  deleteBuffer('../state'); deleteBuffer('');
  assert.equal(existsSync(join(process.env.OPENUI_DATA_DIR, 'state.json')), true);
  console.log('Delete persistence passed: pending deletes stay deleted across a quit, undo restores, buffers are removed, paths are refused.');
} finally { rmSync(temporary, { recursive: true, force: true }); }
