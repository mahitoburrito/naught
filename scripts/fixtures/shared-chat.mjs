// An in-memory receiving runner for API/UI boundary tests. Native handoff and
// filesystem isolation are exercised by test-local-codex-capture-native.cjs.
import { randomUUID } from 'node:crypto';
import { captureCodexCheckpoint } from '../../dist/electron/server/services/codexCheckpoint.js';
export async function seedSharedChat(runtime, owner, bridge, { id = `mp-${randomUUID()}`, sourceId = 'native', name = 'Fix login' } = {}) {
  const nativeId = randomUUID();
  const checkpoint = captureCodexCheckpoint(Buffer.from(JSON.stringify({ type: 'session_meta', payload: { id: nativeId, cli_version: '0.153.4', cwd: '/workspace/project', timestamp: '2026-09-08T12:00:00Z' } }) + '\n'), nativeId);
  const states = new Map();
  const host = hostId => ({
    id: hostId, name: owner.user.name, userId: owner.user.id,
    async checkpoint() { return checkpoint; }, async stage(binding) { states.set(binding.runnerId, 'staged'); },
    async retire(binding) { states.set(binding.runnerId, 'stopped'); }, async restore(binding) { states.set(binding.runnerId, 'active'); },
    async discard(binding) { states.set(binding.runnerId, 'stopped'); }, async activate(binding) { states.set(binding.runnerId, 'active'); },
    async state(binding) { return states.get(binding.runnerId) || 'active'; }, async pause() {},
    messages: () => bridge.messages(sourceId), prompt: (_binding, text, attachments) => bridge.prompt(sourceId, text, attachments),
    image: (_binding, imageId) => bridge.image(sourceId, imageId), upload: (_binding, form) => bridge.upload(sourceId, form),
  });
  runtime.runners.register(host('gateway')); runtime.runners.register(host('fixture-chat'));
  if (!runtime.runners.binding(id)) {
    runtime.store.grant(id, owner.user.id, owner.user.id, name, 'codex');
    await runtime.runners.move(id, owner.user.id, randomUUID(), 'fixture-chat', () => true);
    runtime.store.state.grants[id].sourceSessionId = sourceId; runtime.store.save();
  }
  return { id };
}
