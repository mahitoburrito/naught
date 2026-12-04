import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore, type AgentSession, type AgentStatus } from "../stores/useStore";
import { AgentIcon, getAgentAccentColor } from "./AgentIcon";
import { Codicon } from "./Codicon";
import { CHAT_AGENTS, agentShortcutLabel, launchAgentChat, newAgentShortcutLabel, openNewAgentDialog, type LaunchAgentId } from "../utils/agentLauncher";

const statusLabel: Record<AgentStatus, string> = {
  creating: "Starting", running: "Working", tool_calling: "Working",
  waiting_input: "Needs input", idle: "Ready", disconnected: "Offline", error: "Error",
};
type Row =
  | { kind: "chat"; key: string; nodeId: string; session: AgentSession; title: string; folder: string }
  | { kind: "new"; key: string; agent: LaunchAgentId; title: string; hint: string }
  | { kind: "more"; key: string; title: string; hint: string };

function chatTitle(session: AgentSession, label: unknown) {
  const node = typeof label === "string" ? label.trim() : "";
  return session.customName?.trim() || session.ticketTitle?.trim()
    || (node && node !== session.agentName && node !== session.agentId ? node : "") || `New ${session.agentName || "agent"} chat`;
}

/**
 * One list for "put this in front of me": every chat, and a new agent of each
 * kind. Enter adds the row to Focus beside what is already open.
 */
export function FocusPicker() {
  const open = useStore(state => state.focusPickerOpen);
  return open ? <FocusPickerDialog /> : null;
}

