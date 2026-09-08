import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { captureCodexCheckpoint, readCodexCheckpoint, readCodexRolloutArchive } from '../dist/electron/server/services/codexCheckpoint.js';

const id = randomUUID();
const metadata = { id, session_id: id, cli_version: '0.153.4', cwd: '/Users/ash/project', timestamp: '2026-09-08T12:00:00.000Z', history_mode: 'paginated' };
const record = (type, payload, ordinal) => JSON.stringify({ type, payload, ordinal }) + '\n';
const large = 'Tool result beyond the UI limit. '.repeat(4000);
const raw = Buffer.from(record('session_meta', metadata, 0) + record('response_item', { type: 'function_call_output', call_id: 'old-tool', output: large, extra_native_field: 'preserve me' }, 1) + record('compacted', { message: 'Native compacted state', replacement_history: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Preserve this too' }] }] }, 2));

test('native checkpoint preserves exact bytes, long tool output, unknown fields and compaction records', () => {
  const checkpoint = captureCodexCheckpoint(raw, id);
  assert.deepEqual(readCodexCheckpoint(checkpoint).raw, raw);
  assert.equal(checkpoint.fileName, `rollout-2026-09-08T12-00-00-${id}.jsonl`);
  assert.equal(checkpoint.sourceCwd, metadata.cwd);
  assert.ok(readCodexCheckpoint(checkpoint).raw.toString().includes(large));
  for (const patch of [{ sha256: '0'.repeat(64) }, { bytes: raw.length + 1 }, { fileName: '../../auth.json' }, { sourceCwd: '/another/project' }, { rollout: checkpoint.rollout + '\n' }]) assert.throws(() => readCodexCheckpoint({ ...checkpoint, ...patch }));
});

test('wrong sessions, incomplete writes, active turns and unsupported versions are refused', () => {
  assert.throws(() => captureCodexCheckpoint(raw, randomUUID()), /different thread/);
  assert.throws(() => captureCodexCheckpoint(raw.subarray(0, -1), id), /incomplete/);
  assert.throws(() => captureCodexCheckpoint(Buffer.concat([raw, Buffer.from(record('event_msg', { type: 'task_started' }, 3))]), id), /turn finish/);
  assert.throws(() => captureCodexCheckpoint(Buffer.concat([raw, Buffer.from(record('response_item', { type: 'message' }, 1))]), id), /unordered/);
  assert.throws(() => captureCodexCheckpoint(Buffer.from(record('session_meta', { ...metadata, cli_version: '0.1.0' }, 0)), id), /both computers/);
  assert.throws(() => captureCodexCheckpoint(Buffer.from(record('session_meta', { ...metadata, session_id: randomUUID() }, 0)), id), /child session/);
});

function archive(type = '0', name = '../must-not-be-created', payload = raw) {
  const header = Buffer.alloc(512);
  header.write(name); header.write(payload.length.toString(8).padStart(11, '0') + '\0', 124); header.fill(32, 148, 156); header.write(type, 156);
  const checksum = header.reduce((sum, byte) => sum + byte, 0); header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([header, payload, Buffer.alloc((512 - payload.length % 512) % 512), Buffer.alloc(1024)]);
}
test('Docker snapshot reader reads bytes without extracting paths or following links', () => {
  assert.deepEqual(readCodexRolloutArchive(archive()), raw);
  for (const type of ['1', '2', '3', '5']) assert.throws(() => readCodexRolloutArchive(archive(type)), /Links, folders/);
  const corrupt = archive(); corrupt[0] ^= 1; assert.throws(() => readCodexRolloutArchive(corrupt), /Invalid/);
  assert.throws(() => readCodexRolloutArchive(archive().subarray(0, 600)), /Invalid|incomplete/);
  assert.throws(() => readCodexRolloutArchive(Buffer.concat([archive().subarray(0, -1024), archive()])), /one file/);
});
