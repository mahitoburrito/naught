// Disposable container and SQLite only. No Codex process or model request.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MultiplayerSandbox } from '../dist/electron/server/services/multiplayerSandbox.js';
const exec = promisify(execFile);
test('isolated runner returns its current goal with the transcript', { timeout: 30000 }, async () => {
  const sandbox = new MultiplayerSandbox(), id = `mp-${randomUUID()}`, nativeId = randomUUID();
  const command = async code => (await exec('docker', ['exec', '--user=1000:1000', id, 'node', '-e', code, nativeId])).stdout;
  try {
    await sandbox.create(id, { theme: 'light', fontSize: 13, instructions: '', model: '' });
    await command(`const fs=require('fs'),{DatabaseSync}=require('node:sqlite'),id=process.argv[1],dir='/home/node/.codex/sessions/2026/09/08';fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(dir+'/rollout-2026-09-08T00-00-00-'+id+'.jsonl',JSON.stringify({type:'session_meta',payload:{id,cwd:'/workspace'}})+String.fromCharCode(10)+JSON.stringify({type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:'Check this goal'}]}})+String.fromCharCode(10));
      const db=new DatabaseSync('/home/node/.codex/goals_1.sqlite');db.exec('CREATE TABLE thread_goals(thread_id TEXT PRIMARY KEY,objective TEXT,status TEXT,token_budget INTEGER,tokens_used INTEGER,time_used_seconds INTEGER,created_at_ms INTEGER,updated_at_ms INTEGER)');
      db.prepare('INSERT INTO thread_goals VALUES(?,?,?,?,?,?,?,?)').run(id,'Continue on my computer','paused',null,4000,61,1000,62000);db.close();`);
    let result = await sandbox.messages(id, 'codex');
    assert.equal(result.goalState, 'live'); assert.equal(result.goal.status, 'paused'); assert.equal(result.goal.tokensUsed, 4000);
    assert.equal(result.messages.find(row => row.role === 'user').text, 'Check this goal');
    await command(`const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync('/home/node/.codex/goals_1.sqlite');db.prepare('UPDATE thread_goals SET status=?,tokens_used=? WHERE thread_id=?').run('complete',6000,process.argv[1]);db.close();`);
    result = await sandbox.messages(id, 'codex'); assert.equal(result.goal.status, 'complete'); assert.equal(result.goal.tokensUsed, 6000);
  } finally { sandbox.close(); await sandbox.remove(id); }
});