function FocusPickerDialog() {
  const sessions = useStore(state => state.sessions);
  const nodes = useStore(state => state.nodes);
  const focused = useStore(state => state.focusedSessionIds);
  const pinned = useStore(state => state.pinnedSessionIds);
  const viewMode = useStore(state => state.viewMode);
  const agents = useStore(state => state.agents);
  const close = () => useStore.getState().setFocusPickerOpen(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const inFocus = (nodeId: string) => viewMode === "focus" && focused.includes(nodeId);

  const rows = useMemo<Row[]>(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (text: string) => words.every(word => text.toLowerCase().includes(word));
    const chats: Row[] = Array.from(sessions, ([nodeId, session]) => {
      const folder = (session.originalCwd || session.cwd || "").split("/").filter(Boolean).at(-1) || "";
      return { kind: "chat" as const, key: nodeId, nodeId, session, folder, title: chatTitle(session, nodes.find(node => node.id === nodeId)?.data.label) };
    }).filter(row => matches(`${row.title} ${row.session.agentName} ${row.folder} ${row.session.gitBranch || ""}`))
      // Chats not yet on screen come first: those are what this list is for.
      .sort((a, b) => Number(inFocus(a.nodeId)) - Number(inFocus(b.nodeId))
        || (b.session.lastActivityAt || Date.parse(b.session.createdAt) || 0) - (a.session.lastActivityAt || Date.parse(a.session.createdAt) || 0));
    const starts: Row[] = CHAT_AGENTS.filter(agent => agents.some(item => item.id === agent.id))
      .map(agent => ({ kind: "new" as const, key: `new-${agent.id}`, agent: agent.id, title: `New ${agent.name} chat`, hint: agentShortcutLabel(agent.shortcut) }))
      .filter(row => matches(`${row.title} new start spawn agent`));
    const more: Row[] = matches("new agent choose folder options") ? [{ kind: "more", key: "more", title: "New agent in another folder…", hint: newAgentShortcutLabel() }] : [];
    // Chats lead: they have no other shortcut. New agents stay one click away
    // in the bar below, and join the list as soon as their name is typed.
    return words.length || !chats.length ? [...chats, ...starts, ...more] : chats;
  }, [sessions, nodes, agents, query, focused, viewMode]);

  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { setIndex(0); }, [query]);
  useEffect(() => { list.current?.querySelector<HTMLElement>('[data-current="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [index]);

  const choose = (row: Row | undefined, keepOpen = false, pin = false) => {
    if (!row) return;
    const store = useStore.getState();
    if (row.kind === "chat") {
      if (pin && !store.pinnedSessionIds.includes(row.nodeId)) store.togglePinnedSession(row.nodeId);
      store.openSessionInFocus(row.nodeId);
      store.markSessionRead(row.nodeId);
    } else if (row.kind === "new") void launchAgentChat(row.agent);
    else { close(); openNewAgentDialog(); return; }
    if (keepOpen && row.kind === "chat") { input.current?.focus(); return; }
    close();
  };

  return createPortal(<div className="focus-picker-layer" onPointerDown={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="focus-picker" role="dialog" aria-modal="true" aria-label="Add to Focus" onKeyDown={event => {
      if (event.nativeEvent.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setIndex(current => rows.length ? (current + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length : 0);
      } else if (event.key === "Enter") {
        event.preventDefault(); event.stopPropagation();
        choose(rows[index], event.shiftKey, event.metaKey || event.ctrlKey);
      }
    }}>
      <label className="focus-picker-search">
        <Codicon name="search" size={15} />
        <input ref={input} role="combobox" aria-expanded="true" aria-controls="focus-picker-list" aria-label="Find a chat or start an agent"
          placeholder="Add a chat to Focus, or start an agent…" value={query} onChange={event => setQuery(event.target.value)} />
        <kbd>Esc</kbd>
      </label>
      <div ref={list} id="focus-picker-list" className="focus-picker-list" role="listbox" aria-label="Chats and agents">
        {!rows.length && <p className="focus-picker-empty">No chats match. Press Esc, then {newAgentShortcutLabel()} to start one.</p>}
        {rows.map((row, position) => {
          const current = position === index;
          if (row.kind !== "chat") return <button key={row.key} type="button" role="option" aria-selected={current} data-current={current} className="focus-picker-row"
            onMouseMove={() => setIndex(position)} onClick={() => choose(row)}>
            <span className="focus-picker-icon">{row.kind === "new" ? <AgentIcon agentId={row.agent} iconId={row.agent} className="h-4 w-4" style={{ color: getAgentAccentColor(row.agent, undefined) }} /> : <Codicon name="folder-opened" size={15} />}</span>
            <span className="focus-picker-title"><strong>{row.title}</strong></span>
            <kbd>{row.hint}</kbd>
          </button>;
          const { session, nodeId } = row;
          const busy = ["running", "tool_calling", "creating"].includes(session.status);
          return <button key={row.key} type="button" role="option" aria-selected={current} data-current={current} className="focus-picker-row"
            onMouseMove={() => setIndex(position)} onClick={event => choose(row, event.shiftKey, event.metaKey || event.ctrlKey)}>
            <span className="focus-picker-icon"><AgentIcon agentId={session.agentId} iconId={session.agentId} className="h-4 w-4" style={{ color: getAgentAccentColor(session.agentId, session.customColor || session.color) }} /></span>
            <span className="focus-picker-title"><strong>{row.title}</strong><small>{[row.folder, statusLabel[session.status]].filter(Boolean).join(" · ")}</small></span>
            {busy && <Codicon name="loading" size={12} className="codicon-modifier-spin" />}
            {pinned.includes(nodeId) && <span className="focus-picker-badge"><Codicon name="pin" size={11} />Pinned</span>}
            {inFocus(nodeId) && <span className="focus-picker-badge">In Focus</span>}
          </button>;
        })}
      </div>
      <div className="focus-picker-start" role="group" aria-label="Start a new agent">
        <span>New</span>
        {CHAT_AGENTS.filter(agent => agents.some(item => item.id === agent.id)).map(agent => <button key={agent.id} type="button" onClick={() => { void launchAgentChat(agent.id); close(); }}>
          <AgentIcon agentId={agent.id} iconId={agent.id} className="h-3.5 w-3.5" style={{ color: getAgentAccentColor(agent.id, undefined) }} />{agent.name}<kbd>{agentShortcutLabel(agent.shortcut)}</kbd>
        </button>)}
        <button type="button" onClick={() => { close(); openNewAgentDialog(); }}>Other folder…<kbd>{newAgentShortcutLabel()}</kbd></button>
      </div>
      <footer className="focus-picker-hints"><span><kbd>↵</kbd> Add to Focus</span><span><kbd>⇧↵</kbd> Add and keep choosing</span><span><kbd>⌘↵</kbd> Add and pin</span></footer>
    </section>
  </div>, document.body);
}
