import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat, rename } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { LocalCodexCapture } from '../dist/electron/server/services/localCodexCapture.js';
import { localChatBlocked, holdLocalChat, releaseLocalChat } from '../dist/electron/server/services/localChatFence.js';
import { restoreDesktopSourceFences } from '../dist/electron/server/services/desktopLocalSources.js';

async function fixture({ active = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'openui-local-capture-')), directory = join(root, 'move'), nativeId = randomUUID(), moveId = randomUUID(), sessionId = 'local-' + randomUUID();
  const home = join(root, 'codex'), folder = join(home, 'sessions/2026/09/08');
  await mkdir(folder, { recursive: true }); await mkdir(join(home, 'thread-writer-locks'));
  const path = join(folder, `rollout-2026-09-08T12-00-00-${nativeId}.jsonl`), lock = join(home, 'thread-writer-locks', nativeId + '.lock');
  const rows = [{ type: 'session_meta', payload: { id: nativeId, session_id: nativeId, source: 'cli', cli_version: '0.153.4', cwd: root, timestamp: '2026-09-08T12:00:00.000Z' } }, { type: 'response_item', payload: { type: 'message', content: [{ type: 'output_text', text: 'Full native history.' }] } }];
  if (active) rows.push({ type: 'event_msg', payload: { type: 'task_started' } });
  const bytes = rows.map(row => JSON.stringify(row) + '\n').join(''); await writeFile(path, bytes); await writeFile(lock, '');
  const processes = [{ pid: 1000001, parent: 1, started: 'original terminal', state: 'S' }, { pid: 1000002, parent: 1000001, started: 'original Codex', state: 'S' }, { pid: process.pid, parent: process.ppid, started: 'test server', state: 'S' }];
  const files = [];
  for (const name of [path, lock]) files.push({ pid: 1000002, command: 'codex', fd: String(files.length + 10), type: 'REG', inode: String((await stat(name)).ino), path: name });
  const calls = [], terminal = { pid: 1000001 }; let ignoreKill = false, inspectFails = false;
  const options = { directory, sessionId, moveId, terminal: () => terminal, drain: async () => { assert.ok(localChatBlocked(sessionId)); }, timeout: 80,
    inspector: { processes: async () => { if (inspectFails) throw Error('Process inspection unavailable'); return structuredClone(processes); }, files: async pids => files.filter(file => pids.includes(file.pid)) },
    signal(pid, signal) {
      const journal = JSON.parse(readFileSync(join(directory, 'source.json'), 'utf8'));
      assert.ok(journal.held.some(p => p.pid === pid), 'signal ownership is durable first');
      assert.equal(journal.phase, signal === 'SIGSTOP' ? 'freezing' : signal === 'SIGCONT' ? 'restoring' : 'retiring');
      assert.ok(localChatBlocked(sessionId)); calls.push([pid, signal]);
      if (signal === 'SIGKILL' && ignoreKill) return;
      processes.find(p => p.pid === pid).state = signal === 'SIGSTOP' ? 'T' : signal === 'SIGCONT' ? 'S' : 'Z';
    } };
  return { root, directory, sessionId, moveId, nativeId, bytes, path, processes, options, calls, capture: new LocalCodexCapture(options), setIgnoreKill: value => ignoreKill = value, setInspectFails: value => inspectFails = value,
    close: async () => { releaseLocalChat(sessionId, moveId); await rm(root, { recursive: true, force: true }); } };
}

test('capture pauses its own tree, keeps full bytes, and restores after a restart', async () => {
  const f = await fixture(); try {
    const checkpoint = await f.capture.checkpoint();
    assert.equal(Buffer.from(checkpoint.rollout, 'base64').toString(), f.bytes);
    assert.deepEqual(f.calls, [[1000001, 'SIGSTOP'], [1000002, 'SIGSTOP']]);
    assert.equal(f.capture.phase, 'frozen'); assert.ok(localChatBlocked(f.sessionId));
    const reopened = new LocalCodexCapture(f.options);
    assert.equal((await reopened.checkpoint()).sha256, checkpoint.sha256);
    await reopened.restore(); assert.equal(reopened.phase, 'restored');
    assert.deepEqual(f.calls.slice(-2), [[1000002, 'SIGCONT'], [1000001, 'SIGCONT']]);
    assert.equal(localChatBlocked(f.sessionId), false);
  } finally { await f.close(); }
});

test('personal desktop source journals restore fences before local input opens', async () => {
  const f = await fixture();
  try {
    await f.capture.checkpoint();
    const root = join(f.root, 'sources'), parent = join(root, 'a'.repeat(64), 'runners', `mp-${randomUUID()}`);
    await mkdir(parent, { recursive: true }); await rename(f.directory, join(parent, f.moveId));
    releaseLocalChat(f.sessionId, f.moveId); assert.equal(localChatBlocked(f.sessionId), false);
    restoreDesktopSourceFences(root); assert.equal(localChatBlocked(f.sessionId), true);
  } finally { await f.close(); }
});

