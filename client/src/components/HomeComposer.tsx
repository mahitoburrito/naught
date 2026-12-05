import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { useStore } from "../stores/useStore";
import { AgentIcon } from "./AgentIcon";
import { Codicon } from "./Codicon";
import { sidePanelShortcutLabel } from "./SidePanel";
import { CHAT_AGENTS, agentShortcutLabel, agentWorkingDirectory, focusPickerShortcutLabel, lastAgentId, launchAgentChat, newAgentShortcutLabel, openNewAgentDialog, type LaunchAgentId } from "../utils/agentLauncher";

/**
 * Home, with nothing open, is a chat like any other: write the first message,
 * pick who answers it, send. The agent starts and takes the message as soon as
 * it is ready. Canvas, Timeline and past chats are one click below.
 */
export function HomeComposer() {
  const agents = useStore(state => state.agents);
  const launching = useStore(state => state.launchingAgents);
  const hasChats = useStore(state => state.sessions.size > 0);
  const [agentId, setAgentId] = useState<LaunchAgentId>(() => lastAgentId());
  const [draft, setDraft] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  const installed = (id: LaunchAgentId) => agents.some(agent => agent.id === id);
  // Agents load a moment after the page: fall back to one that is installed.
  const chosen = installed(agentId) ? agentId : CHAT_AGENTS.find(agent => installed(agent.id))?.id || agentId;
  const agent = CHAT_AGENTS.find(item => item.id === chosen)!;
  const busy = launching.length > 0;
  const directory = agentWorkingDirectory();
  const folder = directory?.split(/[\\/]/).filter(Boolean).pop() || directory || "Choose a folder";

  useEffect(() => { input.current?.focus(); }, []);
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  }, [draft]);
  useEffect(() => {
    if (!menuOpen) return;
    const close = (event: PointerEvent) => { if (!picker.current?.contains(event.target as Node)) setMenuOpen(false); };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [menuOpen]);

  const start = async (event?: FormEvent) => {
    event?.preventDefault();
    const text = draft.trim();
    if (busy || text.length > 12_000 || !installed(chosen)) return;
    const nodeId = await launchAgentChat(chosen, text ? { draft: text, send: true } : {});
    if (nodeId) setDraft("");
  };

  return <div className="home-chat chat-conversation" data-empty="true">
    <h2 className="pane-chat-heading">What would you like to build?</h2>
    <form className="home-chat-form" onSubmit={start}>
      <div className="chat-composer">
        <textarea ref={input} aria-label={`Message ${agent.name}`} rows={1} value={draft} placeholder={`Work with ${agent.name}`}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Escape" && menuOpen) { setMenuOpen(false); event.stopPropagation(); return; }
            if (event.key === "Enter" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); void start(); }
          }} />
        <div className="chat-composer-footer">
          <button type="button" className="chat-setting home-chat-folder" title={`${directory || "No folder yet"} · Choose a folder or more options (${newAgentShortcutLabel()})`} aria-label={`Folder: ${folder}. Choose a folder or more options`} onClick={openNewAgentDialog}><Codicon name="folder" size={13} /><span>{folder}</span></button>
          <span className="chat-composer-spacer" />
          <div className="home-chat-picker" ref={picker} onKeyDown={event => { if (event.key === "Escape" && menuOpen) { setMenuOpen(false); event.stopPropagation(); } }}>
            <button type="button" className="chat-setting home-chat-agent" aria-haspopup="menu" aria-expanded={menuOpen} aria-label={`Agent: ${agent.name}`} title="Choose who answers" onClick={() => setMenuOpen(open => !open)}>
              <AgentIcon agentId={agent.id} className="h-4 w-4" /><span>{agent.name}</span><Codicon name="chevron-down" size={11} />
            </button>
            {menuOpen && <div className="chat-tools-menu home-chat-menu" role="menu" aria-label="Agents">
              {CHAT_AGENTS.map(item => <button key={item.id} type="button" role="menuitemradio" aria-checked={item.id === chosen} disabled={!installed(item.id)}
                onClick={() => { setAgentId(item.id); setMenuOpen(false); input.current?.focus(); }}>
                <AgentIcon agentId={item.id} className="h-4 w-4" />{item.name}
                <span>{item.id === chosen ? <Codicon name="check" size={13} /> : <kbd>{agentShortcutLabel(item.shortcut)}</kbd>}</span>
              </button>)}
            </div>}
          </div>
          <button type="submit" className="chat-send" disabled={busy || draft.trim().length > 12_000 || !installed(chosen)} aria-label={draft.trim() ? `Send to a new ${agent.name} chat` : `Start a ${agent.name} chat`} title={draft.trim() ? "Send (Enter). Shift + Enter adds a new line." : `Start an empty ${agent.name} chat (Enter)`}><Codicon name={busy ? "loading" : "arrow-up"} size={18} /></button>
        </div>
      </div>
      {draft.trim().length > 12_000 && <p className="chat-send-error" role="alert">Message is too long. Please use 12,000 characters or fewer.</p>}
    </form>
    <nav className="home-chat-links" aria-label="Other places">
      {hasChats && <button type="button" onClick={() => useStore.getState().setFocusPickerOpen(true)}><Codicon name="comment-discussion" size={14} />Open a chat<kbd>{focusPickerShortcutLabel()}</kbd></button>}
      <button type="button" onClick={() => useStore.getState().openSidePanel("canvas")}><Codicon name="layout" size={14} />Canvas<kbd>{sidePanelShortcutLabel()}</kbd></button>
      <button type="button" onClick={() => useStore.getState().openSidePanel("timeline")}><Codicon name="history" size={14} />Timeline</button>
      <button type="button" onClick={() => useStore.getState().openSidePanel("log")}><Codicon name="book" size={14} />Work log</button>
    </nav>
  </div>;
}
