import { createPortal } from "react-dom";
import { useEffect, useRef, useState, type FormEvent, type CSSProperties } from "react";
import { MultiplayerSetup } from "./components/MultiplayerSetup";
import { SessionChat } from "./components/SessionChat";
import { Codicon } from "./components/Codicon";
import { AgentIcon } from "./components/AgentIcon";
import "./multiplayer.css";
import { MultiplayerCanvas, multiplayerNodes, useMultiplayerUI, isMultiplayerNode, sessionArea, type MultiplayerCanvasSession, type CanvasArea } from "./components/MultiplayerCanvas";
import { useStore } from "./stores/useStore";
import { contextFromMessages } from "./components/chat/contextImport";
import { useMultiplayerUpdates } from "./hooks/useMultiplayerUpdates";
import { SharedItemView } from "./components/SharedItemView";
import { isSharedItem } from "./components/MultiplayerCanvas";
import { DevicePairing } from "./components/DevicePairing";
import { ConnectedComputers } from "./components/ConnectedComputers";
import { DesktopConnectionPicker } from "./components/DesktopConnectionPicker";
import { RunHereStatus } from "./components/RunHereStatus";
import { LocalProjectStatus } from "./components/LocalProjectStatus";

type User = { id: string; name: string; username: string; role: string; joined: boolean };
type Preferences = { theme: "dark" | "light"; fontSize: number; instructions: string; model: string };
type Session = MultiplayerCanvasSession;
type Me = { user: User; preferences: Preferences; publicOrigin: string; connection?: { fixed: boolean; active: boolean; reconnecting: boolean; address?: string; error?: string }; layout?: Record<string, { x: number; y: number }>; layoutAreas?: Record<string, CanvasArea> };
type SessionNotification = { id: string; sessionId: string; sessionName: string; senderName: string; kind: "shared" | "created" | "item"; message: string; createdAt: number; readAt?: number; area: CanvasArea };
function keepSessionAddress(id: string | null) {
  // A session ID is a location, never permission. Remove one-use setup and
  // invite secrets while keeping phone reloads on the current conversation.
  history.replaceState(null, "", location.pathname + location.search + (id ? `#${new URLSearchParams({ session: id })}` : ""));
}
async function api(path: string, method = "GET", body?: unknown, signal?: AbortSignal) {
  const res = await fetch(`/api/multiplayer${path}`, { method, signal, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({ error: res.statusText || "Request failed" }));
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: res.status });
  return data;
}
export default function Multiplayer({ embedded = false, initialItem, desktopOrigin }: { embedded?: boolean; initialItem?: string; desktopOrigin?: string }) {
  const ui = useMultiplayerUI();
  const nativeSessions = useStore(state => state.sessions);
  const [incomingLink, setIncomingLink] = useState(() => initialItem ? new URLSearchParams({ session: initialItem }) : new URLSearchParams(location.hash.slice(1)));
  const [desktopScheme, setDesktopScheme] = useState("openui");
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    if (embedded && !desktopOrigin && me && window.electronAPI?.isElectron) void window.electronAPI.invoke("desktop:connect-local", { accountId: me.user.id }).catch(() => {});
  }, [embedded, desktopOrigin, me?.user.id]);
  useEffect(() => { if (!embedded) { document.documentElement.dataset.theme = me?.preferences.theme || "light"; document.documentElement.style.colorScheme = me?.preferences.theme || "light"; } }, [embedded, me?.preferences.theme]);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [pairingId, setPairingId] = useState(incomingLink.get("connect"));
  const [link, setLink] = useState({ setup: incomingLink.get("setup"), invite: incomingLink.get("invite") });
  useEffect(() => {
    const receiveLink = () => {
      const next = new URLSearchParams(location.hash.slice(1));
      if (!next.size) return;
      setIncomingLink(next); setPairingId(next.get("connect"));
      if (next.has("setup") || next.has("invite")) setLink({ setup: next.get("setup"), invite: next.get("invite") });
      keepSessionAddress(next.get("session"));
    };
    window.addEventListener("hashchange", receiveLink);
    return () => window.removeEventListener("hashchange", receiveLink);
  }, []);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [members, setMembers] = useState<User[]>([]);
  const selectedId = ui.activeId;
  const setSelectedId = ui.select;
  const [setupId, setSetupId] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [panel, setPanel] = useState<"new" | "settings" | "share" | "send" | "team" | "tools" | "inbox" | "phone" | null>(null);
  const [phone, setPhone] = useState<{ url: string; qr: string; temporary: boolean } | null>(null);
  const [notifications, setNotifications] = useState<SessionNotification[]>([]);
  const [incoming, setIncoming] = useState<SessionNotification | null>(null);
  const seenNotifications = useRef(new Set<string>());
  const accountId = useRef<string | null>(null);
  const refreshVersion = useRef(0);
  accountId.current = me?.user.id || null;
  useEffect(() => () => { accountId.current = null; ++refreshVersion.current; }, []);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(""), 3500); return () => clearTimeout(timer); }, [notice]);
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState("");
  const [toolToken, setToolToken] = useState("");
  const [toolScopes, setToolScopes] = useState<string[]>([]);
  const [health, setHealth] = useState<{ ready: boolean; error?: string } | null>(null);
  const startedPreparations = useRef(new Set<string>());
  const pendingPreparations = useRef(new Set<string>());
  pendingPreparations.current = new Set(sessions.filter(chat => chat.preparingShare && chat.permission === "owner").map(chat => `${me?.user.id}:${chat.id}:${chat.shareRequestedAt || 0}`));
  useEffect(() => { startedPreparations.current.clear(); }, [me?.user.id]);
  useEffect(() => {
    const native = window.electronAPI;
    if (!native?.isElectron || !me) return;
    for (const chat of sessions.filter(chat => chat.preparingShare && chat.permission === "owner")) {
      const key = `${me.user.id}:${chat.id}:${chat.shareRequestedAt || 0}`;
      if (startedPreparations.current.has(key)) continue;
      startedPreparations.current.add(key);
      const input = { sessionId: chat.id, accountId: me.user.id };
      void native.invoke("runner:state", input).then(state => {
        if (accountId.current !== input.accountId || !pendingPreparations.current.has(key)) return;
        if (!state || ["cancelled", "error", "ready"].includes(state.phase) && chat.shareRequestedAt! > (state.startedAt || Infinity)) {
          // Follow the continuing chat once, including a share requested by its
          // local agent. Do not leave the retired original open behind it.
          useStore.getState().setViewMode("canvas"); setSelectedId(chat.id); ui.navigate("private");
          return native.invoke("runner:run-here", input);
        }
      }).catch(error => { if (accountId.current === input.accountId && pendingPreparations.current.has(key)) setError(error.message || "Open this chat to finish sharing."); });
    }
  }, [sessions, me?.user.id]);
  const selected = sessions.find(item => item.id === selectedId);
  const selectedIsItem = !!selected && isSharedItem(selected);
  const canRunHere = !!window.electronAPI?.isElectron && selected?.agent === "codex" && (selected.kind !== "local" || selected.preparingShare && selected.permission === "owner") && !selectedIsItem;
  const selectedComputer = selected?.hostName ? selected.runner ? selected.hostName : `${selected.hostName}’s computer` : undefined;
  const shareSession = ui.shareTarget?.local ? sessions.find(item => item.sourceSessionId === ui.shareTarget?.id) : sessions.find(item => item.id === ui.shareTarget?.id);
  const shareTarget = ui.shareTarget;
  const shareTitle = shareTarget?.kind ? `Share ${shareTarget.kind}` : "Share session";
  useEffect(() => { if (me && ui.shareTarget) { setPanel("share"); useMultiplayerUI.setState({ open: false }); } }, [me?.user.id, ui.shareTarget]);
  useEffect(() => { if (me && ui.sendSource) { setPanel("send"); useMultiplayerUI.setState({ open: false }); } }, [me?.user.id, ui.sendSource]);
  // Chats a note can be sent into: live chats shared between me and a teammate.
  const sendTargets = sessions.filter(item => !isSharedItem(item) && sessionArea(item) === "shared" && !item.paused && !item.preparingShare);
  async function refresh(signal?: AbortSignal) {
    const userId = accountId.current;
    const version = ++refreshVersion.current;
    const [nextChats, nextItems, nextMembers, nextNotifications] = await Promise.all([api("/sessions", "GET", undefined, signal), api("/items", "GET", undefined, signal).catch(e => { if (e.status === 404) return []; throw e; }), api("/members", "GET", undefined, signal), api("/notifications", "GET", undefined, signal)]);
    if (!userId || accountId.current !== userId || signal?.aborted || version !== refreshVersion.current) return;
    if (![nextChats, nextItems, nextMembers, nextNotifications].every(Array.isArray)) throw new Error("Could not refresh shared work");
    const nextSessions = [...nextChats, ...nextItems];
    setSessions(nextSessions); setMembers(nextMembers);
    const activeId = useMultiplayerUI.getState().activeId;
    if (activeId && !nextSessions.some((item: Session) => item.id === activeId)) setSelectedId(null);
    setNotifications(nextNotifications);
    const fresh = (nextNotifications as SessionNotification[]).find(item => !item.readAt && !seenNotifications.current.has(item.id));
    for (const item of nextNotifications) seenNotifications.current.add(item.id);
    setIncoming(previous => fresh || (previous && nextNotifications.some((item: SessionNotification) => item.id === previous.id && !item.readAt) ? previous : null));
  }
  const syncStatus = useMultiplayerUpdates(me?.user.id, refresh, e => {
    if (e.status === 401) { setMe(null); setSessions([]); setSelectedId(null); closePanel(); }
  });
  useEffect(() => { useMultiplayerUI.setState({ syncStatus }); }, [syncStatus]);
  useEffect(() => {
    if (incomingLink.size) keepSessionAddress(incomingLink.get("session"));
    Promise.all([api("/status").then(async data => {
      setNeedsSetup(data.needsSetup);
      if (["openui", "openui-multiplayer"].includes(data.desktopLinkScheme)) setDesktopScheme(data.desktopLinkScheme);
      if (embedded && data.needsSetup) {
        const response = await fetch("/api/multiplayer/open", { method: "POST" });
        if (response.ok) { const result = await response.json(); const hash = new URLSearchParams(new URL(result.url).hash.slice(1)); setLink({ setup: hash.get("setup"), invite: null }); }
      }
    }), api("/me").then(setMe).catch(() => {})]).catch(e => setConnectionError(`Sharing is unavailable. ${e.message === "fetch failed" ? "Could not reach the sharing server." : e.message}`)).finally(() => setLoading(false));
  }, [embedded]);
  useEffect(() => { if (embedded && ui.open && me && !ui.shareTarget && !ui.sendSource) { if (!incomingLink.get("session")) setPanel("team"); useMultiplayerUI.setState({ open: false }); } }, [embedded, ui.open, me]);
  useEffect(() => { if (ui.inboxOpen && me) { setPanel("inbox"); useMultiplayerUI.setState({ inboxOpen: false }); } }, [ui.inboxOpen, me]);
  useEffect(() => { useMultiplayerUI.setState({ unread: notifications.filter(item => !item.readAt).length }); }, [notifications]);
  useEffect(() => {
    useMultiplayerUI.setState({ name: me?.user.name || null, count: sessions.length });
    if (!embedded) return;
    const state = useStore.getState();
    const localNodes = state.nodes.filter(node => !isMultiplayerNode(node));
    const remoteNodes = me ? multiplayerNodes(sessions, state.nodes, me.layout, me.layoutAreas, nativeSessions) : [];
    const previous = state.nodes.filter(isMultiplayerNode);
    if (JSON.stringify(previous) !== JSON.stringify(remoteNodes)) state.setNodes([...localNodes, ...remoteNodes]);
  }, [embedded, me, sessions, nativeSessions]);
  useEffect(() => {
    seenNotifications.current.clear(); setNotifications([]); setIncoming(null);
    if (!me) return;
    void api("/health").then(setHealth).catch(() => {});
  }, [me?.user.id]);
  useEffect(() => {
    const id = incomingLink.get("session");
    const session = sessions.find(item => item.id === id);
    if (!session) return;
    setIncomingLink(previous => { const next = new URLSearchParams(previous); next.delete("session"); return next; });
    setSelectedId(session.id); ui.navigate(sessionArea(session));
  }, [sessions, incomingLink]);
  useEffect(() => {
    if (embedded || loading || !me || incomingLink.get("session")) return;
    keepSessionAddress(selected?.id || null);
  }, [embedded, loading, me?.user.id, incomingLink, selected?.id]);
  useEffect(() => { if (panel === "tools" && me) void api("/automation").then(items => setToolScopes(items[0]?.scopes || [])).catch(e => setError(e.message)); }, [panel, me?.user.id]);
  useEffect(() => {
    if (panel !== "team" || !me) return;
    const userId = me.user.id, controller = new AbortController(); let loading = false;
    const load = async () => {
      if (loading) return; loading = true;
      try { const next = await api("/me", "GET", undefined, controller.signal); if (!controller.signal.aborted && accountId.current === userId) setMe(next); }
      catch (e: any) { if (!controller.signal.aborted && accountId.current === userId) setError(e.message); }
      finally { loading = false; }
    };
    void load(); const timer = setInterval(load, 2000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [panel, me?.user.id]);
  function closePanel() { setPanel(null); useMultiplayerUI.setState({ shareTarget: null, sendSource: null }); }
  // The native browser page paints above everything, so it needs to know when
  // a sharing dialog, the sign-in screen or a shared chat is on screen.
  const coversWindow = !!panel || !!selected || (embedded && ui.open && !me && !loading);
  useEffect(() => { useMultiplayerUI.setState({ overlay: coversWindow }); return () => useMultiplayerUI.setState({ overlay: false }); }, [coversWindow]);
  async function sendIntoChat(values: Record<string, FormDataEntryValue>) {
    const source = ui.sendSource;
    if (!source || !me) return;
    const target = sendTargets.find(item => item.id === values.sessionId);
    if (!target) throw new Error("Choose a shared chat.");
    const note = String(values.message || "").trim();
    let context = "";
    if (values.includeContext === "on") {
      const response = await fetch(`/api/sessions/${encodeURIComponent(source.id)}/messages`);
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error("Could not read this chat. Try again.");
      context = contextFromMessages(source.name, "Pane chat", data.messages || []).text;
    }
    if (!note && !context) throw new Error("Write a note or include the chat.");
    // The shared chat does not record who typed, so the message says so itself.
    const header = `From ${me.user.name}${note ? `: ${note}` : ""}`;
    const room = Math.max(0, 12000 - header.length - source.name.length - 60);
    const text = context ? `${header}\n\nContext from "${source.name}"${context.length > room ? " (latest part)" : ""}:\n${context.slice(-room)}` : header;
    await api(`/sessions/${target.id}/prompt`, "POST", { text: text.slice(0, 12000), attachments: [] });
    closePanel();
    setNotice(`Sent to ${target.name}. Its agent is working on it now.`);
  }
  async function action(fn: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  function form(e: FormEvent<HTMLFormElement>) { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)); }
  async function shareCurrent(values: Record<string, FormDataEntryValue>) {
    if (!shareTarget || !me) return;
    const path = shareTarget.kind ? shareTarget.local ? "/items/publish" : `/items/${shareTarget.id}/send` : shareTarget.local ? `/local-sessions/${encodeURIComponent(shareTarget.id)}/share` : `/sessions/${shareTarget.id}/send`;
    // An empty note is not sent at all.
    const { message, ...rest } = values;
    const body = String(message || "").trim() ? { ...rest, message: String(message).trim() } : rest;
    const result = await api(path, "POST", shareTarget.kind && shareTarget.local ? { ...body, kind: shareTarget.kind, path: shareTarget.path } : body);
    await refresh(); setPanel(null); useMultiplayerUI.setState({ shareTarget: null });
    if (result.needsLocalSetup) {
      useStore.getState().setViewMode("canvas");
      setSelectedId(result.id); ui.navigate("private");
      setNotice("Preparing this chat. Your teammate gets access when setup finishes.");
      if (!window.electronAPI?.isElectron) throw new Error("Open this chat in the host desktop to finish sharing.");
      return;
    }
    setNotice(shareTarget.kind ? `Shared with ${result.recipientName}. They’ll see new saved versions here.` : `Shared with ${result.recipientName}. New replies stay in sync.`);
  }
  async function openNotification(item: SessionNotification) {
    await api(`/notifications/${item.id}`, "PATCH");
    useStore.getState().setSidebarOpen(false); useStore.getState().setViewMode("canvas");
    setSelectedId(item.sessionId); ui.navigate(item.area); setPanel(null); setIncoming(null); await refresh();
  }
  function openPhone(sessionId?: string) {
    const userId = me?.user.id; setPanel("phone"); setPhone(null); setOptionsOpen(false);
    void action(async () => { const result = await api("/phone-link", "POST", sessionId ? { sessionId } : {}); if (accountId.current === userId) setPhone(result); });
  }
  const registration = !!(link.setup || link.invite);
  const title = link.setup ? "Set up your workspace" : link.invite ? "Join your workspace" : "Welcome back";
  return <div className={`mp ${embedded ? "mp-embedded" : ""} ${me?.preferences.theme === "light" ? "mp-light" : ""}`}>
    {me && pairingId && <DevicePairing key={`${me.user.id}:${pairingId}`} requestId={pairingId} onClose={() => setPairingId(null)} />}
    {!embedded && <header className="mp-header"><a href="/multiplayer" className="mp-logo">openui <span>multiplayer</span></a><span className="mp-private">Private by default</span>{me && <div className="mp-actions"><span>{me.user.name}</span><button onClick={() => setPanel("settings")}>My settings</button><button onClick={() => void action(async () => { await api("/logout", "POST"); setMe(null); setSessions([]); setSelectedId(null); closePanel(); })}>Sign out</button></div>}</header>}
    {((error || connectionError) && (!embedded || ui.open || panel || selected)) && <div role="alert" className="mp-alert">{error || connectionError}<button onClick={() => { setError(""); setConnectionError(""); }} aria-label="Dismiss error">×</button></div>}
    {notice && <div role="status" className="mp-notice">{notice}</div>}
    {me && incoming && <div className="mp-handoff-toast" role="status"><div><strong>{incoming.senderName} {incoming.kind === "created" ? "opened a session for you" : incoming.kind === "item" ? "shared an item with you" : "sent you a session"}</strong><span>{incoming.sessionName}</span></div><button onClick={() => void action(() => openNotification(incoming))}>Open</button><button aria-label="Dismiss session alert" onClick={() => setIncoming(null)}>×</button></div>}
    {loading ? (!embedded && <div className="mp-empty">Opening workspace…</div>) : !me ? ((!embedded || ui.open) && <main className="mp-login">
      {embedded && <button className="mp-close" onClick={() => useMultiplayerUI.setState({ open: false })} aria-label="Close multiplayer">×</button>}
      {embedded && <DesktopConnectionPicker />}
      {desktopOrigin && <p className="mp-caption">Signing in to {desktopOrigin}</p>}
      <p className="mp-eyebrow">A place to work together</p><h1>{title}</h1><p>Your sessions stay yours. Share one when you choose.</p>
      {needsSetup && !link.setup ? <p>Open the host setup link to create the first login.</p> : <form onSubmit={e => { const values = form(e); void action(async () => { await api(link.setup ? "/setup" : link.invite ? "/accept" : "/login", "POST", { ...values, token: link.setup || link.invite }); setMe(await api("/me")); setLink({ setup: null, invite: null }); }); }}>
        {registration && <label>Your name<input name="name" required maxLength={80} autoComplete="name" /></label>}
        <label>Username<input name="username" required minLength={2} maxLength={40} autoComplete="username" /></label>
        <label>Password<input name="password" required type="password" minLength={registration ? 12 : undefined} maxLength={256} autoComplete={registration ? "new-password" : "current-password"} /></label>
        {registration && <p className="mp-caption">Use at least 12 characters. Example: a few words you can remember.</p>}
        <button className="mp-primary" disabled={busy}>{busy ? "One moment…" : registration ? "Create my login" : "Sign in"}</button>
      </form>}
    </main>) : <div className="mp-body">
      {!embedded && <div className="mp-canvas-main">
        <div className="mp-canvas-toolbar"><span>Your canvas · {sessions.length} items</span><div className="mp-actions"><button onClick={() => setPanel("team")}>People & tools</button><button className="mp-primary" onClick={() => setPanel("new")}>New session</button></div></div>
        <MultiplayerCanvas sessions={sessions} layout={me.layout || {}} layoutAreas={me.layoutAreas} />
        {!sessions.length && ui.area === "private" && <div className="mp-canvas-empty"><h2>No agents yet</h2><p>Create a private session for you or a teammate.</p><button className="mp-primary" onClick={() => setPanel("new")}>Create agent</button></div>}
      </div>}
      {selected && createPortal(<main className="mp-session-pane focus-chat-surface" style={{ "--mp-chat-font-size": `${me.preferences.fontSize}px` } as CSSProperties}>
        <div className="mp-chat-header">
          {selectedIsItem ? <Codicon name={selected.kind === "folder" ? "folder" : "file"} size={20} /> : <AgentIcon agentId={selected.agent} className="h-[22px] w-[22px]" />}
          <strong>{selected.name}</strong><span title={selectedComputer ? `The agent runs on ${selectedComputer}. Keep it awake to work together.` : undefined}>{sessionArea(selected) === "shared" ? "Shared" : "Private"}{selectedComputer && ` · ${selectedComputer}`}</span>
          {!selectedIsItem && (window.electronAPI?.isElectron || selected.kind !== "local" && selected.permission === "owner" || canRunHere) && <div className="mp-chat-options">
            <button aria-label="Session options" onClick={() => setOptionsOpen(!optionsOpen)}><Codicon name="ellipsis" size={18} /></button>
            {optionsOpen && <div role="menu">
              {window.electronAPI?.isElectron && <button role="menuitem" onClick={() => openPhone(selected.id)}>Open on phone</button>}
              {canRunHere && <button role="menuitem" onClick={() => { setOptionsOpen(false); void action(async () => { await window.electronAPI!.invoke("runner:run-here", { sessionId: selected.id, accountId: me.user.id }); }); }}>{selected.preparingShare ? "Finish sharing" : "Run here"}</button>}
              {selected.permission === "owner" && selected.kind !== "local" && <><button role="menuitem" onClick={() => { setSetupId(setupId === selected.id ? null : selected.id); setOptionsOpen(false); }}>{setupId === selected.id ? "Back to chat" : "Agent setup"}</button><button role="menuitem" onClick={() => void action(async () => { await api(`/sessions/${selected.id}`, "PATCH", { paused: !selected.paused }); setOptionsOpen(false); await refresh(); })}>{selected.paused ? "Resume" : "Pause"}</button></>}
            </div>}
          </div>}
          {!embedded && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) && <a href={`${desktopScheme}://open?origin=${encodeURIComponent(location.origin)}&item=${encodeURIComponent(selected.id)}`} title="Open in my desktop" aria-label="Open in my desktop"><Codicon name="desktop-download" size={18} /></a>}
          <button onClick={() => setSelectedId(null)} aria-label="Close session"><Codicon name="close" size={18} /></button>
        </div>
        {canRunHere && <RunHereStatus key={`runner:${me.user.id}:${selected.id}`} sessionId={selected.id} accountId={me.user.id} onReady={() => void refresh().then(() => { if (selected.preparingShare) ui.navigate("shared"); }).catch(() => {})} />}
        {canRunHere && <LocalProjectStatus key={`project:${me.user.id}:${selected.id}`} sessionId={selected.id} accountId={me.user.id} />}
        {selectedIsItem ? <SharedItemView key={`${me.user.id}:${selected.id}`} item={selected} accountId={me.user.id} remote={!!desktopOrigin} onAccessEnded={() => setSelectedId(null)} onRemove={selected.permission === "owner" ? () => void action(async () => { await api(`/items/${selected.id}`, "DELETE"); setSelectedId(null); await refresh(); }) : undefined} onShare={selected.permission === "owner" ? () => ui.share({ id: selected.id, name: selected.name, kind: selected.kind as "file" | "folder" }) : undefined} /> : setupId === selected.id && selected.permission === "owner" && selected.kind !== "local" ? <div className="mp mp-agent-setup"><button onClick={() => setSetupId(null)}>Back to chat</button><MultiplayerSetup session={selected} me={me} /></div> : <SessionChat key={`${me.user.id}:${selected.id}`} sessionId={selected.id} sharedAccount={me.user.id} directory={sessionArea(selected) === "shared" ? `Shared with ${selected.permission === "owner" ? "your people" : selected.ownerName}` : "Private workspace"} statusLabel={selected.status || (selected.paused ? "disconnected" : "idle")} statusColor="#818895" agentId={selected.agent} agentName={selected.agent === "claude" ? "Claude Code" : "Codex"} agentColor={selected.agent === "claude" ? "#D97757" : "#7A9DFF"} showHeader={false} onShare={selected.permission === "owner" ? () => ui.share(selected.kind === "local" && selected.sourceSessionId ? { id: selected.sourceSessionId, name: selected.name, local: true } : { id: selected.id, name: selected.name }) : undefined} />}
      </main>, document.getElementById("root") || document.body)}
      {panel && <div className={`mp-overlay ${panel === "share" || panel === "send" ? "mp-send-overlay" : panel === "inbox" ? "mp-inbox-overlay" : ""}`} onClick={closePanel}><section role="dialog" aria-modal="true" aria-label={panel === "inbox" ? "Shared inbox" : panel === "tools" ? "Agent tools" : panel === "settings" ? "My settings" : panel === "share" ? shareTitle : panel === "send" ? "Add to a shared chat" : panel === "team" ? "People and invites" : panel === "phone" ? "Open on your phone" : "New session"} className={`mp-dialog ${panel === "share" || panel === "send" ? "mp-share-dialog" : panel === "inbox" ? "mp-inbox-dialog" : ""}`} onClick={e => e.stopPropagation()}><button className="mp-close" onClick={closePanel} aria-label="Close dialog"><Codicon name="close" size={18} /></button>
        {panel === "inbox" && <>
          <h2>Shared with you</h2>
          {notifications.length ? <div className="mp-inbox-list">{notifications.map(item => <button className="mp-inbox-item" key={item.id} aria-label={`Open ${item.sessionName} from ${item.senderName}`} disabled={busy} onClick={() => void action(() => openNotification(item))}>
            <span className="mp-inbox-avatar" aria-hidden="true">{(Array.from(item.senderName.trim())[0] || "?").toUpperCase()}</span>
            <span className="mp-inbox-copy"><strong>{item.sessionName}{!item.readAt && <span className="mp-inbox-unread" aria-label="Unread" />}</strong><span className="mp-inbox-from">From {item.senderName}</span>{item.message && <span className="mp-inbox-note">{item.message}</span>}</span>
            <Codicon name="chevron-right" size={16} className="mp-inbox-arrow" />
          </button>)}</div> : <div className="mp-inbox-empty"><Codicon name="inbox" size={24} /><p>Nothing shared yet</p><span>Chats, files and folders sent to you appear here.</span></div>}
        </>}
        {panel === "phone" && <><h2>Open on your phone</h2><p>Scan with your camera, then sign in as you.</p>{phone ? <div className="mp-phone-link"><img src={phone.qr} alt="QR code for your Pane address" width={264} height={264} /><button onClick={() => void navigator.clipboard.writeText(phone.url).then(() => setNotice("Phone link copied.")).catch(() => setNotice("Select and copy the link below."))}>Copy link</button><input aria-label="Phone link" readOnly value={phone.url} onFocus={e => e.target.select()} /><p className="mp-caption">Your private chats stay private. Example: reply here, then keep going on your phone.</p><p className="mp-caption">{phone.temporary ? "This test link lasts while Pane stays open. A fixed address keeps the same link." : "Keep the computer running your agent awake."}</p></div> : <p role="status">{busy ? "Opening your phone link…" : "Open the link from the workspace host, then try again."}</p>}</>}
        {panel === "new" && <><p className="mp-eyebrow">A fresh, private workspace</p><h2>Open a session</h2><p>The owner gets a separate workspace with their own files.</p>{health && !health.ready && <p className="mp-alert">{health.error}</p>}<form onSubmit={e => { const values = form(e); void action(async () => { const result = await api("/sessions", "POST", values); await refresh(); setPanel(null); if (result.canAccess) { setSelectedId(result.id); ui.navigate("private"); } else setNotice("Session opened for your teammate. Only they can see it until they share it back."); }); }}>
          <label>Name<input name="name" required maxLength={120} placeholder="Fix the login page" /></label>
          <label>Open for<select name="userId" defaultValue={me.user.id}>{members.map(user => <option key={user.id} value={user.id}>{user.id === me.user.id ? "Me" : user.name}</option>)}</select></label>
          <label>Agent<select name="agent"><option value="claude">Claude Code</option><option value="codex">Codex</option></select></label>
          <p className="mp-caption">Starts empty. Clone a repo inside it. Your laptop’s files, agent login, SSH keys and other sessions are not copied.</p>
          <button className="mp-primary" disabled={busy}>{busy ? "Creating workspace…" : "Open private session"}</button>
        </form></>}
        {panel === "settings" && <><p className="mp-eyebrow">Just for you</p><h2>My settings</h2><form onSubmit={e => { const values = form(e); void action(async () => { const preferences = await api("/preferences", "PUT", { ...values, fontSize: Number(values.fontSize) }); setMe({ ...me, preferences }); setPanel(null); setNotice("Your settings are saved."); }); }}>
          <label>Look<select name="theme" defaultValue={me.preferences.theme}><option value="dark">Dark</option><option value="light">Light</option></select></label>
          <label>Text size<input type="number" name="fontSize" min={11} max={24} defaultValue={me.preferences.fontSize} /></label>
          <label>Model<input name="model" maxLength={100} defaultValue={me.preferences.model} placeholder="Agent default" pattern="[A-Za-z0-9][A-Za-z0-9._:/-]*" /></label>
          <label>Instructions for new sessions<textarea name="instructions" maxLength={4000} defaultValue={me.preferences.instructions} placeholder="Keep answers short. Explain each change." rows={5} /></label><p className="mp-caption">Instructions apply to new sessions. Your look and text size are yours on every device.</p><button className="mp-primary" disabled={busy}>Save my settings</button>
        </form></>}
        {panel === "share" && shareTarget && <>
          <h2>{shareTitle}</h2><p className="mp-share-title">{shareTarget.name}</p>
          {members.length > 1 ? <form className="mp-send-form" onSubmit={e => { const values = form(e); void action(() => shareCurrent(values)); }}>
            <div className="mp-send-recipient"><span>To</span><select name="userId" aria-label="Share with">{members.filter(user => user.id !== me.user.id).map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select></div>
            <textarea name="message" aria-label="Note" placeholder="Add a note (optional)" maxLength={500} rows={2} />
            <div className="mp-send-footer"><span>{shareTarget.kind ? <>Share once. Saved changes appear automatically.<br />Only this {shareTarget.kind} is shared.</> : <>Share once. This chat stays connected.<br />You can both prompt. Replies update automatically.</>}</span><button className="mp-primary" disabled={busy}>{busy ? "Sharing…" : "Share"}</button></div>
          </form> : <button className="mp-primary" onClick={() => setPanel("team")}>Invite someone</button>}
          {shareSession && Object.keys(shareSession.sharedWith || {}).length > 0 && <details className="mp-access-details"><summary>Who has access</summary>
            {members.filter(user => shareSession.sharedWith?.[user.id]).map(user => <div key={user.id} className="mp-member"><span>{user.name}</span><button disabled={busy} onClick={() => void action(async () => { await api(`/${isSharedItem(shareSession) ? "items" : "sessions"}/${shareSession.id}/shares/${user.id}`, "DELETE"); await refresh(); })}>Remove</button></div>)}
          </details>}
        </>}
        {panel === "send" && ui.sendSource && <>
          <h2>Add to a shared chat</h2><p className="mp-share-title">{ui.sendSource.name}</p>
          {sendTargets.length ? <form className="mp-send-form" onSubmit={e => { const values = form(e); void action(() => sendIntoChat(values)); }}>
            <div className="mp-send-recipient"><span>To</span><select name="sessionId" aria-label="Shared chat">{sendTargets.map(item => <option key={item.id} value={item.id}>{item.name} · {item.permission === "owner" ? "shared by you" : item.ownerName}</option>)}</select></div>
            <textarea name="message" aria-label="Note" placeholder="What should they know?" maxLength={2000} rows={3} autoFocus />
            <label className="mp-send-context"><input type="checkbox" name="includeContext" defaultChecked />Include this chat’s conversation</label>
            <div className="mp-send-footer"><span>This lands in that chat as a message.<br />Its agent starts on it right away.</span><button className="mp-primary" disabled={busy}>{busy ? "Sending…" : "Send"}</button></div>
          </form> : <>
            <p>No chat is shared with a teammate yet. Share one first, then you can add notes and context to it.</p>
            <button className="mp-primary" onClick={() => { const source = ui.sendSource!; ui.share({ id: source.id, name: source.name, local: true }); }}>Share this chat instead</button>
          </>}
        </>}
        {panel === "tools" && <><p className="mp-eyebrow">You set the limits</p><h2>Agent tools</h2><p>{toolScopes.length ? "Agent access is on." : "Agent access is off."} Your agents can only see the sessions your account can see.</p>
          <form key={toolScopes.join(",")} onSubmit={e => { e.preventDefault(); const values = new FormData(e.currentTarget); const scopes = values.getAll("scope"); void action(async () => {
            const result = await api(embedded ? "/automation/local" : "/automation", "POST", { scopes });
            setToolScopes(result.scopes); setToolToken(result.token || ""); setNotice(result.installed ? "Agent tools enabled on this computer. Your key expires in seven days." : "Agent key created. Save it on your own computer.");
          }); }}>
            <p className="mp-caption">Reading your visible sessions and people is included.</p>
            {[["create", "Open sessions for me or a teammate"], ["share", "Send my sessions, notify teammates and remove access"], ["control", "Prompt shared sessions"], ["manage", "Manage my sessions and keep local shared copies"], ["settings", "Change my settings and card positions"]].map(([scope, label]) => <label key={scope} style={{ flexDirection: "row", alignItems: "center" }}><input type="checkbox" name="scope" value={scope} defaultChecked={toolScopes.includes(scope)} style={{ width: "auto" }} />{label}</label>)}
            <button className="mp-primary" disabled={busy}>Enable chosen tools</button>
          </form>
          {!!toolScopes.length && <button className="mp-danger" style={{ marginTop: 16 }} disabled={busy} onClick={() => void action(async () => { await api("/automation", "DELETE"); setToolScopes([]); setToolToken(""); setNotice("Agent access is off. Old keys no longer work."); })}>Turn off agent access</button>}
          {toolToken && <label style={{ marginTop: 16 }}>Save this identity on your own computer<textarea readOnly rows={4} value={JSON.stringify({ origin: location.origin, token: toolToken }, null, 2)} onFocus={e => e.target.select()} /></label>}
          <p className="mp-caption">Keep the tool key on your own computer. Never put it in a shared session: it carries the actions you allow here.</p>
          <p className="mp-caption">Example: “send this to Mahit” shares this session in Pane and adds an inbox alert. They open this exact chat and can reply. Prompting uses the agent’s current access.</p>
        </>}
        {panel === "team" && <><p className="mp-eyebrow">Your people</p><h2>People & shared sessions</h2><button style={{ marginTop: 16 }} onClick={() => openPhone()}>Open on phone</button><div className="mp-actions" style={{ marginTop: 16 }}><button className="mp-primary" onClick={() => setPanel("new")}>New session</button><button onClick={() => setPanel("settings")}>My settings</button><button onClick={() => setPanel("tools")}>Agent tools</button></div>{members.map(user => <div className="mp-member" key={user.id}><span>{user.name}<small>{user.joined ? user.username : "Invite pending"}</small></span>{me.user.role === "owner" && user.id !== me.user.id && <button className="mp-danger" disabled={busy} onClick={() => { if (confirm(`Remove ${user.name} from this workspace? Their access will end.`)) void action(async () => { await api(`/members/${user.id}`, "DELETE"); await refresh(); }); }}>Remove</button>}</div>)}
          {me.user.role === "owner" && <><form onSubmit={e => { const values = form(e); void action(async () => { const result = await api("/invites", "POST", values); setInvite(result.url); await refresh(); }); }}><label>Invite someone<input name="name" placeholder="Mahit" required maxLength={80} /></label><button disabled={busy}>Create invite link</button></form>{invite && <label>Send this link · valid for 24 hours<input readOnly value={invite} onFocus={e => e.target.select()} /><button onClick={() => void navigator.clipboard.writeText(invite).then(() => setNotice("Invite link copied.")).catch(() => setNotice("Select and copy the link above."))}>Copy link</button></label>}
          <div className="mp-connection"><h3>Join from another computer</h3><p className="mp-caption">{me.connection?.fixed ? "Use the same address on your phone and with your people. Only people with a login can enter." : "Open a temporary link, then create an invite above. Only people with a login can enter. Keep Pane open while you work together."}</p>
            {me.publicOrigin && <label>Workspace link<input readOnly value={`${me.publicOrigin}/multiplayer`} onFocus={e => e.target.select()} /></label>}
            {me.publicOrigin && (me.publicOrigin.endsWith(".trycloudflare.com") || me.connection?.fixed) ? <button disabled={busy} onClick={() => void action(async () => { await api("/connection", "DELETE"); setMe(await api("/me")); setInvite(""); setNotice("The join link is closed."); })}>Close join link</button> : !me.publicOrigin && <button disabled={busy} onClick={() => void action(async () => { await api("/connection", "POST"); setMe(await api("/me")); setInvite(""); setNotice("Join link opened. Create an invite for your teammate."); })}>{busy ? "One moment…" : "Open join link"}</button>}
            <p className="mp-caption">{me.connection?.error || (me.connection?.reconnecting ? "Reconnecting to the same address…" : me.connection?.fixed ? me.publicOrigin ? "This address stays the same. Pane reconnects it when it starts. Keep the host computer awake." : "Your address is saved. Open the link again when you want to connect." : me.publicOrigin && !me.publicOrigin.endsWith(".trycloudflare.com") ? "Your host manages this fixed address." : "Temporary links get a new address after closing. Cloudflare carries the connection.")}</p>
            {!me.connection?.fixed && <details><summary>Use a fixed address</summary><form onSubmit={e => { const values = form(e); void action(async () => { await api("/connection", "PUT", values); setMe(await api("/me")); setInvite(""); setNotice("Workspace address saved. Create a fresh invite link to use it."); }); }}><label>Shared HTTPS address<input name="origin" key={me.publicOrigin} defaultValue={me.publicOrigin} placeholder="https://your-workspace.example.com" /></label><p className="mp-caption">Connect your HTTPS proxy to the multiplayer service. Localhost links work only on this computer.</p><button disabled={busy}>Save address</button></form></details>}
          </div></>}
          <DesktopConnectionPicker /><ConnectedComputers key={me.user.id} />
          <button disabled={busy} onClick={() => void action(async () => { await api("/logout", "POST"); setMe(null); setSessions([]); setSelectedId(null); closePanel(); setToolToken(""); })}>Sign out</button><p className="mp-caption">The computer running this workspace can inspect its containers. Account privacy does not hide data from that computer’s administrator.</p>
        </>}
      </section></div>}
    </div>}
  </div>;
}
