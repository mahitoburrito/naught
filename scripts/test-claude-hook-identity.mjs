import test from 'node:test';
import assert from 'node:assert/strict';
import { isForegroundHook, verifyForegroundHook } from '../dist/electron/server/services/claudeHookIdentity.js';
const rows = [
  { pid: 10, parent: 1, group: 10, foreground: 20 }, // PTY login shell
  { pid: 20, parent: 10, group: 20, foreground: 20 }, // foreground Claude
  { pid: 30, parent: 20, group: 20, foreground: 20 }, // hook
  { pid: 40, parent: 20, group: 40, foreground: -1 }, // detached fork
  { pid: 50, parent: 40, group: 40, foreground: -1 },
  { pid: 60, parent: 1, group: 20, foreground: 20 }, // unrelated process
];
test('only the foreground Claude hook can switch the chat history', () => {
  assert.equal(isForegroundHook(rows, 10, 30), true);
  assert.equal(isForegroundHook(rows, 10, 50), false);
  assert.equal(isForegroundHook(rows, 10, 60), false);
  assert.equal(isForegroundHook(rows, 10, 999), false);
});
test('missing and cyclic process trees fail closed', () => {
  assert.equal(isForegroundHook(rows, 999, 30), false);
  assert.equal(isForegroundHook([...rows.filter(row => row.pid !== 20), { pid: 20, parent: 30, group: 20, foreground: 20 }], 10, 30), false);
});
test('untrusted process identifiers never enter a shell', async () => {
  assert.equal(await verifyForegroundHook(10, '$(touch /tmp/pane-invalid)'), false);
  assert.equal(await verifyForegroundHook(10, -1), false);
});
