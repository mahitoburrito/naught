import test from 'node:test';
import assert from 'node:assert/strict';
import { isAgentInputPromptReady } from '../dist/electron/server/services/sessionManager.js';

const current = '\x1b[1m>_ OpenAI Codex (v0.153.4)\x1b[0m\nmodel: gpt-6-astra xhigh\ndirectory: /private/tmp/workspace\n› Ask Codex to do anything';
const compact = '>_OpenAI Codex (v0.162.1)~\n›Ask Codex to do anything?forshortcuts\nGPT-6-Astradefaultfast·~';
const session = (output, status = 'running') => ({ agentId: 'codex', status, pty: {}, outputBuffer: [output] });
test('current Codex input composer is ready without the old permissions banner', () => {
  assert.equal(isAgentInputPromptReady(session(current)), true);
  assert.equal(isAgentInputPromptReady(session(current.replace('gpt-6-astra xhigh', 'loading').replace('/private/tmp/workspace', 'loading'))), false);
  assert.equal(isAgentInputPromptReady(session('ordinary shell prompt')), false);
});
test('Codex trust, login and approval screens remain host-only even after idle timeout', () => {
  for (const composer of [current, compact]) {
    for (const gate of ['Do you trust the contents of this directory?', 'Doyoutrustthecontentsofthisdirectory?', 'Sign in with ChatGPT', 'Would you like to run this command?', 'Press enter to confirm', 'Update available\nenter continue · esc skip']) {
      assert.equal(isAgentInputPromptReady(session(`${composer}\n${gate}`, 'idle')), false, gate);
      assert.equal(isAgentInputPromptReady(session(`${gate}\n${composer}`)), true, 'a later composer can recover');
    }
  }
  assert.equal(isAgentInputPromptReady({ ...session(current, 'idle'), pty: null }), false);
  assert.equal(isAgentInputPromptReady({ ...session(current, 'idle'), isRestored: true }), false);
});
test('compact Codex startup is ready only after its model footer loads', () => {
  assert.equal(isAgentInputPromptReady(session(compact)), true);
  assert.equal(isAgentInputPromptReady(session(compact.replace('GPT-6-Astradefaultfast·~', 'loading'))), false);
  assert.equal(isAgentInputPromptReady(session(compact.replace('Ask Codex to do anything', ''))), false);
  assert.equal(isAgentInputPromptReady(session(compact.replace('?forshortcuts', ''))), false);
});
