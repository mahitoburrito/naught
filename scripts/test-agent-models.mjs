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

import {agentLaunchCommand,withPaneBrowser} from '../dist/electron/server/services/agentModels.js';
import {execFileSync} from 'node:child_process';
test('saved settings keep approval and sandbox separate, and reject injected or wrong-provider flags',()=>{
 assert.equal(agentLaunchCommand('codex',{model:'gpt-test',effort:'high',permissionMode:'never',sandboxMode:'read-only'}),`codex --model 'gpt-test' -c 'model_reasoning_effort="high"' --ask-for-approval never --sandbox read-only`);
 assert.equal(agentLaunchCommand('claude',{effort:'max',permissionMode:'acceptEdits'}),'claude --effort max --permission-mode acceptEdits');
 for(const data of [{effort:'high;id'},{permissionMode:'never'},{sandboxMode:'danger-full-access'}])assert.throws(()=>agentLaunchCommand('claude',data));
 assert.throws(()=>agentLaunchCommand('codex',{permissionMode:'bypassPermissions'}));
});
test('browser MCP attaches per launch without changing existing config; shell quoting keeps paths literal',()=>{
 const path="/tmp/Pane's tools/$(not-a-command)";
 for(const agent of ['claude','codex']) {
  const command=withPaneBrowser(`${agent} --model opus`,agent,path);
  const args=JSON.parse(execFileSync('/bin/sh',['-c',`${agent}() { node -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@"; }; ${command}`],{encoding:'utf8'}));
  assert.ok(args.some(arg=>arg.includes(path)));assert.equal(withPaneBrowser(command,agent,path),command);
 }
 assert.equal(withPaneBrowser('echo hi','shell',path),'echo hi');
});

test('Gemini launches with a model and approval mode, and nothing it does not have', async () => {
 const { agentLaunchCommand } = await import('../dist/electron/server/services/agentModels.js');
 assert.equal(agentLaunchCommand('gemini', { model: 'gemini-4-neon' }), "gemini --model 'gemini-4-neon'");
 assert.equal(agentLaunchCommand('gemini', { model: 'gemini-4-carbon', permissionMode: 'yolo' }), "gemini --model 'gemini-4-carbon' --approval-mode yolo");
 assert.throws(() => agentLaunchCommand('gemini', { model: 'neon; rm -rf ~' }));
 assert.throws(() => agentLaunchCommand('gemini', { permissionMode: 'bypassPermissions' }));
 assert.throws(() => agentLaunchCommand('gemini', { effort: 'high' }));
 assert.throws(() => agentLaunchCommand('cursor', { model: 'x' }));
});
