import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, stat, symlink, link } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { findLiveCodexTranscript } from '../dist/electron/server/services/localCodexIdentity.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'openui-live-identity-')), cwd = join(root, 'project'), files = [];
  await mkdir(cwd);
  const processes = [{ pid: 10, parent: 1, started: 'terminal one' }, { pid: 11, parent: 10, started: 'codex one' }, { pid: 20, parent: 1, started: 'terminal two' }, { pid: 21, parent: 20, started: 'codex two' }];
  const add = async (pid, source = 'cli') => {
    const id = randomUUID(), home = join(root, String(pid)), dir = join(home, 'sessions/2026/09/08');
    await mkdir(dir, { recursive: true }); await mkdir(join(home, 'thread-writer-locks'), { recursive: true });
    const path = join(dir, `rollout-2026-09-08T12-00-00-${id}.jsonl`), lock = join(home, 'thread-writer-locks', `${id}.lock`);
    await writeFile(path, JSON.stringify({ type: 'session_meta', payload: { id, session_id: id, cwd, source } }) + '\n'); await writeFile(lock, '');
    for (const name of [path, lock]) files.push({ pid, command: 'codex', fd: String(files.length + 10), type: 'REG', inode: String((await stat(name)).ino), path: name });
    return { id, path, lock };
  };
  const inspector = { processes: async () => processes, files: async pids => files.filter(file => pids.includes(file.pid)) };
  return { root, cwd, files, processes, inspector, add, close: () => rm(root, { recursive: true, force: true }) };
}

test('two live chats in the same project keep their own exact native histories', async () => {
  const f = await fixture(); try {
    const a = await f.add(11), b = await f.add(21);
    assert.equal((await findLiveCodexTranscript(10, f.inspector)).nativeId, a.id);
    assert.equal((await findLiveCodexTranscript(20, f.inspector)).nativeId, b.id);
    await f.add(11, { subagent: { parent_thread_id: a.id } });
    assert.equal((await findLiveCodexTranscript(10, f.inspector)).nativeId, a.id, 'a child agent cannot replace its parent chat');
    await f.add(11);
    assert.equal(await findLiveCodexTranscript(10, f.inspector), null, 'multiple root writers are ambiguous');
  } finally { await f.close(); }
});

test('an open history needs the matching native writer lock and exact metadata', async () => {
  const f = await fixture(); try {
    const a = await f.add(11), lock = f.files.pop();
    assert.equal(await findLiveCodexTranscript(10, f.inspector), null);
    f.files.push(lock);
    await writeFile(a.path, JSON.stringify({ type: 'session_meta', payload: { id: randomUUID(), cwd: f.cwd, source: 'cli' } }) + '\n');
    assert.equal(await findLiveCodexTranscript(10, f.inspector), null);
    await writeFile(a.path, JSON.stringify({ type: 'session_meta', payload: { id: a.id, cwd: f.root, source: 'cli' } }) + '\n');
    assert.equal((await findLiveCodexTranscript(10, f.inspector)).nativeId, a.id, 'old project metadata does not replace the actual live identity');
  } finally { await f.close(); }
});

test('PID reuse, a changed terminal, and reparented writers invalidate discovery', async () => {
  const f = await fixture(); try {
    await f.add(11);
    for (const change of [rows => rows[1].started = 'replacement', rows => rows[0].started = 'replacement', rows => rows[1].parent = 20]) {
      let call = 0;
      const inspector = { ...f.inspector, processes: async () => { const rows = structuredClone(f.processes); if (++call === 2) change(rows); return rows; } };
      assert.equal(await findLiveCodexTranscript(10, inspector), null);
    }
  } finally { await f.close(); }
});

test('linked, replaced, incomplete and oversized metadata files are not accepted', async () => {
  const f = await fixture(); try {
    const a = await f.add(11);
    await link(a.path, join(f.root, 'duplicate'));
    assert.equal(await findLiveCodexTranscript(10, f.inspector), null);
    await rm(join(f.root, 'duplicate'));
    await writeFile(a.path, '{"type":"session_meta"');
    assert.equal(await findLiveCodexTranscript(10, f.inspector), null);
    await writeFile(a.path, JSON.stringify({ type: 'session_meta', payload: { id: a.id, cwd: f.cwd, source: 'cli', padding: 'x'.repeat(1024 * 1024) } }) + '\n');
    assert.equal(await findLiveCodexTranscript(10, f.inspector), null);
    await rm(a.path); await symlink(join(f.root, 'missing'), a.path);
    assert.equal(await findLiveCodexTranscript(10, f.inspector), null);
  } finally { await f.close(); }
});
