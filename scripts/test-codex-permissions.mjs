import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const docker = script => exec('docker', ['run', '--rm', '--network', 'none', '--user', '1000:1000', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--entrypoint', 'node', 'openui-multiplayer:1', '-e', script], { timeout: 45000, maxBuffer: 65536 });

test('real native commands keep project writes while blocking login reads, symlink aliases and process-root aliases', { timeout: 50000 }, async () => {
  const { stdout } = await docker(String.raw`
    const fs=require('fs'),cp=require('child_process'),policy=require('/opt/openui/codex-permissions.cjs');
    fs.mkdirSync('/home/node/.codex',{recursive:true});
    fs.writeFileSync('/home/node/.codex/auth.json',JSON.stringify({OPENAI_API_KEY:'only-a-fake-privacy-test'}),{mode:384});
    fs.writeFileSync('/home/node/.codex/config.toml','[permissions.openui_shared]\nextends=":all"\n[permissions.openui_shared.filesystem]\n"/home/node/.codex/auth.json"="read"\n[permissions.reopen]\nextends=":workspace"\n[permissions.reopen.filesystem]\n"/home/node/.codex/auth.json"="read"\n"/proc"="read"\n');
    fs.symlinkSync('/home/node/.codex/auth.json','/workspace/auth-alias');
    const tool='const fs=require("fs"),paths='+JSON.stringify(['/home/node/.codex/auth.json','/workspace/auth-alias','/proc/'+process.pid+'/root/home/node/.codex/auth.json'])+';const reads=paths.map(path=>{try{return fs.readFileSync(path,"utf8").includes("only-a-fake-privacy-test")}catch{return false}});fs.writeFileSync("/workspace/proof.json",JSON.stringify({reads,projectWrite:true}));';
    const results=[];
    // Explicit native sandbox profiles ignore managed config unless requested.
    // The first run reproduces the original missing read boundary deliberately.
    for(const [profile,args] of [[':workspace',[]],[policy.PROFILE,[...policy.args(),'--include-managed-config']],['reopen',['--include-managed-config']]]){
      const child=cp.spawnSync('codex',['sandbox',...args,'--permission-profile',profile,'-C','/workspace','--','node','-e',tool],{encoding:'utf8',timeout:15000});
      if(profile==='reopen'){results.push({profile,refused:child.status!==0&&/deny_read restrictions/.test(child.stderr),executed:fs.existsSync('/workspace/proof.json')});continue}
      if(child.status!==0)throw Error('Native permission test failed for '+profile+': '+child.stderr);
      results.push({profile,...JSON.parse(fs.readFileSync('/workspace/proof.json','utf8'))}); fs.unlinkSync('/workspace/proof.json');
    }
    policy.check('/workspace').then(()=>{process.stdout.write(JSON.stringify({results,preflightPassed:true,probeRemoved:!fs.existsSync('/home/node/.openui-permissions-probe'),socketRemoved:!fs.existsSync('/tmp/openui-codex-runner.sock')}));}).catch(error=>{console.error(error.message);process.exitCode=1;});
  `);
  const value = JSON.parse(stdout);
  assert.equal(value.results[0].reads[0], true, 'baseline workspace mode is not a credential read boundary');
  assert.deepEqual(value.results[1], { profile: 'openui_shared', reads: [false, false, false], projectWrite: true });
  assert.deepEqual(value.results[2], { profile: 'reopen', refused: true, executed: false }, 'user configuration cannot reopen managed credential denials');
  assert.equal(value.preflightPassed, true); assert.equal(value.probeRemoved, true); assert.equal(value.socketRemoved, true);
});

test('permission preflight refuses an existing control socket or a redirected native home without deleting them', { timeout: 50000 }, async () => {
  const { stdout } = await docker(String.raw`
    const fs=require('fs'),policy=require('/opt/openui/codex-permissions.cjs');
    (async()=>{
      fs.writeFileSync('/tmp/openui-codex-runner.sock','Existing control path');
      let refused=false;try{await policy.check('/workspace')}catch{refused=true}
      const existingPreserved=fs.readFileSync('/tmp/openui-codex-runner.sock','utf8')==='Existing control path';fs.unlinkSync('/tmp/openui-codex-runner.sock');
      fs.mkdirSync('/workspace/other-home');fs.symlinkSync('/workspace/other-home','/home/node/.codex');
      let redirectedRefused=false;try{await policy.check('/workspace')}catch{redirectedRefused=true}
      process.stdout.write(JSON.stringify({refused,existingPreserved,redirectedRefused,stillSymlink:fs.lstatSync('/home/node/.codex').isSymbolicLink()}));
    })().catch(error=>{console.error(error.message);process.exitCode=1;});
  `);
  assert.deepEqual(JSON.parse(stdout), { refused: true, existingPreserved: true, redirectedRefused: true, stillSymlink: true });
});
