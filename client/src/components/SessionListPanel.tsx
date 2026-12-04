import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Node } from "@xyflow/react";
import { useStore, type AgentSession, type AgentStatus } from "../stores/useStore";
import { openNewAgentDialog, newAgentShortcutLabel, focusPickerShortcutLabel } from "../utils/agentLauncher";
import { ProbeLogo } from "./ProbeLogo";
import { Codicon } from "./Codicon";
import { WorkspaceRail } from "./WorkspaceRail";

const statusLabel: Record<AgentStatus, string> = {
  creating: "Starting", running: "Working", tool_calling: "Working",
  waiting_input: "Needs input", idle: "Ready", disconnected: "Offline", error: "Error",
};
type Entry = { nodeId: string; session: AgentSession; node?: Node };
type Group = { key: string; name: string; entries: Entry[] };
type Menu = { nodeId: string | null; left: number; top: number };
function titleFor({ session, node }: Entry) {
  const label = typeof node?.data.label === "string" ? node.data.label.trim() : "";
  return session.customName?.trim() || session.ticketTitle?.trim() ||
    (label && label !== session.agentName && label !== session.agentId ? label : "") || `New ${session.agentName || "agent"} chat`;
}
function activityAt({ session }: Entry) { return session.lastActivityAt || Date.parse(session.createdAt) || 0; }
function projectFor({ session }: Entry) { return session.originalCwd || session.cwd || "Other"; }

