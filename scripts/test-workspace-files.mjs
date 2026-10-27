import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,mkdir,symlink,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {listWorkspace,readWorkspace,saveWorkspace} from '../dist/electron/server/services/workspaceFiles.js';
test('editor saves text, preserves mode, and refuses changed files or simultaneous stale saves',async()=>{
 const root=await mkdtemp(join(tmpdir(),'pane-editor-'));
 try {
  const path=join(root,'hello.ts');await writeFile(path,'before',{mode:0o640});
  const file=await readWorkspace(root,'hello.ts');
  const saved=await saveWorkspace(root,'hello.ts','after',file.revision);
  assert.equal(await readFile(path,'utf8'),'after');assert.equal((await stat(path)).mode&0o777,0o640);
  await assert.rejects(saveWorkspace(root,'hello.ts','lost',file.revision),/changed on disk/);
  const results=await Promise.allSettled([saveWorkspace(root,'hello.ts','first',saved.revision),saveWorkspace(root,'hello.ts','second',saved.revision)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await writeFile(path,'external');await assert.rejects(saveWorkspace(root,'hello.ts','lost',saved.revision),/changed on disk/);
 }finally{await rm(root,{recursive:true,force:true});}
});
test('editor cannot escape project, follow outside symlinks, or read binary/large files',async()=>{
 const parent=await mkdtemp(join(tmpdir(),'pane-editor-bounds-'));const root=join(parent,'project');await mkdir(root);
 try {
  await writeFile(join(parent,'private'),'secret');await symlink(join(parent,'private'),join(root,'link'));
  await assert.rejects(readWorkspace(root,'../private'),/outside/);await assert.rejects(readWorkspace(root,'link'),/outside/);
  await writeFile(join(root,'binary'),Buffer.from([0,1,2]));await assert.rejects(readWorkspace(root,'binary'),/text file/);
  await writeFile(join(root,'large'),'x'.repeat(1000001));await assert.rejects(readWorkspace(root,'large'),/1 MB/);
  await writeFile(join(root,'bom'),Buffer.from('\ufeffline\r\n'));assert.equal((await readWorkspace(root,'bom')).content,'\ufeffline\r\n');
  await mkdir(join(root,'node_modules'));await writeFile(join(root,'a.ts'),'const x=1;');
  const list=await listWorkspace(root);assert.ok(!list.entries.some(e=>['node_modules','link'].includes(e.name)));assert.ok(list.entries.some(e=>e.name==='a.ts'));
 }finally{await rm(parent,{recursive:true,force:true});}
});
