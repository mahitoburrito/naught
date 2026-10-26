import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexModels, modelLaunchCommand, validModelId, claudeModels } from '../dist/electron/server/services/agentModels.js';
test('catalog exposes only valid visible models, no account metadata or duplicates', () => {
 const result = parseCodexModels({ identity: { secret: 'do not expose' }, models: [
  {slug:'gpt-test',display_name:'GPT Test',description:'Test model',visibility:'list',secret:'private'},
  {slug:'gpt-test',visibility:'list'}, {slug:'hidden',visibility:'hide'}, {slug:'$(touch /tmp/bad)',visibility:'list'}
 ] });
 assert.deepEqual(result,[{id:'gpt-test',label:'GPT Test',description:'Test model'}]);
 assert.deepEqual(parseCodexModels(null), []);
});
test('model names cannot inject flags, shell commands, newlines, or quotes', () => {
 for (const value of ['--yolo', 'opus; touch /tmp/no', "opus'", '$(id)', 'opus\n/login', '', null]) {
  assert.equal(validModelId(value), false); assert.throws(() => modelLaunchCommand('claude', value));
 }
 assert.equal(modelLaunchCommand('claude','sonnet[1m]'), "claude --model 'sonnet[1m]'");
 assert.equal(modelLaunchCommand('codex','gpt-test'), "codex --model 'gpt-test'");
 assert.throws(() => modelLaunchCommand('shell','opus'));
 assert.ok(claudeModels.every(model=>validModelId(model.id)));
});