export function SessionListPanel() {
  const store = useStore();
  const { sessions, nodes, selectedNodeId, sessionListOpen, setSessionListOpen, viewMode,
    pinnedSessionIds, togglePinnedSession, sessionListGrouping, setSessionListGrouping,
    collapsedSessionGroups, toggleSessionGroup, sessionReadAt, markSessionRead, agentActivityEvents } = store;
  const inFocus = viewMode === "focus";
  const [focusOpen, setFocusOpen] = useState(() => {
    try { return window.innerWidth >= 760 && localStorage.getItem("pane-focus-sidebar") !== "closed"; } catch { return window.innerWidth >= 760; }
  });
  useEffect(() => { try { localStorage.setItem("pane-focus-sidebar", focusOpen ? "open" : "closed"); } catch { /* optional preference */ } }, [focusOpen]);
  const showPanel = inFocus ? focusOpen : sessionListOpen;
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(40);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectingForFocus, setSelectingForFocus] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchRequested, setSearchRequested] = useState(false);
  useEffect(() => {
    if (showPanel && searchRequested) { searchRef.current?.focus(); setSearchRequested(false); }
  }, [showPanel, searchRequested]);

  const allEntries = useMemo(() => Array.from(sessions, ([nodeId, session]) => ({ nodeId, session, node: nodes.find(n => n.id === nodeId) }))
    .sort((a, b) => activityAt(b) - activityAt(a) || a.nodeId.localeCompare(b.nodeId)), [sessions, nodes]);
  const lastDone = useMemo(() => {
    const result: Record<string, number> = {};
    for (const event of agentActivityEvents) if (event.status === "idle") result[event.nodeId] = Math.max(result[event.nodeId] || 0, event.createdAt);
    return result;
  }, [agentActivityEvents]);
  useEffect(() => {
    if (selectedNodeId && (inFocus || store.sidebarOpen)) markSessionRead(selectedNodeId, lastDone[selectedNodeId] || 0);
  }, [selectedNodeId, inFocus, store.sidebarOpen, lastDone, markSessionRead]);
  const filtered = useMemo(() => {
    const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return allEntries.filter(entry => {
      const text = `${titleFor(entry)} ${entry.session.agentName} ${projectFor(entry)} ${entry.session.gitBranch || ""} ${entry.session.sessionId}`.toLocaleLowerCase();
      return words.every(word => text.includes(word));
    });
  }, [allEntries, query]);
  const groups = useMemo(() => {
    const pinned = filtered.filter(entry => pinnedSessionIds.includes(entry.nodeId));
    const recent = filtered.filter(entry => !pinnedSessionIds.includes(entry.nodeId));
    const result: Group[] = pinned.length ? [{ key: "chat-pinned", name: "Pinned", entries: pinned }] : [];
    if (sessionListGrouping === "recent") result.push({ key: "chat-recent", name: query ? "Results" : "Recents", entries: recent });
    else {
      const projects = new Map<string, Group>();
      for (const entry of recent) {
        const path = projectFor(entry);
        if (!projects.has(path)) projects.set(path, { key: path, name: path.split("/").filter(Boolean).at(-1) || path, entries: [] });
        projects.get(path)!.entries.push(entry);
      }
      result.push(...projects.values());
    }
    return result;
  }, [filtered, pinnedSessionIds, sessionListGrouping, query]);
  let budget = visibleCount;
  const visibleGroups = groups.map(group => {
    const collapsed = !query && collapsedSessionGroups.includes(group.key);
    const entries = collapsed ? [] : group.entries.slice(0, Math.max(0, budget));
    budget -= entries.length;
    return { ...group, visible: entries, collapsed };
  });
  const hasMore = visibleGroups.some(group => !group.collapsed && group.visible.length < group.entries.length);
  const closePanel = useCallback(() => { if (inFocus) setFocusOpen(false); else setSessionListOpen(false); setMenu(null); }, [inFocus, setSessionListOpen]);
  useEffect(() => { setQuery(""); setVisibleCount(40); setMenu(null); }, [inFocus]);
  useEffect(() => { setVisibleCount(40); }, [query, sessionListGrouping]);
  useEffect(() => { setSelectedIds(ids => new Set([...ids].filter(id => sessions.has(id)))); }, [sessions]);
  useEffect(() => {
    if (!menu) return;
    menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, [menu]);
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as globalThis.Node;
      if (menuRef.current?.contains(target)) return;
      setMenu(null);
      if (inFocus && window.innerWidth < 760 && !selectionMode && !renaming && !(event.target as Element)?.closest?.(".workspace-rail") && !panelRef.current?.contains(target) && !triggerRef.current?.contains(target)) setFocusOpen(false);
    };
    const keys = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b" && !event.isComposing) {
        event.preventDefault();
        if (inFocus) setFocusOpen(open => !open); else setSessionListOpen(!sessionListOpen);
      }
      if (event.key !== "Escape" || !showPanel) return;
      if ((event.target as Element)?.closest?.(".chat-command-panel, .chat-model-picker, .pane-workspace-menu, .focus-layout-control, dialog")) return;
      event.preventDefault(); event.stopPropagation();
      if (menu) setMenu(null);
      else if (renaming) { if (!saving) { setRenaming(null); setError(""); } }
      else if (selectionMode) { setSelectionMode(false); setSelectedIds(new Set()); }
      else { closePanel(); triggerRef.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside); window.addEventListener("keydown", keys, true);
    return () => { document.removeEventListener("pointerdown", outside); window.removeEventListener("keydown", keys, true); };
  }, [inFocus, sessionListOpen, setSessionListOpen, showPanel, selectionMode, renaming, saving, menu, closePanel]);

  const toggleSelected = (nodeId: string) => setSelectedIds(current => { const next = new Set(current); if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId); return next; });
  const openChat = (nodeId: string, beside = false) => {
    if (selectionMode) { toggleSelected(nodeId); return; }
    store.setSelectedNodeId(nodeId); markSessionRead(nodeId);
    if (inFocus || beside) {
      store.openSessionInFocus(nodeId);
      if (window.innerWidth < 760) closePanel();
    } else store.setSidebarOpen(true);
  };
  const removeFromFocus = (nodeId: string) => {
    // A pinned chat returns to Focus by design, so taking it out unpins it.
    if (pinnedSessionIds.includes(nodeId)) togglePinnedSession(nodeId);
    store.removeFocusedSession(nodeId);
    if (inFocus && store.focusedSessionIds.length <= 1) store.setViewMode("canvas");
  };
  const openMenu = (nodeId: string | null, button: HTMLButtonElement) => {
    const rect = button.getBoundingClientRect();
    setMenu({ nodeId, left: Math.max(8, Math.min(rect.right - 200, window.innerWidth - 208)), top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 230)) });
  };
  const rename = async (entry: Entry) => {
    const clean = name.trim(); if (!clean || saving) return;
    setSaving(true); setError("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(entry.session.sessionId)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ customName: clean }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not rename this chat.");
      store.updateSession(entry.nodeId, { customName: clean });
      if (entry.node) store.updateNode(entry.nodeId, { data: { ...entry.node.data, label: clean } });
      setRenaming(null);
    } catch { setError("Could not save the title. Try again."); }
    finally { setSaving(false); }
  };
  const menuEntry = menu?.nodeId ? allEntries.find(entry => entry.nodeId === menu.nodeId) : null;

  return <>
    {inFocus && <div className="focus-corner-brand titlebar-drag" aria-hidden="true"><ProbeLogo /></div>}
    <WorkspaceRail addChats={() => { setFocusOpen(true); setQuery(""); setSelectingForFocus(true); setSelectionMode(true); setSelectedIds(new Set(store.focusedSessionIds.filter(id => sessions.has(id)))); }} chatsOpen={showPanel} triggerRef={triggerRef} toggleChats={() => inFocus ? setFocusOpen(open => !open) : setSessionListOpen(!sessionListOpen)} searchChats={() => { if (inFocus) setFocusOpen(true); else setSessionListOpen(true); setSearchRequested(true); }} />
    {showPanel && <aside ref={panelRef} id="workspace-sessions" aria-label="Chats" className={`chat-list-panel ${inFocus ? "chat-list-panel-focus" : ""}`}>
      <header className="chat-list-header"><span>{selectionMode ? `${selectedIds.size} selected` : "Chats"}</span><div>
        {!selectionMode && <button type="button" aria-label="Chat list options" onClick={event => openMenu(null, event.currentTarget)}><Codicon name="ellipsis" size={17} /></button>}
      </div></header>
      {!selectionMode && <button type="button" className="chat-list-new" onClick={() => { closePanel(); openNewAgentDialog(); }}><Codicon name="edit" size={14} /><span>New chat</span><kbd>{newAgentShortcutLabel()}</kbd></button>}
      {!selectionMode && <button type="button" className="chat-list-new" onClick={() => store.setFocusPickerOpen(true)}><Codicon name="split-horizontal" size={14} /><span>Add to Focus</span><kbd>{focusPickerShortcutLabel()}</kbd></button>}
      <label className="chat-list-search"><Codicon name="search" size={13} /><input ref={searchRef} aria-label="Search chats" placeholder="Search chats" value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Clear search" onClick={() => { setQuery(""); searchRef.current?.focus(); }}><Codicon name="close" size={12} /></button>}</label>
      {selectionMode && <div className="chat-list-selection"><button type="button" onClick={() => setSelectedIds(new Set(filtered.map(entry => entry.nodeId)))}>Select all</button><button type="button" onClick={() => { setSelectionMode(false); setSelectedIds(new Set()); }}>Done</button></div>}
      <nav className="chat-list-scroll" aria-label="Chat history" onScroll={() => setMenu(null)}>
        {filtered.length === 0 && <p className="chat-list-empty">{query ? "No chats found." : "Your chats will appear here."}</p>}
        {visibleGroups.map(group => <section key={group.key} aria-label={group.name} className="chat-list-group">
          {group.entries.length > 0 && <button type="button" className="chat-list-group-heading" title={group.key.startsWith("chat-") ? undefined : group.key} aria-expanded={!group.collapsed} onClick={() => toggleSessionGroup(group.key)}><span>{group.name}</span><Codicon name={group.collapsed ? "chevron-right" : "chevron-down"} size={11} /></button>}
          {group.visible.map(entry => {
            const title = titleFor(entry), { session, nodeId } = entry;
            const busy = ["running", "tool_calling", "creating"].includes(session.status);
            const attention = session.status === "waiting_input" || session.status === "error";
            const unread = (lastDone[nodeId] || 0) > (sessionReadAt[nodeId] || 0);
            const isPinned = pinnedSessionIds.includes(nodeId);
            // A chat is "in Focus" when it has a pane there, whichever view is showing.
            const isOpen = store.focusedSessionIds.includes(nodeId);
            return <div key={nodeId} className="chat-list-item" data-selected={selectedNodeId === nodeId} data-editing={renaming === nodeId} data-open={isOpen} data-pinned={isPinned}>
              {renaming === nodeId ? <form className="chat-list-rename" onSubmit={event => { event.preventDefault(); void rename(entry); }}><input autoFocus aria-label="Chat title" maxLength={120} value={name} disabled={saving} onFocus={event => event.target.select()} onChange={event => setName(event.target.value)} /><button type="submit" aria-label="Save title" disabled={saving || !name.trim()}><Codicon name="check" size={15} /></button><button type="button" aria-label="Cancel rename" disabled={saving} onClick={() => { setRenaming(null); setError(""); }}><Codicon name="close" size={14} /></button>{error && <p role="alert">{error}</p>}</form> : <>
                <button type="button" className="chat-list-row" aria-label={`${title} ${statusLabel[session.status]}`} aria-current={selectedNodeId === nodeId ? "page" : undefined} aria-pressed={selectionMode ? selectedIds.has(nodeId) : undefined} title={`${title}\n${session.agentName} · ${projectFor(entry)} · ${statusLabel[session.status]}`} onClick={() => openChat(nodeId)} onDoubleClick={() => { if (!selectionMode) { setRenaming(nodeId); setName(title); } }}><span className="chat-list-title">{title}</span>{isOpen && <span className="chat-list-open-mark" title="In Focus" aria-hidden="true" />}</button>
                {selectionMode ? <input type="checkbox" checked={selectedIds.has(nodeId)} onChange={() => toggleSelected(nodeId)} aria-label={`Select ${title}`} /> : <>
                  {busy ? <span className="chat-list-working" role="status" aria-label="Working"><Codicon name="loading" size={12} /></span> : attention ? <span className="chat-list-attention" title={statusLabel[session.status]} aria-label={statusLabel[session.status]}><Codicon name="circle-outline" size={11} /></span> : unread ? <span className="chat-list-unread" aria-label="Unread reply" title="Unread reply" /> : null}
                  <button type="button" className="chat-list-quick" aria-label={isOpen ? `Remove ${title} from Focus` : `Add ${title} to Focus`} title={isOpen ? "Remove from Focus" : "Add to Focus"} aria-pressed={isOpen}
                    onClick={() => { if (isOpen) removeFromFocus(nodeId); else openChat(nodeId, true); }}><Codicon name={isOpen ? "close" : "add"} size={14} /></button>
                  <button type="button" className="chat-list-quick chat-list-pin" aria-label={`${isPinned ? "Unpin" : "Pin"} ${title}`} title={isPinned ? "Unpin" : "Pin · keeps this chat in Focus"} aria-pressed={isPinned}
                    onClick={() => togglePinnedSession(nodeId)}><Codicon name={isPinned ? "pinned" : "pin"} size={13} /></button>
                  <button type="button" className="chat-list-more" aria-label={`Options for ${title}`} aria-haspopup="menu" onClick={event => openMenu(nodeId, event.currentTarget)}><Codicon name="ellipsis" size={15} /></button>
                </>}
              </>}
            </div>;
          })}
        </section>)}
        {hasMore && <button type="button" className="chat-list-show-more" onClick={() => setVisibleCount(count => count + 40)}>Show more</button>}
      </nav>
      {notice && <p className="chat-list-notice" role="status">{notice}</p>}
      {selectionMode && <footer className="chat-list-selection"><button type="button" disabled={!selectedIds.size} onClick={() => { store.openSessionsInFocus([...selectedIds]); store.setFocusLayout("grid"); setSelectionMode(false); setSelectedIds(new Set()); if (window.innerWidth < 760) closePanel(); }}>Open together</button>{!selectingForFocus && <button type="button" disabled={!selectedIds.size} onClick={() => store.requestDeleteSessions([...selectedIds])}>Delete selected</button>}</footer>}
    </aside>}
    {showPanel && menu && createPortal(<div ref={menuRef} role="menu" aria-label={menuEntry ? `Actions for ${titleFor(menuEntry)}` : "Chat list options"} className="chat-list-menu" style={{ left: menu.left, top: menu.top }} onKeyDown={event => { if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return; event.preventDefault(); const buttons = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>("button") || []); const at = buttons.indexOf(document.activeElement as HTMLButtonElement); buttons[event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : (at + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus(); }}>
      {menuEntry ? <>
        <button role="menuitem" type="button" onClick={() => { togglePinnedSession(menuEntry.nodeId); setMenu(null); }}><Codicon name="pin" size={14} />{pinnedSessionIds.includes(menuEntry.nodeId) ? "Unpin chat" : "Pin chat"}</button>
        <button role="menuitem" type="button" onClick={() => { setRenaming(menuEntry.nodeId); setName(titleFor(menuEntry)); setError(""); setMenu(null); }}><Codicon name="edit" size={14} />Rename</button>
        {store.focusedSessionIds.includes(menuEntry.nodeId)
          ? <button role="menuitem" type="button" onClick={() => { removeFromFocus(menuEntry.nodeId); setMenu(null); }}><Codicon name="close" size={14} />Remove from Focus</button>
          : <button role="menuitem" type="button" onClick={() => { openChat(menuEntry.nodeId, true); setMenu(null); }}><Codicon name="split-horizontal" size={14} />Add to Focus</button>}
        <button role="menuitem" type="button" onClick={() => { navigator.clipboard.writeText(menuEntry.session.sessionId).then(() => setNotice("Chat ID copied"), () => setNotice("Could not copy the chat ID")); setMenu(null); }}><Codicon name="copy" size={14} />Copy chat ID</button>
        <button role="menuitem" type="button" onClick={() => { store.requestDeleteSessions([menuEntry.nodeId]); setMenu(null); }}><Codicon name="trash" size={14} />Delete chat…</button>
      </> : <>
        <button role="menuitemradio" aria-checked={sessionListGrouping === "recent"} type="button" onClick={() => { setSessionListGrouping("recent"); setMenu(null); }}><Codicon name="history" size={14} />Recent chats</button>
        <button role="menuitemradio" aria-checked={sessionListGrouping === "project"} type="button" onClick={() => { setSessionListGrouping("project"); setMenu(null); }}><Codicon name="folder" size={14} />Group by project</button>
        <button role="menuitem" type="button" onClick={() => { setSelectingForFocus(false); setSelectionMode(true); setMenu(null); }}><Codicon name="checklist" size={14} />Select chats</button>
      </>}
    </div>, document.body)}
  </>;
}
