import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {useStore} from '../src/stores/useStore';
import {isWorkspaceCommand,runWorkspaceCommand} from '../src/utils/workspaceCommands';
import {setupFromCommand} from '../src/utils/agentSetup';
import {agentShortcut} from '../src/hooks/useAgentShortcuts';
beforeEach(()=>{useStore.setState({agents:[{id:'codex',name:'Codex',command:'codex',color:'#fff',icon:'code',description:''}],agentSetups:{codex:{model:'gpt-test',effort:'high',permissionMode:'never',sandboxMode:'read-only'}},lastChatAgent:'codex',launchingAgents:[],recentWorkingDirectories:['/work/recent'],launchCwd:'/home',selectedNodeId:null,sessions:new Map(),nodes:[],focusedSessionIds:[],browserPanelOpen:false,editorOpen:false});vi.stubGlobal('fetch',vi.fn().mockResolvedValue({ok:true,json:async()=>({sessionId:'new',cwd:'/work/recent'})}));});
afterEach(()=>vi.unstubAllGlobals());
it('repeat uses the last folder and provider setup; prompt stays an unsent draft',async()=>{
 await runWorkspaceCommand('/agent Build a tiny timer');const body=JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
 expect(body).toMatchObject({agentId:'codex',cwd:'/work/recent',effort:'high',permissionMode:'never',sandboxMode:'read-only'});
 expect(sessionStorage.getItem('openui-chat-draft:new')).toBe('Build a tiny timer');
 expect(agentShortcut({key:'N',code:'KeyN',metaKey:true,ctrlKey:false,altKey:false,shiftKey:true,isComposing:false},true)).toBe('again');
});
it('local commands open tools without sending text to an agent; bad URLs and unexpected arguments fail',async()=>{
 await runWorkspaceCommand('/editor');expect(useStore.getState().editorRoot).toBe('/work/recent');expect(useStore.getState().editorOpen).toBe(true);
 await runWorkspaceCommand('/browser example.com');expect(useStore.getState().browserUrl).toBe('https://example.com/');expect(useStore.getState().editorOpen).toBe(false);
 await runWorkspaceCommand('/research');expect(useStore.getState().viewMode).toBe('research');expect(fetch).not.toHaveBeenCalled();
 // The canvas and timeline open beside the workspace, back from a full view.
 await runWorkspaceCommand('/timeline');expect(useStore.getState()).toMatchObject({viewMode:'focus',canvasPanelOpen:true,sidePanelTab:'timeline'});
 await runWorkspaceCommand('/canvas');expect(useStore.getState()).toMatchObject({canvasPanelOpen:true,sidePanelTab:'canvas'});
 await expect(runWorkspaceCommand('/canvas everything')).rejects.toThrow('without extra text');
 await expect(runWorkspaceCommand('/browser javascript:alert(1)')).rejects.toThrow('web address');
 await expect(runWorkspaceCommand('/editor delete files')).rejects.toThrow('without extra text');
 for(const command of ['/agents','/model','/fork','/new','/claudex'])expect(isWorkspaceCommand(command)).toBe(false);
});
it('known launch flags remember explicit permissions; approval never is not full access',()=>{
 expect(setupFromCommand('codex --ask-for-approval never --sandbox read-only -c \'model_reasoning_effort="high"\'','codex')).toMatchObject({permissionMode:'never',sandboxMode:'read-only',effort:'high'});
 expect(setupFromCommand('codex --ask-for-approval never','codex').sandboxMode).toBeUndefined();
 expect(setupFromCommand('claude --model \'sonnet[1m]\' --effort high','claude')).toMatchObject({model:'sonnet[1m]',effort:'high'});
});
