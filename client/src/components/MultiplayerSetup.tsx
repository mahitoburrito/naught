import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import type { MultiplayerCanvasSession as Session } from "./MultiplayerCanvas";
type Me = { user: { id: string }; preferences: { theme: "light" | "dark"; fontSize: number } };
const themes = {
  dark: { background: "#111416", foreground: "#d7deda", cursor: "#9ce2c1" },
  light: { background: "#fafbf9", foreground: "#26392e", cursor: "#277651" },
};

export function MultiplayerSetup({ session, me }: { session: Session; me: Me }) {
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

