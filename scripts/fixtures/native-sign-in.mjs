import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);
const docker = async args => (await exec('docker', args, { timeout: 20000, maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
export class SeedRPC {
  pending = new Map(); events = []; buffer = ''; sequence = 0;
  constructor(id) {
    this.child = spawn('docker', ['exec', '-i', '--user=1000:1000', '--env=HOME=/home/node', id, 'codex', 'app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'ignore'] });
    this.exit = new Promise(resolve => this.child.once('exit', resolve));
    const fail = () => { for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error('Seed Codex stopped')); } this.pending.clear(); };
    this.child.on('error', fail); this.child.on('exit', fail); this.child.stdin.on('error', fail);
    this.child.stdout.on('data', part => {
      this.buffer += part; let end;
      while ((end = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
        let message; try { message = JSON.parse(line); } catch { continue; }
        const p = this.pending.get(message.id);
        if (p) { clearTimeout(p.timer); this.pending.delete(message.id); message.error ? p.reject(new Error(JSON.stringify(message.error))) : p.resolve(message.result); }
        else if (message.method) this.events.push(message);
      }
    });
  }
  request(method, params = {}) { return new Promise((resolve, reject) => { const id = ++this.sequence, timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Seed RPC timed out')); }, 20000); this.pending.set(id, { resolve, reject, timer }); this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); }); }
  async initialize() { await this.request('initialize', { clientInfo: { name: 'openui_native_host_test', version: '1' }, capabilities: { experimentalApi: true } }); this.child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n'); }
  async close() { this.child.stdin.end(); let timer; await Promise.race([this.exit, new Promise(resolve => { timer = setTimeout(() => { this.child.kill('SIGTERM'); resolve(); }, 2000); })]); clearTimeout(timer); }
}

export async function offline(id, text, edit = false, callId = 'save_project') {
  await docker(['exec', '--user=0', id, 'iptables', '-I', 'OUTPUT', '1', '!', '-o', 'lo', '-j', 'DROP']);
  const command = "printf '\nsaved in my own project\n' >> plan.md";
  const script = `const http=require('http'),fs=require('fs');http.createServer((req,res)=>{let raw='';req.on('data',p=>raw+=p);req.on('end',()=>{fs.appendFileSync('/tmp/requests.jsonl',raw+'\\n');const callId=process.argv[4];const call=process.argv[2]==='edit'&&!JSON.parse(raw).input.some(i=>i.type==='function_call_output'&&i.call_id===callId);const item=call?{id:'tool_'+callId,type:'function_call',name:'exec_command',call_id:callId,arguments:JSON.stringify({cmd:process.argv[3],workdir:'/workspace/project',yield_time_ms:1000})}:{id:'reply_'+Date.now(),type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:process.argv[1]}]};const events=[{type:'response.created',response:{id:'fixture',status:'in_progress',output:[]}}];if(call)events.push({type:'response.output_item.added',output_index:0,item:{...item,arguments:''}},{type:'response.function_call_arguments.delta',output_index:0,item_id:item.id,delta:item.arguments},{type:'response.function_call_arguments.done',output_index:0,item_id:item.id,arguments:item.arguments});events.push({type:'response.output_item.done',output_index:0,item},{type:'response.completed',response:{id:'fixture',status:'completed',output:[item],usage:{input_tokens:10,output_tokens:5,total_tokens:15}}});res.writeHead(200,{'Content-Type':'text/event-stream'});res.end(events.map(x=>'data: '+JSON.stringify(x)+'\\n\\n').join(''));});}).listen(48100,'127.0.0.1');`;
  await docker(['exec', '-d', '--user=1000:1000', id, 'node', '-e', script, text, edit ? 'edit' : 'text', command, callId]);
}