test('an active turn is refused and its original processes become usable again', async () => {
  const f = await fixture({ active: true }); try {
    await assert.rejects(f.capture.checkpoint(), /turn finish/);
    assert.equal(f.capture.phase, 'restored'); assert.equal(localChatBlocked(f.sessionId), false);
    assert.ok(f.processes.every(p => p.state === 'S'));
    assert.equal(await readFile(f.path, 'utf8'), f.bytes);
  } finally { await f.close(); }
});

test('retirement needs positive process exit, survives a lost stop reply, and never restores', async () => {
  const f = await fixture(); try {
    await f.capture.checkpoint(); f.setIgnoreKill(true);
    await assert.rejects(f.capture.retire(), /process to stop/);
    assert.equal(f.capture.phase, 'retiring'); assert.ok(localChatBlocked(f.sessionId));
    await assert.rejects(f.capture.restore(), /cannot start again/);
    f.setIgnoreKill(false); const reopened = new LocalCodexCapture(f.options); await reopened.retire();
    assert.equal(reopened.phase, 'retired'); assert.ok(localChatBlocked(f.sessionId));
    const count = f.calls.length; await reopened.retire(); assert.equal(f.calls.length, count, 'retirement retry does not signal again');
  } finally { await f.close(); }
});

test('PID replacement, unknown process state and a changed checkpoint cannot be treated as a completed handoff', async () => {
  const f = await fixture(); try {
    await f.capture.checkpoint(); f.setInspectFails(true);
    await assert.rejects(f.capture.retire(), /inspection unavailable/); assert.equal(f.capture.phase, 'retiring');
    f.setInspectFails(false); f.processes[1].started = 'replacement process'; f.processes[1].state = 'S';
    await f.capture.retire(); assert.ok(!f.calls.some(([pid, signal]) => pid === 1000002 && signal === 'SIGKILL'));
    assert.equal(f.processes[1].state, 'S');
  } finally { await f.close(); }
  const changed = await fixture(); try {
    await changed.capture.checkpoint(); await writeFile(join(changed.directory, 'checkpoint.json'), '{}');
    await assert.rejects(changed.capture.retire(), /Invalid native/); assert.equal(changed.capture.phase, 'frozen');
    await changed.capture.restore();
  } finally { await changed.close(); }
});

test('another move cannot unlock a source, and replaced native files are not copied', async () => {
  const f = await fixture(); try {
    holdLocalChat(f.sessionId, f.moveId); releaseLocalChat(f.sessionId, randomUUID());
    assert.ok(localChatBlocked(f.sessionId)); assert.throws(() => holdLocalChat(f.sessionId, randomUUID()), /already has/);
    releaseLocalChat(f.sessionId, f.moveId);
    const drain = f.options.drain;
    f.options.drain = async () => { await drain(); await rename(f.path, f.path + '.old'); await writeFile(f.path, f.bytes); };
    await assert.rejects(f.capture.checkpoint(), /identity changed|history file changed/);
    assert.equal(localChatBlocked(f.sessionId), false); assert.ok(f.processes.every(p => p.state === 'S'));
  } finally { await f.close(); }
});

test('recovery refuses to signal a source that now contains its own server', async () => {
  const f = await fixture(); try {
    await f.capture.checkpoint();
    f.processes.find(p => p.pid === process.pid).parent = 1000002;
    const reopened = new LocalCodexCapture(f.options), before = f.calls.length;
    await assert.rejects(reopened.restore(), /cannot signal its own server/);
    assert.equal(f.calls.length, before); assert.ok(localChatBlocked(f.sessionId));
  } finally { await f.close(); }
});

test('an unreadable process state cannot confirm that the source resumed', async () => {
  const f = await fixture(); try {
    await f.capture.checkpoint(); delete f.processes[1].state;
    await assert.rejects(f.capture.restore(), /confirm.*resumed/);
    assert.equal(f.capture.phase, 'restoring'); assert.ok(localChatBlocked(f.sessionId));
    f.processes[1].state = 'T'; await f.capture.restore();
    assert.equal(localChatBlocked(f.sessionId), false);
  } finally { await f.close(); }
});

test('a stale capture object cannot overwrite retirement or unlock the old chat', async () => {
  const f = await fixture(); try {
    await f.capture.checkpoint();
    const reopened = new LocalCodexCapture(f.options); await reopened.retire();
    const before = f.calls.length;
    await assert.rejects(f.capture.restore(), /handoff changed/);
    await assert.rejects(f.capture.checkpoint(), /handoff changed/);
    assert.equal(f.calls.length, before); assert.ok(localChatBlocked(f.sessionId));
    assert.equal(JSON.parse(await readFile(join(f.directory, 'source.json'), 'utf8')).phase, 'retired');
  } finally { await f.close(); }
});

test('the supported 128-process tree can finish its final pause check', async () => {
  const f = await fixture(); try {
    for (let n = 3; n <= 128; n++) f.processes.push({ pid: 1000000 + n, parent: 1000001, started: 'child ' + n, state: 'S' });
    await f.capture.checkpoint(); assert.equal(f.calls.length, 128);
    await f.capture.restore(); assert.equal(localChatBlocked(f.sessionId), false);
    assert.ok(f.processes.every(p => p.state === 'S'));
  } finally { await f.close(); }
});
