import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
// Read the exact observation inside the disposable container. Full model logs
// grow with native history and must not overflow the test process's stdout.
export async function sessionToolOutput(id, marker) {
  const script = `const fs=require('fs');const rows=fs.readFileSync('/tmp/tool-model-requests.jsonl','utf8').trim().split('\\n').map(JSON.parse);const output=rows.flatMap(r=>r.input).filter(i=>i.type==='function_call_output'&&i.call_id==='share_'+process.argv[1]).at(-1);process.stdout.write(JSON.stringify(output??null));`;
  return JSON.parse((await exec('docker', ['exec', '--user=1000:1000', id, 'node', '-e', script, marker], { timeout: 20000, maxBuffer: 65536 })).stdout);
}
export async function sessionToolChecks(id, required, forbidden) {
  const script = `const fs=require('fs'),raw=fs.readFileSync('/tmp/tool-model-requests.jsonl','utf8');process.stdout.write(JSON.stringify({required:JSON.parse(process.argv[1]).every(x=>raw.includes(x)),private:JSON.parse(process.argv[2]).every(x=>!raw.includes(x))}));`;
  return JSON.parse((await exec('docker', ['exec', '--user=1000:1000', id, 'node', '-e', script, JSON.stringify(required), JSON.stringify(forbidden)], { timeout: 20000, maxBuffer: 1024 })).stdout);
}
// Real Codex calls the real scoped MCP. Only the model's decisions are scripted.
export async function sessionToolModel(id, actions = {}) {
  await exec('docker', ['exec', '--user=0', id, 'iptables', '-I', 'OUTPUT', '1', '!', '-o', 'lo', '-j', 'DROP']);
  const script = `const http=require('http'),fs=require('fs'),actions=${JSON.stringify(actions)};
http.createServer((req,res)=>{let raw='';req.on('data',p=>raw+=p);req.on('end',()=>{
 fs.appendFileSync('/tmp/tool-model-requests.jsonl',raw+'\\n');const body=JSON.parse(raw);
 const users=body.input.filter(i=>i.role==='user');const last=JSON.stringify(users.at(-1));const marker=/CASE_([A-Z]+)/.exec(last)?.[1]||'INITIAL';
 const contextId='context_'+marker,shareId='share_'+marker;
 const outputs=body.input.filter(i=>i.type==='function_call_output');
 const context=outputs.find(i=>i.call_id===contextId),share=outputs.find(i=>i.call_id===shareId);
 const action=actions[marker]||{name:'openui_send_session',args:{with:'stranger',message:'Shared from my continued chat'}};
 const name=!context?'openui_context':action.name;
 const args=!context?{}:action.args;
 const item=share?{id:'reply_'+marker,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'Finished '+marker}]}:{id:'tool_'+Date.now(),type:'function_call',namespace:context&&action.namespace===null?undefined:'mcp__openui_session',name,call_id:context?shareId:contextId,arguments:JSON.stringify(args)};
 const events=[{type:'response.created',response:{id:'fixture',status:'in_progress',output:[]}}];
 if(!share)events.push({type:'response.output_item.added',output_index:0,item:{...item,arguments:''}},{type:'response.function_call_arguments.delta',output_index:0,item_id:item.id,delta:item.arguments},{type:'response.function_call_arguments.done',output_index:0,item_id:item.id,arguments:item.arguments});
 events.push({type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{id:'fixture',status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}});
 res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(x=>'data: '+JSON.stringify(x)+'\\n\\n').join(''));
});}).listen(48100,'127.0.0.1');`;
  await exec('docker', ['exec', '-d', '--user=1000:1000', id, 'node', '-e', script]);
}
