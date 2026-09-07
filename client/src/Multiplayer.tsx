import { useEffect, useRef, useState, type FormEvent } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import "./multiplayer.css";
import { MultiplayerCanvas, multiplayerNodes, useMultiplayerUI, isMultiplayerNode, sessionArea, type MultiplayerCanvasSession, type CanvasArea } from "./components/MultiplayerCanvas";
import { useStore } from "./stores/useStore";

type User = { id: string; name: string; username: string; role: string; joined: boolean };
type Preferences = { theme: "dark" | "light"; fontSize: number; instructions: string; model: string };
type Session = MultiplayerCanvasSession;
type Me = { user: User; preferences: Preferences; publicOrigin: string; layout?: Record<string, { x: number; y: number }>; layoutAreas?: Record<string, CanvasArea> };
type SessionNotification = { id: string; sessionId: string; sessionName: string; senderName: string; kind: "shared" | "created"; message: string; createdAt: number; readAt?: number; area: CanvasArea };
const incomingLink = new URLSearchParams(location.hash.slice(1));
async function api(path: string, method = "GET", body?: unknown) {
  const res = await fetch(`/api/multiplayer${path}`, { method, headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || "Something went wrong"), { status: res.status });
  return data;
}
const themes = {
  dark: { background: "#111416", foreground: "#d7deda", cursor: "#9ce2c1" },
  light: { background: "#fafbf9", foreground: "#26392e", cursor: "#277651" },
};

