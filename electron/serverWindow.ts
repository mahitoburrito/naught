import { app, BrowserWindow, session, shell } from "electron";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { safeWebNavigationUrl } from "./externalNavigation";

// "Connect to a Server…": Pane from a computer that stays on, in its own
// window. The window is an ordinary sandboxed web page: no preload, so no
// electronAPI, no Node, its own cookie jar, and it can only ever show the one
// forwarded address. Nothing from the server reaches the privileged window.
//
// The SSH forward and its reconnects live in bin/pane-link.cjs, shared with
// `pane-server connect`.
type LinkEvent = { state: "connecting" } | { state: "connected"; address: string } | { state: "lost"; retryMs: number };
type Link = { closed: Promise<string | undefined>; stop(): void };
const paneLink: {
  DEFAULT_PORT: number;
  portProblem(port: unknown): string;
  hostProblem(host: unknown): string;
  openLink(options: { host: string; port: number; quiet?: boolean; on?: (event: LinkEvent) => void }): Link;
} = require(join(__dirname, "..", "..", "..", "bin", "pane-link.cjs"));

// Kept apart from the Mac's own Pane: cookies ignore port numbers, so a shared
// jar would hand the local sign-in cookie to the server's page.
const PARTITION = "persist:pane-server";
// The connect form has no script and no bridge. It "submits" to an address
// that is never loaded; the main process reads the fields off the attempt.
const FORM_ACTION = "http://connect.pane.invalid/";

let serverWindow: BrowserWindow | null = null;
let link: Link | null = null;
let showing: "form" | "status" | "server" = "form";
let serverOrigin = "";
let serverHost = "";
let linkUp = false;
let retry: ReturnType<typeof setTimeout> | undefined;

const lastFile = () => join(app.getPath("userData"), "pane-server-link.json");
function lastServer(): { host: string; port: number } {
  try {
    if (existsSync(lastFile())) {
      const saved = JSON.parse(readFileSync(lastFile(), "utf8"));
      if (!paneLink.hostProblem(saved.host) && !paneLink.portProblem(saved.port)) return { host: saved.host, port: Number(saved.port) };
    }
  } catch { /* An unreadable file means an empty form. */ }
  return { host: "", port: paneLink.DEFAULT_PORT };
}

