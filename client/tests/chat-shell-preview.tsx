// Isolated visual fixture: synthetic chats, no live agent or API writes.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { CodeEditorPanel } from '../src/components/CodeEditorPanel';
import { FocusMode } from '../src/components/FocusMode';
import { SessionListPanel } from '../src/components/SessionListPanel';
import { Header } from '../src/components/Header';
import { AgentActivityCenter } from '../src/components/AgentActivityCenter';
import { SidePanel } from '../src/components/SidePanel';
import { useStore } from '../src/stores/useStore';
import { useApplyColorScheme } from '../src/theme/useColorScheme';
import '../src/index.css';
import '@vscode/codicons/dist/codicon.css';
const params = new URLSearchParams(location.search);
const working = params.has('working');
const agentId = params.has('claude') ? 'claude' : 'codex';
const agentName = agentId === 'claude' ? 'Claude Code' : 'Codex';
const ready = { phase:'ready', title:'Ready', detail:'', canSend:true, canStop:false, canResume:false };
let question = params.has('question');
let offline = params.has('offline');
const control = () => offline ? { phase:'offline', title:'Session offline', detail:'Your chat is saved. Resume to keep going.', canSend:false, canStop:false, canResume:true } : question ? { ...ready, phase:'attention', title:'The agent needs your answer', canSend:false } : working ? { ...ready, phase:'working', title:'Working', canSend:false, canStop:true } : ready;
const titles = ['Refine the chat experience', 'Review the launch plan', 'Fix the connection spinner', 'Design the project sidebar', 'Check model settings', 'Build the onboarding flow', 'Find the latest design notes', 'Review the landing page', 'Plan the next release', 'Add keyboard shortcuts', 'Improve file previews', 'Read the customer feedback', 'Compare the two layouts', 'Clean up old sessions', 'Test the new composer', 'Prepare a product update'];
const messages:any[] = [
 { id:'system', role:'system', startup:{ agentName, model:agentId === 'claude' ? 'Opus' : 'GPT-6 Astra', effort:'High', permissionMode:'on-request', cwd:'/projects/probe',notices:[] } },
 { id:'user',role:'user',text:'Keep the chat simple. I want to find a conversation, read the replies, and answer questions in the same place.' },
 { id:'assistant',role:'assistant',text:'I’ll keep the chat list on the left and the conversation in the center. Commands and questions will stay next to the message box.\n\nYour drafts will stay saved when you switch chats.' },
 { id:'tool',role:'tool',toolName:'Read',toolSummary:'Review the chat components',toolStatus:'complete',toolOutput:'Read the current chat layout.' },
 { id:'assistant2',role:'assistant',text:question ? 'One small choice before I continue:' : 'The layout is ready. Pick a chat from the list, or type **/** to see the available commands.' }
];
if (working) {
 const turn = {id:'work-preview',startedAt:new Date(Date.now()-4000).toISOString(),status:'working'};
 messages.splice(1,messages.length-1,
  {id:'request',role:'user',text:'Check the chat layout and keep the commands out of the way.',turn},
  {id:'progress',role:'assistant',text:'I’m checking the chat layout. Replies will stay here, with the work tucked below one small line.',turn},
  {id:'command',role:'tool',toolName:'Bash',toolSummary:'Running a command',toolStatus:'running',toolInput:'npm run check',turn});
}
if (params.has('history')) {
 messages.splice(1, messages.length - 1, ...Array.from({length:36}, (_,i) => {
  const turn = {id:`sample-${i}`,status:'complete',durationMs:3200 + i * 1000};
  return [{id:`user-${i}`,role:'user',text:`${titles[i % titles.length]}. Keep the layout clear and easy to use.`,turn},
   {id:`answer-${i}`,role:'assistant',phase:'final',text:`Step ${i + 1} is ready. The chat keeps the same text size and spacing throughout.`,turn}];
 }).flat());
}
window.fetch = async (input,init) => {
 const url = String(input);
 if(url.includes('/workspace-files/list')) return new Response(JSON.stringify({entries:[{name:'app.ts',path:'app.ts',directory:false},{name:'README.md',path:'README.md',directory:false}]}));
 if(url.includes('/workspace-files/read')) return new Response(JSON.stringify({root:'/projects/probe',path:new URL(url,location.origin).searchParams.get('path'),content:'// Your project, beside your chat.\nexport function greeting(name: string) {\n  return `Hello, ${name}`;\n}\n',revision:'sample'}));
 if(url.includes('/workspace-files/save')) return new Response(JSON.stringify({...JSON.parse(String(init?.body)),revision:'saved'}));

 if(url.includes('/api/recordings')) { const now=Date.now(); const ev=(i:number,sessionId:string,type:string,extra:any={})=>({v:1,id:'e'+i,at:now-i*47000,sessionId,type,...extra}); return new Response(JSON.stringify({recording:true,events:[ev(1,'4','turn',{durationMs:95000,outcome:'needs_input'}),ev(2,'2','tool',{tool:'Edit'}),ev(3,'2','tool',{tool:'Bash'}),ev(4,'2','tool',{tool:'Read'}),ev(5,'2','status',{status:'running',previous:'idle'}),ev(6,'2','prompt',{text:'Fix the connection spinner so it stops when the socket closes.',source:'chat'}),ev(8,'0','turn',{durationMs:212000,outcome:'finished'}),ev(9,'0','tool',{tool:'Read'}),ev(12,'0','prompt',{text:'Keep the chat simple. I want to find a conversation, read the replies, and answer questions in the same place.',source:'chat'}),ev(14,'5','created',{}),ev(2000,'1','turn',{durationMs:41000,outcome:'finished'}),ev(2003,'9','prompt',{text:'/review',source:'command',name:'Old release notes',agentId:'codex'})]})); }
 if (url.includes('/command-action')) { question=false; messages.push({id:'answer',role:'assistant',text:'Got it. Canvas will stay the main view.'}); return new Response(JSON.stringify({success:true})); }
 if (url.includes('/command-view')) return new Response(JSON.stringify({version:'sample',control:control(),text:'Which view should open first?',question:'Which view should open first?',options:question?[{id:'1',label:'Canvas',description:'See all your chats together.'},{id:'2',label:'Focus',description:'Read one conversation at a time.'},{id:'3',label:'Other',input:true}]:[],inputMode:question?'inline':undefined,commands:[],browsing:false,query:'',canReply:false,canBack:question,progress:{current:1,total:1}}));
 if (/\/api\/sessions$/.test(url) && init?.method==='POST') { const body=JSON.parse(String(init.body)); return new Response(JSON.stringify({sessionId:'started-'+Date.now(),command:body.command,cwd:body.cwd||'/projects/probe'})); }
 if (/\/sessions\/started-[^/]+\/messages/.test(url)) return new Response(JSON.stringify({state:'ready',messages:messages.slice(0,1),working:false,control:ready}));
 if (url.includes('/api/worklog/')) { const now=Date.now(); const all=[{kind:'decision',sessionId:'0',chat:'Refine the chat experience',agentId:'claude',at:now-3600000,text:'Reach the server through an SSH tunnel, not a public port, because nothing new is exposed.'},{kind:'decision',sessionId:'3',chat:'Design the project sidebar',agentId:'claude',at:now-86400000,text:'The rail tucks away with the chat list and slides in from the left edge.'},{kind:'note',sessionId:'gone',chat:'Old release notes',agentId:'codex',at:now-3*86400000,text:'Chat names come from the first real request, never a list of keywords.'},{kind:'answered',sessionId:'1',chat:'Review the launch plan',agentId:'claude',at:now-4*86400000,text:'…the launch plan keeps the SSH tunnel as the only way in, so the server never opens a port…'}]; const q=new URL(url,location.origin).searchParams.get('q')?.toLowerCase(); if(init?.method==='POST') return new Response('{}'); return new Response(JSON.stringify(q?{hits:all.filter(e=>q.split(/\s+/).every(w=>(e.text+e.chat).toLowerCase().includes(w)))}:{notes:all.filter(e=>e.kind==='decision'||e.kind==='note')})); }
 if (url.includes('/agent-chats/requests/')) return new Response(JSON.stringify({status:'approved'}));
 if (url.includes('/restart')) { offline=false; return new Response(JSON.stringify({success:true})); }
 if (params.has('offline') && /\/sessions\/1\/messages/.test(url)) return new Response(JSON.stringify({state:'ready',messages:messages.slice(0,1),working:false,control:control()}));
 if (url.includes('/messages')) return new Response(JSON.stringify({state:'ready',messages,working,control:control()}));
 return new Response('{}',{status:404});
};
class SampleSocket { static OPEN=1; static CLOSED=3; readyState=0; onopen?:()=>void; onclose?:()=>void; constructor(){setTimeout(()=>{this.readyState=1;this.onopen?.()},25)} close(){this.readyState=3;this.onclose?.()} send(){} }
window.WebSocket=SampleSocket as unknown as typeof WebSocket;
if(params.has('collapsed')) localStorage.setItem('pane-focus-sidebar','closed'); else localStorage.removeItem('pane-focus-sidebar');
const started=params.has('started');
const sessions=titles.map((title,i)=>[String(i),{id:String(i),sessionId:String(i),...(started&&i===0?{spawnRequest:{id:'ask-1',count:3,reason:'Compare three ways to fix the login redirect'}}:{}),...(started&&(i===1||i===2)?{parentSessionId:'0'}:{}),isRestored:offline&&i<3,agentId:offline&&i===2?'gemini':i===0?agentId:i%2?'claude':'codex',agentName:offline&&i===2?'Gemini':i===0?agentName:i%2?'Claude Code':'Codex',customName:title,command:'codex',color:'#999',cwd:'/projects/probe',createdAt:'2026-10-26',lastActivityAt:Date.now()-i*i*290000,status:offline&&i<3?'disconnected':(working&&i===0)||i===2?'running':i===4?'waiting_input':'idle',currentTool:i===2?'Edit':undefined}] as const);
useStore.setState({agents:[{id:'claude',name:'Claude Code',command:'claude',description:'',color:'#D97757',icon:'claude'},{id:'codex',name:'Codex',command:'codex',description:'',color:'#7A9DFF',icon:'codex'},{id:'gemini',name:'Gemini',command:'gemini',description:'',color:'#4796E3',icon:'gemini'}] as any,launchCwd:'/projects/probe',viewMode:'focus',canvasPanelWide:!params.has('narrow'),canvasPanelOpen:params.has('canvas')||params.has('timeline')||params.has('log'),sidePanelTab:params.has('timeline')?'timeline':params.has('log')?'log':'canvas',focusedSessionIds:params.has('empty')?[]:Array.from({length:Math.max(1,Math.min(16,Number(params.get('panes'))||1))},(_,i)=>String(i)),focusLayout:'grid',selectedNodeId:'0',sessions:new Map(sessions) as any,nodes:[],workspaceViews:{},pinnedSessionIds:['1','3'],sessionListGrouping:'status',sessionListOpen:false,collapsedSessionGroups:[],sessionReadAt:{},agentActivityEvents:params.has('notifications') ? titles.slice(0,6).map((title,i)=>({id:`event-${i}`,nodeId:String(i),sessionId:String(i),agentId:'codex',agentName:'Codex',title,body:`${title} has finished`,status:'idle' as const,color:'#999',createdAt:Date.now()-i*3600000,repoPath:'/projects/probe'})) : [],activityCenterOpen:params.has('notifications'),browserPanelOpen:false,appearanceMode:params.has('dark')?'dark':'light'});
function Preview(){
 useApplyColorScheme();
 const view = useStore(state=>state.viewMode);
 const editorOpen = useStore(state=>state.editorOpen);
 return <div className="workspace-shell relative flex h-screen w-screen flex-col overflow-hidden" data-view={view} style={{background:view==='focus'?'var(--app-chrome)':'var(--workspace-bg)'}}>
  {view!=='focus'&&<Header/>}
  <div className="flex-1 relative min-h-0">
   {view==='focus'?<div className="absolute inset-0" style={{right:editorOpen?560:0}}><FocusMode/><SidePanel><div className="side-panel-empty"><strong>No chats on the canvas yet</strong><span>Start an agent and it appears here as a card you can arrange.</span></div></SidePanel></div>:<div className="canvas-atmosphere absolute inset-0"><div className="absolute rounded-lg border border-[var(--line-soft)] bg-[var(--surface)] p-4 text-sm" style={{left:"35%",top:"35%"}}>Refine the chat experience<div className="mt-1 text-xs text-zinc-500">Ready · Probe</div></div></div>}
   <SessionListPanel/>
   <CodeEditorPanel/>
  </div>
  <AgentActivityCenter/>
 </div>;
}
createRoot(document.getElementById('root')!).render(<Preview/>);