function SessionTerminal({ session, me }: { session: Session; me: Me }) {
  const root = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal>();
  const socket = useRef<WebSocket>();
  const fitTerminal = useRef<() => void>();
  const controlling = useRef(false);
  const [controller, setController] = useState<{ userId: string | null; name: string | null; controlling?: boolean }>({ userId: null, name: null });
  const [status, setStatus] = useState("Connecting…");
  const [retry, setRetry] = useState(0);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    if (!root.current) return;
    controlling.current = false; setConnected(false); setStatus("Connecting…");
    const terminal = new Terminal({ fontSize: me.preferences.fontSize, fontFamily: '"SFMono-Regular", Consolas, monospace', theme: themes[me.preferences.theme], cursorBlink: true, scrollback: 4000, allowProposedApi: true });
    // A shared terminal cannot read/write the viewer's clipboard using OSC 52.
    const clipboard = terminal.parser.registerOscHandler(52, () => true);
    const fit = new FitAddon(); terminal.loadAddon(fit); terminal.open(root.current); fit.fit(); term.current = terminal;
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws?multiplayer=1&sessionId=${encodeURIComponent(session.id)}`);
    socket.current = ws;
    const send = (value: unknown) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(value)); };
    const resize = () => { fit.fit(); if (controlling.current) send({ type: "resize", cols: terminal.cols, rows: terminal.rows }); };
    fitTerminal.current = resize;
    const observer = new ResizeObserver(resize); observer.observe(root.current);
    const input = terminal.onData(data => { if (controlling.current) send({ type: "input", data }); });
    ws.onmessage = event => {
      const message = JSON.parse(event.data);
      if (message.type === "output") terminal.write(message.data);
      if (message.type === "ready") { setConnected(true); setStatus("Connected"); }
      if (message.type === "error") setStatus(message.message);
      if (message.type === "ended") { setConnected(false); setStatus("Terminal ended. Reconnect to open it again."); }
      if (message.type === "control") {
        setController(message); controlling.current = !!message.controlling;
        terminal.options.disableStdin = !controlling.current;
        if (controlling.current) { resize(); terminal.focus(); }
      }
    };
    ws.onclose = event => { controlling.current = false; setConnected(false); setStatus(event.code === 1008 ? "Access ended. Refresh your session list." : "Disconnected. Your workspace stays saved."); };
    ws.onerror = () => setStatus("Could not connect to the workspace.");
    return () => { ws.onclose = null; ws.close(); observer.disconnect(); input.dispose(); clipboard.dispose(); terminal.dispose(); term.current = undefined; fitTerminal.current = undefined; };
  }, [session.id, me.user.id, retry]);
  useEffect(() => { if (term.current) { term.current.options.theme = themes[me.preferences.theme]; term.current.options.fontSize = me.preferences.fontSize; fitTerminal.current?.(); } }, [me.preferences]);
  const send = (value: unknown) => { if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(value)); };
  return <div className="mp-terminal-wrap">
    <div className="mp-terminal-bar">
      <span>{connected ? controller.name ? `${controller.name} has control` : "Watching · nobody has control" : status}</span>
      <div className="mp-actions">
        {!connected && <button onClick={() => setRetry(retry + 1)}>Reconnect</button>}
        {connected && session.permission !== "view" && <button onClick={() => send({ type: controller.controlling ? "releaseControl" : "takeControl" })}>{controller.controlling ? "Release control" : "Take control"}</button>}
        {connected && controller.controlling && <button onClick={() => send({ type: "input", data: "\u0003" })}>Send Ctrl+C</button>}
      </div>
    </div>
    <div ref={root} className="mp-terminal" />
    <p className="mp-caption">Only this session’s files are here. Sign in to the agent here; your laptop’s login is never copied.</p>
  </div>;
}

export default function Multiplayer({ embedded = false }: { embedded?: boolean }) {
  const ui = useMultiplayerUI();
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => { if (!embedded) { document.documentElement.dataset.theme = me?.preferences.theme || "light"; document.documentElement.style.colorScheme = me?.preferences.theme || "light"; } }, [embedded, me?.preferences.theme]);
  const [loading, setLoading] = useState(true);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [link, setLink] = useState({ setup: incomingLink.get("setup"), invite: incomingLink.get("invite") });
  const [sessions, setSessions] = useState<Session[]>([]);
  const [members, setMembers] = useState<User[]>([]);
  const selectedId = ui.activeId;
  const setSelectedId = ui.select;
  const [panel, setPanel] = useState<"new" | "settings" | "share" | "team" | "tools" | "inbox" | null>(null);
  const [notifications, setNotifications] = useState<SessionNotification[]>([]);
  const [incoming, setIncoming] = useState<SessionNotification | null>(null);
  const seenNotifications = useRef(new Set<string>());
  const accountId = useRef<string | null>(null);
  accountId.current = me?.user.id || null;
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState("");
  const [toolToken, setToolToken] = useState("");
  const [toolScopes, setToolScopes] = useState<string[]>([]);
  const [health, setHealth] = useState<{ ready: boolean; error?: string } | null>(null);
  const selected = sessions.find(item => item.id === selectedId);
  async function refresh() {
    const userId = accountId.current;
    const [nextSessions, nextMembers, nextNotifications] = await Promise.all([api("/sessions"), api("/members"), api("/notifications")]);
    if (!userId || accountId.current !== userId) return;
    setSessions(nextSessions); setMembers(nextMembers);
    const activeId = useMultiplayerUI.getState().activeId;
    if (activeId && !nextSessions.some((item: Session) => item.id === activeId)) setSelectedId(null);
    setNotifications(nextNotifications);
    const fresh = (nextNotifications as SessionNotification[]).find(item => !item.readAt && !seenNotifications.current.has(item.id));
    for (const item of nextNotifications) seenNotifications.current.add(item.id);
    setIncoming(previous => fresh || (previous && nextNotifications.some((item: SessionNotification) => item.id === previous.id && !item.readAt) ? previous : null));
  }
  useEffect(() => {
    if (incomingLink.size) history.replaceState(null, "", location.pathname);
    Promise.all([api("/status").then(async data => {
      setNeedsSetup(data.needsSetup);
      if (embedded && data.needsSetup) {
        const response = await fetch("/api/multiplayer/open", { method: "POST" });
        if (response.ok) { const result = await response.json(); const hash = new URLSearchParams(new URL(result.url).hash.slice(1)); setLink({ setup: hash.get("setup"), invite: null }); }
      }
    }), api("/me").then(setMe).catch(() => {})]).catch(e => setError(e.message)).finally(() => setLoading(false));
  }, [embedded]);
  useEffect(() => { if (embedded && ui.open && me) { setPanel("team"); useMultiplayerUI.setState({ open: false }); } }, [embedded, ui.open, me]);
  useEffect(() => { if (ui.inboxOpen && me) { setPanel("inbox"); useMultiplayerUI.setState({ inboxOpen: false }); } }, [ui.inboxOpen, me]);
  useEffect(() => { useMultiplayerUI.setState({ unread: notifications.filter(item => !item.readAt).length }); }, [notifications]);
  useEffect(() => {
    useMultiplayerUI.setState({ name: me?.user.name || null, count: sessions.length });
    if (!embedded) return;
    const state = useStore.getState();
    const localNodes = state.nodes.filter(node => !isMultiplayerNode(node));
    const remoteNodes = me ? multiplayerNodes(sessions, state.nodes, me.layout, me.layoutAreas) : [];
    const previous = state.nodes.filter(isMultiplayerNode);
    if (JSON.stringify(previous) !== JSON.stringify(remoteNodes)) state.setNodes([...localNodes, ...remoteNodes]);
  }, [embedded, me, sessions]);
  useEffect(() => {
    seenNotifications.current.clear(); setNotifications([]); setIncoming(null);
    if (!me) return;
    void refresh().catch(e => setError(e.message));
    void api("/health").then(setHealth).catch(() => {});
    const timer = setInterval(() => { void refresh().catch(e => { if (e.status === 401) { setMe(null); setSessions([]); setSelectedId(null); setPanel(null); } }); }, 2500);
    return () => clearInterval(timer);
  }, [me?.user.id]);
  useEffect(() => {
    const id = incomingLink.get("session");
    const session = sessions.find(item => item.id === id);
    if (!session) return;
    incomingLink.delete("session"); setSelectedId(session.id); ui.navigate(sessionArea(session));
  }, [sessions]);
  useEffect(() => { if (panel === "tools" && me) void api("/automation").then(items => setToolScopes(items[0]?.scopes || [])).catch(e => setError(e.message)); }, [panel, me?.user.id]);
  useEffect(() => { if (panel === "team" && me) void api("/me").then(setMe).catch(e => setError(e.message)); }, [panel, me?.user.id]);
  async function action(fn: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await fn(); } catch (e: any) { setError(e.message); } finally { setBusy(false); }
  }
  function form(e: FormEvent<HTMLFormElement>) { e.preventDefault(); return Object.fromEntries(new FormData(e.currentTarget)); }
  async function openNotification(item: SessionNotification) {
    await api(`/notifications/${item.id}`, "PATCH");
    useStore.getState().setSidebarOpen(false); useStore.getState().setViewMode("canvas");
    setSelectedId(item.sessionId); ui.navigate(item.area); setPanel(null); setIncoming(null); await refresh();
  }
  const registration = !!(link.setup || link.invite);
  const title = link.setup ? "Set up your workspace" : link.invite ? "Join your workspace" : "Welcome back";
  return <div className={`mp ${embedded ? "mp-embedded" : ""} ${me?.preferences.theme === "light" ? "mp-light" : ""}`}>
    {!embedded && <header className="mp-header"><a href="/multiplayer" className="mp-logo">openui <span>multiplayer</span></a><span className="mp-private">Private by default</span>{me && <div className="mp-actions"><span>{me.user.name}</span><button onClick={() => setPanel("settings")}>My settings</button><button onClick={() => void action(async () => { await api("/logout", "POST"); setMe(null); setSessions([]); setSelectedId(null); setPanel(null); })}>Sign out</button></div>}</header>}
    {error && <div role="alert" className="mp-alert">{error}<button onClick={() => setError("")} aria-label="Dismiss error">×</button></div>}
    {notice && <div role="status" className="mp-notice">{notice}</div>}
    {me && incoming && <div className="mp-handoff-toast" role="status"><div><strong>{incoming.senderName} {incoming.kind === "created" ? "opened a session for you" : "sent you a session"}</strong><span>{incoming.sessionName}</span></div><button onClick={() => void action(() => openNotification(incoming))}>Open</button><button aria-label="Dismiss session alert" onClick={() => setIncoming(null)}>×</button></div>}
    {loading ? (!embedded && <div className="mp-empty">Opening workspace…</div>) : !me ? ((!embedded || ui.open) && <main className="mp-login">
      {embedded && <button className="mp-close" onClick={() => useMultiplayerUI.setState({ open: false })} aria-label="Close multiplayer">×</button>}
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
        <div className="mp-canvas-toolbar"><span>Your canvas · {sessions.length} visible sessions</span><div className="mp-actions"><button onClick={() => setPanel("team")}>People & tools</button><button className="mp-primary" onClick={() => setPanel("new")}>New session</button></div></div>
        <MultiplayerCanvas sessions={sessions} layout={me.layout || {}} layoutAreas={me.layoutAreas} />
        {!sessions.length && ui.area === "private" && <div className="mp-canvas-empty"><h2>No agents yet</h2><p>Create a private session for you or a teammate.</p><button className="mp-primary" onClick={() => setPanel("new")}>Create agent</button></div>}
      </div>}
      {selected && <main className="mp-session-pane"><div className="mp-workspace-title"><div><p className="mp-eyebrow">{sessionArea(selected) === "private" ? "Private · Only you" : selected.permission === "owner" ? "Shared by you" : `Shared by ${selected.ownerName}`}</p><h1>{selected.name}</h1></div><div className="mp-actions">{selected.permission === "owner" && <><button disabled={busy} onClick={() => void action(async () => { await api(`/sessions/${selected.id}`, "PATCH", { paused: !selected.paused }); await refresh(); })}>{selected.paused ? "Resume" : "Pause"}</button><button onClick={() => setPanel("share")}>Send / Share</button></>}<button onClick={() => setSelectedId(null)} aria-label="Close session">×</button></div></div>{selected.handoff && <details className="mp-handoff-note" open><summary>Task note</summary><p>{selected.handoff}</p></details>}<SessionTerminal key={selected.id} session={selected} me={me} /></main>}
      {panel && <div className={`mp-overlay ${panel === "share" ? "mp-send-overlay" : ""}`} onClick={() => setPanel(null)}><section role="dialog" aria-modal="true" aria-label={panel === "inbox" ? "Shared inbox" : panel === "tools" ? "Agent tools" : panel === "settings" ? "My settings" : panel === "share" ? "Share session" : panel === "team" ? "People and invites" : "New session"} className={`mp-dialog ${panel === "share" ? "mp-share-dialog" : ""}`} onClick={e => e.stopPropagation()}><button className="mp-close" onClick={() => setPanel(null)} aria-label="Close dialog">×</button>
        {panel === "inbox" && <><p className="mp-eyebrow">Sent to you</p><h2>Shared inbox</h2><p>A session appears here when someone sends it to you.</p>{notifications.map(item => <button className="mp-inbox-item" key={item.id} onClick={() => void action(() => openNotification(item))}><strong>{!item.readAt && <i aria-label="Unread" />}{item.sessionName}</strong><span>{item.senderName} · {item.kind === "created" ? "Opened for you · Private" : "Shared with you"}</span>{item.message && <p>{item.message}</p>}</button>)}{!notifications.length && <p className="mp-caption">Nothing sent yet. Other people’s private sessions stay hidden.</p>}</>}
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
        {panel === "share" && selected?.permission === "owner" && <>
          <h2>Send session</h2><p className="mp-share-title">{selected.name}</p>
          {members.length > 1 ? <form className="mp-send-form" onSubmit={e => { const values = form(e); void action(async () => { const result = await api(`/sessions/${selected.id}/send`, "POST", values); await refresh(); ui.navigate("shared"); setPanel(null); setNotice(`Sent to ${result.recipientName}.`); }); }}>
            <div className="mp-send-recipient"><span>To</span><select name="userId" aria-label="Send to">{members.filter(user => user.id !== me.user.id).map(user => <option key={user.id} value={user.id}>{user.name}</option>)}</select><select name="permission" aria-label="Access" defaultValue="view"><option value="view">Can watch</option><option value="control">Can control</option></select></div>
            <textarea name="message" aria-label="Optional note" maxLength={8000} rows={2} placeholder="Add a note…" />
            <div className="mp-send-footer"><span>Only this session.<br />They’ll get an OpenUI alert.</span><button className="mp-primary" disabled={busy}>{busy ? "Sending…" : "Send"}</button></div>
          </form> : <button className="mp-primary" onClick={() => setPanel("team")}>Invite someone</button>}
          <details className="mp-access-details"><summary>Manage access</summary>
            <p className="mp-caption">Watch shows this session’s history. Control also allows its terminal and files.</p>
            {members.filter(user => user.id !== me.user.id).map(user => <div key={user.id} className="mp-member"><span>{user.name}</span><select aria-label={`Access for ${user.name}`} value={selected.sharedWith?.[user.id] || "private"} disabled={busy} onChange={e => { const permission = e.target.value; void action(async () => { await api(`/sessions/${selected.id}/shares/${user.id}`, permission === "private" ? "DELETE" : "PUT", permission === "private" ? undefined : { permission }); await refresh(); }); }}><option value="private">No access</option><option value="view">Watch</option><option value="control">Control</option></select></div>)}
            <p className="mp-caption">Removing access disconnects them. Anything already copied stays with them.</p>
            <button className="mp-danger" disabled={busy} onClick={() => { if (confirm("Delete this session and all files and logins inside it?")) void action(async () => { await api(`/sessions/${selected.id}`, "DELETE"); setSelectedId(null); setPanel(null); await refresh(); }); }}>Delete session</button>
          </details>
        </>}
        {panel === "tools" && <><p className="mp-eyebrow">You set the limits</p><h2>Agent tools</h2><p>{toolScopes.length ? "Agent access is on." : "Agent access is off."} Your agents can only see the sessions your account can see.</p>
          <form key={toolScopes.join(",")} onSubmit={e => { e.preventDefault(); const values = new FormData(e.currentTarget); const scopes = values.getAll("scope"); void action(async () => {
            const result = await api(embedded ? "/automation/local" : "/automation", "POST", { scopes });
            setToolScopes(result.scopes); setToolToken(result.token || ""); setNotice(result.installed ? "Agent tools enabled on this computer. Your key expires in seven days." : "Agent key created. Save it on your own computer.");
          }); }}>
            <p className="mp-caption">Reading your visible sessions and people is included.</p>
            {[["create", "Open sessions for me or a teammate"], ["share", "Send my sessions, notify teammates and remove access"], ["control", "Send input when nobody has control"], ["manage", "Rename, pause, resume and delete my sessions"], ["settings", "Change my settings and card positions"]].map(([scope, label]) => <label key={scope} style={{ flexDirection: "row", alignItems: "center" }}><input type="checkbox" name="scope" value={scope} defaultChecked={toolScopes.includes(scope)} style={{ width: "auto" }} />{label}</label>)}
            <button className="mp-primary" disabled={busy}>Enable chosen tools</button>
          </form>
          {!!toolScopes.length && <button className="mp-danger" style={{ marginTop: 16 }} disabled={busy} onClick={() => void action(async () => { await api("/automation", "DELETE"); setToolScopes([]); setToolToken(""); setNotice("Agent access is off. Old keys no longer work."); })}>Turn off agent access</button>}
          {toolToken && <label style={{ marginTop: 16 }}>Save this identity on your own computer<textarea readOnly rows={4} value={JSON.stringify({ origin: location.origin, token: toolToken }, null, 2)} onFocus={e => e.target.select()} /></label>}
          <p className="mp-caption">Keep the tool key on your own computer. Never put it in a shared session: it carries the actions you allow here.</p>
          <p className="mp-caption">Example: “send this to Mahit” shares this session in OpenUI and adds an inbox alert. For a local session, enable Open and Send: only a task note enters a fresh shared workspace.</p>
        </>}
        {panel === "team" && <><p className="mp-eyebrow">Your people</p><h2>People & shared sessions</h2><button style={{ marginTop: 16 }} onClick={() => setPanel("inbox")}>Shared inbox{ui.unread ? ` · ${ui.unread} new` : ""}</button><div className="mp-actions" style={{ marginTop: 16 }}><button className="mp-primary" onClick={() => setPanel("new")}>New session</button><button onClick={() => setPanel("settings")}>My settings</button><button onClick={() => setPanel("tools")}>Agent tools</button></div>{members.map(user => <div className="mp-member" key={user.id}><span>{user.name}<small>{user.joined ? user.username : "Invite pending"}</small></span>{me.user.role === "owner" && user.id !== me.user.id && <button className="mp-danger" disabled={busy} onClick={() => { if (confirm(`Remove ${user.name} from this workspace? Their access will end.`)) void action(async () => { await api(`/members/${user.id}`, "DELETE"); await refresh(); }); }}>Remove</button>}</div>)}
          {me.user.role === "owner" && <><form onSubmit={e => { const values = form(e); void action(async () => { const result = await api("/invites", "POST", values); setInvite(result.url); await refresh(); }); }}><label>Invite someone<input name="name" placeholder="Mahit" required maxLength={80} /></label><button disabled={busy}>Create invite link</button></form>{invite && <label>Send this link · valid for 24 hours<input readOnly value={invite} onFocus={e => e.target.select()} /><button onClick={() => void navigator.clipboard.writeText(invite).then(() => setNotice("Invite link copied.")).catch(() => setNotice("Select and copy the link above."))}>Copy link</button></label>}
          <div className="mp-connection"><h3>Join from another computer</h3><p className="mp-caption">Open a temporary link, then create an invite above. Only people with a login can enter. Keep OpenUI open while you work together.</p>
            {me.publicOrigin && <label>Workspace link<input readOnly value={`${me.publicOrigin}/multiplayer`} onFocus={e => e.target.select()} /></label>}
            {me.publicOrigin.endsWith(".trycloudflare.com") ? <button disabled={busy} onClick={() => void action(async () => { await api("/connection", "DELETE"); setMe({ ...me, publicOrigin: "" }); setInvite(""); setNotice("The join link is closed."); })}>Close join link</button> : <button disabled={busy} onClick={() => void action(async () => { const result = await api("/connection", "POST"); setMe({ ...me, publicOrigin: result.origin }); setInvite(""); setNotice("Join link opened. Create an invite for your teammate."); })}>{busy ? "One moment…" : "Open join link"}</button>}
            <p className="mp-caption">A new link gets a new address. Cloudflare carries the connection.</p>
            <details><summary>Use a fixed address</summary><form onSubmit={e => { const values = form(e); void action(async () => { await api("/connection", "PUT", values); setMe({ ...me, publicOrigin: String(values.origin) }); setInvite(""); setNotice("Workspace address saved. Create a fresh invite link to use it."); }); }}><label>Shared HTTPS address<input name="origin" key={me.publicOrigin} defaultValue={me.publicOrigin} placeholder="https://your-workspace.example.com" /></label><p className="mp-caption">Connect your HTTPS proxy to the multiplayer service. Localhost links work only on this computer.</p><button disabled={busy}>Save address</button></form></details>
          </div></>}
          <button disabled={busy} onClick={() => void action(async () => { await api("/logout", "POST"); setMe(null); setSessions([]); setSelectedId(null); setPanel(null); setToolToken(""); })}>Sign out</button><p className="mp-caption">The computer running this workspace can inspect its containers. Account privacy does not hide data from that computer’s administrator.</p>
        </>}
      </section></div>}
    </div>}
  </div>;
}
