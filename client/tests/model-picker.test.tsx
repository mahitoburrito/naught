import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ModelPicker } from "../src/components/chat/ModelPicker";
import { AgentConnection } from "../src/components/chat/ChatControls";
import { useStore } from "../src/stores/useStore";
const catalog = { claude: [{ id: "opus", label: "Opus", description: "Reasoning" }, { id: "sonnet", label: "Sonnet", description: "Everyday coding" }], codex: [{ id: "gpt-test", label: "GPT Test", description: "Coding" }] };
const props = { sessionId: "original", agentId: "claude", currentModel: "opus", draft: "Keep my plan", canChangeCurrent: true, onRefresh: vi.fn(), onClose: vi.fn(), onNativeSettings: vi.fn() };
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;
async function flush() { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }
beforeEach(() => {
 sessionStorage.clear(); localStorage.clear(); vi.clearAllMocks();
 useStore.setState({ agents: [{id:"codex",name:"Codex",command:"codex",color:"blue",icon:"codex",description:""}], sessions:new Map([["old", { id:"old",sessionId:"original",cwd:"/work",agentId:"claude" } as any]]), nodes: [], focusedSessionIds:["old"], launchingAgents:[], agentLaunchError:null });
 vi.stubGlobal("fetch", vi.fn(async (url) => response(url === "/api/agent-models" ? catalog : url === "/api/sessions" ? { sessionId:"new",cwd:"/work" } : { success:true })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it('changes the current model without sending the draft or launching another chat', async () => {
 render(<ModelPicker {...props} />); await flush();
 fireEvent.click(screen.getByRole('button',{name:'Sonnet — this chat'})); await flush();
 expect(fetch).toHaveBeenCalledWith('/api/sessions/original/model',expect.objectContaining({body:JSON.stringify({model:'sonnet'})}));
 expect(vi.mocked(fetch).mock.calls.some(([url])=>url==='/api/sessions')).toBe(false);
 expect(props.onClose).toHaveBeenCalled();
});
it('switches providers in a new chat, carrying only unsent draft text and preserving the old chat', async () => {
 render(<ModelPicker {...props} />); await flush();
 fireEvent.click(screen.getByRole('tab',{name:'Codex'}));
 expect(screen.getByText(/Picking a model starts a new chat/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'GPT Test — new chat'})); await flush();
 const body=JSON.parse(String(vi.mocked(fetch).mock.calls.find(([url])=>url==='/api/sessions')![1]!.body));
 expect(body).toMatchObject({agentId:'codex',model:'gpt-test',cwd:'/work'});
 expect(body.initialPrompt).toBeUndefined();
 expect(sessionStorage.getItem('openui-chat-draft:new')).toBe('Keep my plan');
 expect(useStore.getState().sessions.has('old')).toBe(true);
 expect(useStore.getState().focusedSessionIds).not.toContain('old');
});
it('keeps models available during setup and removes Open agent', async () => {
 render(<><AgentConnection sessionId="original" onRefresh={vi.fn()} control={{phase:'attention',title:'Setup needed',detail:'Check Terminal',canSend:false,canResume:false,canStop:false}} /><ModelPicker {...props} canChangeCurrent={false} /></>); await flush();
 expect(screen.queryByRole('button',{name:'Open agent'})).toBeNull();
 expect(screen.getByRole('button',{name:'Opus — new chat'}).hasAttribute('disabled')).toBe(false);
});
it('shows a failed switch without closing the menu or discarding the draft', async () => {
 vi.mocked(fetch).mockImplementation(async url=>response(url==='/api/agent-models'?catalog:{error:'Sign in first'},url==='/api/agent-models'));
 render(<ModelPicker {...props} />); await flush(); fireEvent.click(screen.getByRole('button',{name:'Sonnet — this chat'})); await flush();
 expect(screen.getByRole('alert').textContent).toBe('Sign in first'); expect(props.onClose).not.toHaveBeenCalled();
});