const text = (value: string) => value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
function page(body: string) {
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action ${FORM_ACTION}">
<title>Pane server</title>
<style>
  html { color-scheme: dark; background: #0a0a0a; color: #e8e8e8; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; }
  main { width: min(420px, 100vw - 48px); }
  h1 { font-size: 20px; font-weight: 600; margin: 0 0 8px; }
  p { margin: 0 0 16px; color: #a3a3a3; white-space: pre-wrap; }
  p.problem { color: #ffb4a8; }
  label { display: block; margin: 0 0 12px; color: #a3a3a3; }
  input { display: block; box-sizing: border-box; width: 100%; margin-top: 4px; padding: 8px 10px; border: 1px solid #333; border-radius: 8px; background: #151515; color: #fff; font: inherit; }
  input:focus-visible, button:focus-visible { outline: 2px solid #6ea8fe; outline-offset: 1px; }
  button { padding: 8px 16px; border: 0; border-radius: 8px; background: #fff; color: #000; font: inherit; font-weight: 600; }
  code { color: #e8e8e8; }
</style><main>${body}</main>`)}`;
}

function show(kind: "form" | "status", title: string, body: string) {
  if (!serverWindow || serverWindow.isDestroyed()) return;
  clearTimeout(retry);
  showing = kind;
  serverWindow.setTitle(title);
  void serverWindow.loadURL(page(body)).catch(() => { /* Replaced by a newer page. */ });
}

function showForm(problem = "", typed?: { host: string; port: string }) {
  const last = lastServer();
  const host = typed?.host ?? last.host, port = typed?.port ?? String(last.port);
  show("form", "Connect to a Server", `<form action="${FORM_ACTION}" method="get">
<h1>Connect to a server</h1>
<p>Open Pane from a computer that stays on. Agents there keep working while this one sleeps.</p>
${problem ? `<p class="problem" role="alert">${text(problem)}</p>` : ""}
<label>Server, the way you type it after <code>ssh</code>
<input name="host" value="${text(host)}" placeholder="me@my-server" required autofocus autocomplete="off" autocapitalize="off" spellcheck="false"></label>
<label>Port
<input name="port" value="${text(port)}" inputmode="numeric" required autocomplete="off"></label>
<button>Connect</button>
</form>`);
}

function showServer() {
  if (!serverWindow || serverWindow.isDestroyed()) return;
  clearTimeout(retry);
  showing = "server";
  void serverWindow.loadURL(serverOrigin).catch(() => { /* did-fail-load shows the message. */ });
}

function showLost() {
  // One steady message; the link keeps trying underneath.
  show("status", `Pane on ${serverHost}`, `<h1>Connection lost</h1>
<p>The agents on ${text(serverHost)} keep working. Pane is reconnecting by itself and will come back here.</p>`);
}

function connect(host: string, port: number) {
  link?.stop();
  linkUp = false;
  serverOrigin = `http://localhost:${port}`;
  serverHost = host;
  try { writeFileSync(lastFile(), JSON.stringify({ host, port })); } catch { /* Only the next form's starting values. */ }
  const current = link = paneLink.openLink({ host, port, quiet: true, on: event => {
    if (link !== current) return;
    if (event.state === "connecting") show("status", `Pane on ${host}`, `<h1>Connecting to ${text(host)}…</h1><p>Opening a private SSH link.</p>`);
    if (event.state === "connected") { linkUp = true; showServer(); }
    if (event.state === "lost") { linkUp = false; showLost(); }
  } });
  void current.closed.then(problem => {
    if (link !== current) return;
    link = null; linkUp = false;
    if (problem) showForm(problem, { host, port: String(port) });
  });
}

function submitted(url: string) {
  const fields = new URL(url).searchParams;
  const host = (fields.get("host") || "").trim(), port = (fields.get("port") || "").trim();
  // The same two checks `pane-server connect` makes, before ssh is ever started.
  const problem = paneLink.hostProblem(host) || paneLink.portProblem(port);
  if (problem) showForm(problem, { host, port });
  else connect(host, Number(port));
}

const insideServer = (url: string) => { try { return !!serverOrigin && new URL(url).origin === serverOrigin; } catch { return false; } };

/** Open (or bring forward) the window that shows Pane from a server. */
export function openServerWindow({ show: visible = true } = {}): BrowserWindow {
  if (serverWindow && !serverWindow.isDestroyed()) {
    if (serverWindow.isMinimized()) serverWindow.restore();
    serverWindow.focus();
    return serverWindow;
  }
  // Electron allows every permission unless told otherwise.
  session.fromPartition(PARTITION).setPermissionRequestHandler((_contents, permission, callback) => {
    callback(permission === "fullscreen" || permission === "clipboard-sanitized-write");
  });
  const window = serverWindow = new BrowserWindow({
    width: 1280, height: 860, minWidth: 700, minHeight: 500,
    show: visible,
    title: "Connect to a Server",
    backgroundColor: "#0a0a0a",
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, partition: PARTITION },
  });
  const contents = window.webContents;
  // The page may only move within the forwarded address. Other links open in
  // the normal browser; nothing else can replace what this window shows.
  const outside = (url: string) => { const safe = safeWebNavigationUrl(url); if (safe) void shell.openExternal(safe); };
  contents.on("will-navigate", (event, url) => {
    if (showing === "server" && insideServer(url)) return;
    event.preventDefault();
    if (showing === "form" && url.startsWith(FORM_ACTION)) submitted(url);
    else if (showing === "server") outside(url);
  });
  contents.on("will-redirect", (event, url) => { if (!(showing === "server" && insideServer(url))) event.preventDefault(); });
  contents.setWindowOpenHandler(({ url }) => { if (showing === "server") outside(url); return { action: "deny" }; });
  contents.on("will-attach-webview", event => event.preventDefault());
  // The title says which computer this is; the page cannot rename the window.
  window.on("page-title-updated", event => event.preventDefault());
  // A reload while the link is quietly dead shows the message, not a blank page.
  contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    if (!isMainFrame || showing !== "server" || code === -3 || !insideServer(url)) return;
    showLost();
    retry = setTimeout(() => { if (linkUp) showServer(); }, 2000);
  });
  window.on("closed", () => {
    clearTimeout(retry);
    link?.stop(); link = null; linkUp = false;
    if (serverWindow === window) serverWindow = null;
  });
  showForm();
  return window;
}

export function isServerWindow(window: BrowserWindow | null | undefined) { return !!window && window === serverWindow; }

/** Close the window and its SSH link. Safe to call when neither exists. */
export function closeServerWindow() {
  link?.stop(); link = null; linkUp = false;
  if (serverWindow && !serverWindow.isDestroyed()) serverWindow.destroy();
  serverWindow = null;
}
