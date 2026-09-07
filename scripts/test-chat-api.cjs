// Route integration with a fake PTY and its own persisted state. No agent starts.
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, dirname } = require('node:path');
const temporary = mkdtempSync(join(tmpdir(), 'openui-chat-api-'));
process.env.LAUNCH_CWD = temporary;
const { sessions } = require('../dist/electron/server/services/sessionManager.js');
const { apiRoutes } = require('../dist/electron/server/routes/api.js');
const writes = [];
const id = `image-api-${Date.now()}`;
const session = { id, sessionId: id, nodeId: id, agentId: 'test', agentName: 'Test', cwd: temporary, command: 'test', status: 'idle', createdAt: new Date().toISOString(), clients: new Set(), outputBuffer: [], pty: { write: value => writes.push(value), kill() {} } };
sessions.set(id, session);
let imageDirectory;
(async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const form = new FormData(); form.append('image', new File([png], 'test.png', { type: 'image/png' }));
  const response = await apiRoutes.request(`/sessions/${id}/upload-image`, { method: 'POST', body: form });
  assert.equal(response.status, 200);
  const uploaded = await response.json();
  assert.ok(uploaded.attachment.id);
  imageDirectory = dirname(uploaded.filePath);
  assert.deepEqual(writes, [], 'staging an image must not type into the terminal');
  const image = await apiRoutes.request(`/sessions/${id}/images/${uploaded.attachment.id}`);
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('Content-Type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  const invalid = new FormData(); invalid.append('image', new File(['bad'], 'bad.png', { type: 'image/png' }));
  assert.equal((await apiRoutes.request(`/sessions/${id}/upload-image`, { method: 'POST', body: invalid })).status, 400);
  const prompts = await Promise.all(['First message', 'Second message'].map(text => apiRoutes.request(`/sessions/${id}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) })));
  assert.ok(prompts.every(response => response.status === 200));
  assert.deepEqual(writes, ['\x1b[200~First message\x1b[201~', '\r', '\x1b[200~Second message\x1b[201~', '\r'], 'two users cannot interleave paste and Return');
  const deletion = await apiRoutes.request(`/sessions/${id}/soft-delete`, { method: 'POST' });
  assert.equal(deletion.status, 200);
  const { expiresAt } = await deletion.json();
  assert.ok(expiresAt - Date.now() > 9000);
  assert.equal(session.pendingDelete, true);
  assert.equal((await apiRoutes.request(`/sessions/${id}/undo-delete`, { method: 'POST' })).status, 200);
  assert.equal(session.pendingDelete, false);
  assert.equal(session.deleteTimeout, undefined);
  console.log('Chat API integration passed: upload, preview bytes, bad image, no premature send, delete deadline, and undo.');
})().then(() => finish(0), error => { console.error(error); finish(1); });
function finish(code) {
  if (session.deleteTimeout) clearTimeout(session.deleteTimeout);
  sessions.delete(id);
  if (imageDirectory) rmSync(imageDirectory, { recursive: true, force: true });
  rmSync(temporary, { recursive: true, force: true });
  process.exit(code);
}
