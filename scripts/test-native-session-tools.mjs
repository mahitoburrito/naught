import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
const { SessionTools } = createRequire(import.meta.url)('../resources/multiplayer/session-tools.cjs');
const { resume } = createRequire(import.meta.url)('../resources/multiplayer/codex-permissions.cjs');
const config = () => ({ sessionId: `mp-${randomUUID()}`, nativeId: randomUUID(), cwd: '/workspace/project' });
test('OpenUI context uses the public chat ID, with no fallback to a local runner ID', async () => {
  const value = config(), tools = new SessionTools(value);
  const context = await tools.call('openui_context', {});
  assert.equal(context.currentSessionId, value.sessionId); assert.equal(context.nativeThreadId, value.nativeId);
  await assert.rejects(new SessionTools({ nativeId: value.nativeId, runnerId: `mp-${randomUUID()}` }).call('openui_context', {}), /no checked OpenUI chat identity/);
  await assert.rejects(tools.call('openui_send_session', { with: 'mahit', sessionId: `mp-${randomUUID()}` }), /exact teammate/);
  await assert.rejects(tools.call('session_list', {}), /exact teammate/);
});
test('mixed-person steering cannot borrow or restore another sender’s sharing authority', async () => {
  const tools = new SessionTools(config()), ash = randomUUID(), mahit = randomUUID();
  tools.prompt(ash, false); tools.prompt(mahit, true); tools.prompt(ash, true);
  await assert.rejects(tools.call('openui_send_session', { with: 'richard' }), /fresh prompt/);
  tools.prompt(ash, false);
  const result = tools.call('openui_send_session', { with: 'mahit' });
  const [call] = tools.claim(); assert.equal(call.actorId, ash); assert.deepEqual(tools.claim(), []);
  tools.finish(call.id, { ok: true, data: { id: tools.config.sessionId } });
  assert.equal((await result).id, tools.config.sessionId);
  assert.throws(() => tools.finish(call.id, { ok: true }), /expired/);
});
test('an unconfirmed share is not replayed after losing the desktop reply', async () => {
  const tools = new SessionTools(config(), 30); tools.prompt(randomUUID(), false);
  const result = tools.call('openui_send_session', { with: 'mahit' }); const rejected = assert.rejects(result, /Check this chat’s Share panel/);
  assert.equal(tools.claim().length, 1); assert.equal(tools.claim().length, 0);
  await rejected; assert.equal(tools.pending.size, 0);
});
test('file tools use a checked sender and a fixed deadline, with no host capability arguments', async () => {
  const tools = new SessionTools(config()), actor = randomUUID();
  await assert.rejects(tools.call('openui_share', { path: 'plan.md', kind: 'file', with: 'mahit' }), /fresh prompt/);
  tools.prompt(actor, false);
  for (const extra of [{ sessionId: randomUUID() }, { accountId: actor }, { origin: 'https://example.com' }, { recursive: true }]) await assert.rejects(tools.call('openui_share', { path: 'plan.md', kind: 'file', with: 'mahit', ...extra }), /exact teammate/);
  const before = Date.now(), result = tools.call('openui_share', { path: 'plan.md', kind: 'file', with: 'mahit' });
  const [call] = tools.claim(); assert.equal(call.actorId, actor); assert.ok(call.expiresAt >= before + 90000 && call.expiresAt <= Date.now() + 90000);
  tools.finish(call.id, { ok: true, data: { sync: 'ongoing' } }); assert.equal((await result).sync, 'ongoing');
});
test('keeping a copy accepts one item identity and cannot choose a host folder or account', async () => {
  const tools = new SessionTools(config()), id = `item-${randomUUID()}`;
  await assert.rejects(tools.call('openui_local_items', {}), /fresh prompt/);
  tools.prompt(randomUUID(), false);
  for (const args of [{}, { id, name: 'plan.md' }, { id, path: '/chosen' }, { id, origin: 'https://example.com' }, { name: '../plan.md' }, { name: 'plan.md', accountId: randomUUID() }]) await assert.rejects(tools.call('openui_keep_local', args), /exact shared item/);
  const result = tools.call('openui_keep_local', { name: 'plan.md', from: 'mahit' }), [call] = tools.claim();
  tools.finish(call.id, { ok: true, data: { path: '/workspace/project/plan-copy/plan.md' } });
  assert.equal((await result).path, '/workspace/project/plan-copy/plan.md');
});
test('instruction mount retry keeps the exact thread and permissions, after confirmed absence only', async () => {
  const error = new Error("Failed to initialize session: failed to load AGENTS.md instructions: bwrap: Can't remount readonly on /newroot/workspace/project/.agents");
  const params = { threadId: randomUUID(), permissions: 'openui_shared' }, calls = [];
  const result = await resume(async (method, value) => { calls.push([method, value]); if (calls.length === 1) throw error; return method === 'thread/loaded/list' ? { data: [] } : { thread: { id: value.threadId } }; }, params);
  assert.equal(result.thread.id, params.threadId); assert.deepEqual(calls, [['thread/resume', params], ['thread/loaded/list', undefined], ['thread/resume', params]]);
  for (const loaded of [{ data: [params.threadId] }, {}, null]) {
    let attempts = 0;
    await assert.rejects(resume(async method => { if (method === 'thread/loaded/list') return loaded; attempts++; throw error; }, params), error);
    assert.equal(attempts, 1);
  }
});
test('unknown startup failures and a lost reply never trigger a second resume', async () => {
  for (const message of ['Codex did not confirm thread/resume', 'Codex stopped', 'MCP server failed', 'Login expired']) {
    let calls = 0; await assert.rejects(resume(async () => { calls++; throw new Error(message); }, {}), { message }); assert.equal(calls, 1);
  }
  let calls = 0;
  await assert.rejects(resume(async method => { if (method === 'thread/loaded/list') return { data: [] }; calls++; throw new Error("failed to load AGENTS.md: bwrap: Can't remount readonly"); }, {}), /remount/);
  assert.equal(calls, 2, 'a repeated known failure stops after one retry');
});
