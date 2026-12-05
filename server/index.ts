import { runPaneBrowser, validateBrowserAction } from "./services/paneBrowser";
import { workspaceFileRoutes } from "./services/workspaceFiles";
import { resizeAgentScreen } from "./services/agentChatControl";
import { submitSessionChat, drainSessionChat } from "./services/chatSubmission";
import { localChatBlocked } from "./services/localChatFence";
import { restoreLocalSourceFences } from "./services/localCodexSourceHost";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { createServer, IncomingMessage } from "http";
import { WebSocketServer, WebSocket } from "ws";
import { parse as parseUrl } from "url";
import { join } from "path";
import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync, chmodSync } from "fs";
import { homedir } from "os";
import { startMultiplayer, multiplayerLocalUrl } from "./multiplayer";
import { TERMINAL_WS_MAX_PAYLOAD_BYTES } from "./services/multiplayerTransport";
import { apiRoutes, recordSessionStatuses, restartSession } from "./routes/api";
import { agentChatRoutes } from "./routes/agentChats";
import { leaveHostSession } from "./services/hostSession";
import { workLogRoutes } from "./routes/workLog";
import { pruneRecordings } from "./services/sessionRecorder";
import { prbeRoutes } from "./routes/prbe";
import { probeResearchRoutes } from "./routes/probeResearch";
import {
  sessions,
  restoreSessions,
  isAgentInputPromptReady,
  scheduleSessionTitleGeneration,
  setServerPort,
} from "./services/sessionManager";
import { saveState } from "./services/persistence";
import { NativeFileSync } from "./services/nativeFileSync";
import { DesktopConnections } from "./services/desktopConnections";
import { agentPublishingAccount, publishFromDesktop } from "./services/desktopPublishing";
import { DesktopLocalSources, agentSourceAccount, restoreDesktopSourceFences } from "./services/desktopLocalSources";

const PREFERRED_PORT = Number(process.env.PORT) || 6968;
const QUIET = !!process.env.OPENUI_QUIET;
const log = QUIET ? (..._args: any[]) => {} : console.log.bind(console);

let boundPort = PREFERRED_PORT;

function loopbackHost(value: string | undefined, port: number): boolean {
  if (!value) return false;
  return value === `localhost:${port}` || value === `127.0.0.1:${port}`;
}

function trustedBrowserOrigin(value: string | undefined, port: number): boolean {
  if (!value) return true;
  try {
    const origin = new URL(value);
    if (origin.protocol !== "http:" && origin.protocol !== "https:") return false;
    if (origin.hostname !== "localhost" && origin.hostname !== "127.0.0.1") return false;
    const originPort = Number(origin.port || (origin.protocol === "https:" ? 443 : 80));
    const vitePort = Number(process.env.VITE_PORT || 5173);
    return originPort === port || originPort === vitePort;
  } catch {
    return false;
  }
}

// Hono app for HTTP routes
const app = new Hono();
app.use("*", async (c, next) => {
  if (!loopbackHost(c.req.header("host"), boundPort)) {
    return c.json({ error: "Invalid local Host header" }, 403);
  }
  if (!trustedBrowserOrigin(c.req.header("origin"), boundPort)) {
    return c.json({ error: "Untrusted browser origin" }, 403);
  }
  await next();
});
app.route("/api/workspace-files", workspaceFileRoutes);
app.get("/api/pane-browser", async c => {
  try {return c.json(await runPaneBrowser({action:"status"}));} catch(error) {return c.json({error:(error as Error).message},503);}
});
app.post("/api/pane-browser", async c => {
  try {
    const raw=await c.req.text();if(raw.length>80000) throw new Error("Browser request too large.");
    const input=validateBrowserAction(JSON.parse(raw));
    const session=input.sessionId?sessions.get(input.sessionId):undefined;
    if(input.sessionId && (!session || session.isRestored || session.pendingDelete)) throw new Error("This local agent session is not running.");
    input.label=session ? `${session.agentName}${session.customName ? ` · ${session.customName}` : ""}` : "Local control";
    return c.json(await runPaneBrowser(input));
  } catch(error) {return c.json({error:(error as Error).message},400);}
});

let multiplayerRuntime: ReturnType<typeof startMultiplayer> | undefined;
let nativeFileSync: NativeFileSync | undefined;
let desktopConnections: DesktopConnections | undefined;
let desktopSources: DesktopLocalSources | undefined;
export function configureDesktopSources(manager: DesktopLocalSources) { desktopSources = manager; }
export const desktopLocalSourceAccess = { terminal: (id: string) => { const session = sessions.get(id); return session && !session.pendingDelete && !session.isRestored && /codex|claude/.test(session.agentId) ? session.pty || undefined : undefined; }, drain: drainSessionChat };
export function desktopLocalSourceSessions() {
  return [...sessions].filter(([, session]) => !session.pendingDelete && !session.isRestored && /claude|codex/.test(session.agentId)).map(([sessionId, session]) => ({ sessionId, name: session.customName || session.agentName, agent: session.agentId.includes("claude") ? "claude" as const : "codex" as const, status: session.status }));
}
export function configureNativeFileSync(manager: NativeFileSync) { nativeFileSync = manager; }
export function configureDesktopConnections(manager: DesktopConnections) { desktopConnections = manager; }
app.get("/api/desktop-connections", c => c.json(desktopConnections?.snapshot() || { enabled: false, active: null, connections: [] }));
app.post("/api/desktop-connections/open", async c => {
  if (!desktopConnections) return c.json({ error: "Open the desktop app to connect" }, 503);
  try { const raw = await c.req.text(); if (raw.length > 4096) throw new Error("Invalid connection"); return c.json(desktopConnections.open(JSON.parse(raw))); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
app.post("/api/desktop-connections/select", async c => {
  if (!desktopConnections) return c.json({ error: "Open the desktop app to connect" }, 503);
  try { return c.json(desktopConnections.select((await c.req.json()).id)); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
app.delete("/api/desktop-connections/:id", c => {
  if (!desktopConnections) return c.json({ error: "Open the desktop app to connect" }, 503);
  try { return c.json(desktopConnections.remove(c.req.param("id"))); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
app.get("/api/file-sync", c => c.json({ enabled: !!nativeFileSync, notice: nativeFileSync?.notice || null, items: nativeFileSync?.items() || [] }));
app.post("/api/file-sync/keep", async c => {
  if (!nativeFileSync) return c.json({ error: "Open this item in the OpenUI desktop app" }, 503);
  try {
    const body = await c.req.text(); if (body.length > 4096) return c.json({ error: "Invalid shared item" }, 400);
    const input = JSON.parse(body);
    // Native notification/pairing keeps running after this quick acknowledgement.
    void nativeFileSync.keep(input).catch(() => {});
    return c.json({ accepted: true }, 202);
  } catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
app.post("/api/file-sync/publish", async c => {
  if (!nativeFileSync) return c.json({ error: "Open the OpenUI desktop app to share a local item" }, 503);
  try {
    const raw = await c.req.text(); if (raw.length > 32768) return c.json({ error: "Request too large" }, 413);
    const input = JSON.parse(raw);
    const account = agentPublishingAccount(input.origin, c.req.header("authorization") || "");
    return c.json(await publishFromDesktop(nativeFileSync, account, input));
  } catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
app.post("/api/local-session-share", async c => {
  try {
    const raw = await c.req.text(); if (raw.length > 32768) return c.json({ error: "Request too large" }, 413);
    const { origin, localId, ...input } = JSON.parse(raw);
    if (typeof localId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(localId) || origin !== desktopConnections?.active?.origin) return c.json({ error: "Use your selected OpenUI connection" }, 403);
    const authorization = c.req.header("authorization") || "";
    const account = agentSourceAccount(origin, authorization);
    if (desktopConnections?.active?.local && !desktopSources?.owns(localId)) {
      return fetch(`${origin}/api/multiplayer/local-sessions/${localId}/share`, { method: "POST", headers: { Origin: origin, Authorization: authorization, "Content-Type": "application/json" }, body: JSON.stringify(input), redirect: "error", signal: AbortSignal.timeout(60000) });
    }
    if (!desktopSources) return c.json({ error: "Open the desktop app to share a local chat" }, 503);
    const result = await desktopSources.share(localId, input, account);
    return c.json(result, result.needsLocalSetup ? 202 : 200);
  } catch (error) { return c.json({ error: (error as Error).message }, (error as any).status || 400); }
});
async function multiplayerPort() {
  const port = Number(process.env.OPENUI_MULTIPLAYER_PORT || 6978);
  try {
    const existing = await fetch(`http://localhost:${port}/api/multiplayer/status`, { signal: AbortSignal.timeout(500) });
    if (existing.ok) return port;
  } catch {}
  if (!multiplayerRuntime) multiplayerRuntime = startMultiplayer({ port, localPort: boundPort, nativeSync: nativeFileSync ? true : undefined, nativeRunners: true,
    localSource: desktopLocalSourceAccess,
  }).catch(error => { multiplayerRuntime = undefined; throw error; });
  return (await multiplayerRuntime).port;
}
/** A saved connection to this computer's own sharing service only works while
 *  that service is running, and after a restart nothing else starts it: every
 *  request is forwarded to the saved address, and the page waits for an answer
 *  before it asks to connect. Start it here, the first time it is needed. */
let localGatewayCheckedAt = 0;
async function ensureLocalGateway() {
  const active = desktopConnections?.active;
  if (!active?.local || Date.now() - localGatewayCheckedAt < 15000) return;
  const port = Number(process.env.OPENUI_MULTIPLAYER_PORT || 6978);
  try { if (Number(new URL(active.origin).port) !== port) return; } catch { return; }
  try { await multiplayerPort(); localGatewayCheckedAt = Date.now(); } catch { localGatewayCheckedAt = 0; }
}
/** Trusted native caller; never accepts a browser-supplied credential target. */
export async function localMultiplayerOrigin() { return `http://localhost:${await multiplayerPort()}`; }
app.post("/api/multiplayer/open", async (c) => {
  if (desktopConnections?.active) return c.json({ url: desktopConnections.active.origin + "/multiplayer" });
  try { return c.json({ url: multiplayerLocalUrl(await multiplayerPort()) }); }
  catch { return c.json({ error: "Could not open multiplayer. Check whether port 6978 is already in use." }, 500); }
});
app.post("/api/multiplayer/automation/local", async c => {
  const remote = desktopConnections?.active;
  const port = remote ? undefined : await multiplayerPort();
  const response = remote ? await desktopConnections!.forward("/api/multiplayer/automation", "POST", new Headers(c.req.raw.headers), await c.req.arrayBuffer()) : await fetch(`http://localhost:${port}/api/multiplayer/automation`, {
    method: "POST", headers: { Origin: `http://localhost:${port}`, Cookie: c.req.header("cookie") || "", "Content-Type": "application/json" }, body: await c.req.text(),
  });
  if (!response.ok) return response;
  const result: any = await response.json();
  const directory = process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), ".openui-multiplayer");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "tool-identity.json");
  writeFileSync(`${path}.tmp`, JSON.stringify({ origin: remote?.origin || `http://localhost:${port}`, ...(remote ? { desktopOrigin: `http://localhost:${boundPort}` } : {}), token: result.token, userId: result.userId }), { mode: 0o600 });
  chmodSync(`${path}.tmp`, 0o600); renameSync(`${path}.tmp`, path);
  return c.json({ installed: true, scopes: result.scopes, expiresAt: result.expiresAt });
});
app.all("/api/multiplayer/*", async c => {
  const method = c.req.method;
  const body = method === "GET" || method === "HEAD" ? undefined : await c.req.arrayBuffer();
  if (body && body.byteLength > (c.req.path.endsWith("/upload-image") ? 20 * 1024 * 1024 + 65536 : c.req.path.endsWith("/prompt") ? 65536 : 32768)) return c.json({ error: "Request too large" }, 413);
  await ensureLocalGateway();
  if (method === "POST" && /^\/api\/multiplayer\/local-sessions\//.test(c.req.path) && !desktopSources?.owns(c.req.path.split("/")[4]) && (!desktopConnections?.active || desktopConnections.active.local)) {
    const origin = desktopConnections?.active?.origin || await localMultiplayerOrigin();
    const status = await fetch(`${origin}/api/multiplayer/status`, { signal: AbortSignal.timeout(5000) }).then(r => r.json()).catch(() => null) as { protectedLocalSharing?: boolean } | null;
    if (!status?.protectedLocalSharing) return c.json({ error: "Open the updated host desktop to prepare this chat before sharing it." }, 409);
  }
  if (desktopConnections?.active) {
    try {
      const localShare = /^\/api\/multiplayer\/local-sessions\/([A-Za-z0-9_-]{1,160})\/share$/.exec(c.req.path);
      if (method === "POST" && localShare && (!desktopConnections.active.local || desktopSources?.owns(localShare[1])) && !c.req.header("authorization")) {
        if (!desktopSources) return c.json({ error: "Open the updated desktop to share a local chat" }, 503);
        const result = await desktopSources.share(localShare[1], JSON.parse(new TextDecoder().decode(body)));
        return c.json(result, result.needsLocalSetup ? 202 : 200);
      }
      if (method === "POST" && c.req.path === "/api/multiplayer/items/publish" && !c.req.header("authorization")) {
        if (!nativeFileSync) return c.json({ error: "Open the desktop app to share local files" }, 503);
        return c.json(await publishFromDesktop(nativeFileSync, desktopConnections.publishingAccount(), JSON.parse(new TextDecoder().decode(body))));
      }
      return await desktopConnections.forward(`${c.req.path}${new URL(c.req.url).search}`, method, new Headers(c.req.raw.headers), body);
    }
    catch (error) { localGatewayCheckedAt = 0; return c.json({ error: (error as Error).message || "OpenUI connection unavailable" }, 503); }
  }
  const port = await multiplayerPort();
  const headers = new Headers({ Origin: `http://localhost:${port}` });
  for (const key of ["cookie", "content-type", "authorization", "if-none-match"]) { const value = c.req.header(key); if (value) headers.set(key, value); }
  return fetch(`http://localhost:${port}${c.req.path}${new URL(c.req.url).search}`, { method, headers, body });
});

app.route("/api/agent-chats", agentChatRoutes);
app.route("/api/worklog", workLogRoutes);
app.route("/api", apiRoutes);
app.route("/api/prbe", prbeRoutes);
app.route("/api/probe-research", probeResearchRoutes);

// Serve static files from client/dist in standalone (non-Electron) mode
const CLIENT_DIST = join(__dirname, "..", "..", "..", "client", "dist");
if (existsSync(CLIENT_DIST)) {
  app.get("/*", (c) => {
    const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
    const filePath = join(CLIENT_DIST, reqPath);
    if (existsSync(filePath)) {
      const content = readFileSync(filePath);
      const ext = filePath.split(".").pop() || "";
      const mimeTypes: Record<string, string> = {
        html: "text/html",
        js: "application/javascript",
        css: "text/css",
        svg: "image/svg+xml",
        png: "image/png",
        ico: "image/x-icon",
        json: "application/json",
      };
      return new Response(content, {
        headers: { "Content-Type": mimeTypes[ext] || "application/octet-stream" },
      });
    }
    // SPA fallback — serve index.html for client-side routes
    const indexPath = join(CLIENT_DIST, "index.html");
    if (existsSync(indexPath)) {
      return new Response(readFileSync(indexPath), {
        headers: { "Content-Type": "text/html" },
      });
    }
    return c.notFound();
  });
}

// Try to listen on a port, resolve with the port number or reject
function tryListen(app: Hono, port: number): Promise<{ server: any; port: number }> {
  return new Promise((resolve, reject) => {
    const server = serve({
      fetch: app.fetch,
      port,
      hostname: "127.0.0.1",
    }, (info) => {
      resolve({ server, port: info.port });
    });

    const httpServer = (server as any).server || server;
    httpServer.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        httpServer.close();
        reject(err);
      } else {
        reject(err);
      }
    });
  });
}

// Start server, auto-resolving port conflicts
export async function startServer(): Promise<number> {
  // Before any agent or helper is started: do not pass on another agent
  // session's settings (see hostSession.ts).
  const left = leaveHostSession();
  if (left.length) log(`[server] Opened from inside another agent session; dropped ${left.length} of its settings`);
  restoreLocalSourceFences(join(process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), ".openui-multiplayer"), "local-sources"));
  restoreDesktopSourceFences(join(process.env.OPENUI_RUNNERS_DIR || join(homedir(), ".openui-runners"), "sources"));
  const wasRunning = await restoreSessions();
  // Only with chats loaded: an unreadable state file must not wipe history.
  if (sessions.size) pruneRecordings(sessions.keys());

  const MAX_ATTEMPTS = 10;
  let server: any;
  let actualPort: number = PREFERRED_PORT;

  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const port = PREFERRED_PORT + i;
    try {
      const result = await tryListen(app, port);
      server = result.server;
      actualPort = result.port;
      if (i > 0) {
        log(`[server] Port ${PREFERRED_PORT} was in use, using ${actualPort} instead`);
      }
      break;
    } catch (err: any) {
      if (err.code === "EADDRINUSE" && i < MAX_ATTEMPTS - 1) {
        continue;
      }
      throw err;
    }
  }

  setServerPort(actualPort);
  boundPort = actualPort;
  log(`[server] Running on http://localhost:${actualPort}`);
  log(`[server] Launch directory: ${process.env.LAUNCH_CWD || process.cwd()}`);

  // Like Rex: chats that were running when Pane closed come back by themselves,
  // in the same conversation. The saved flags are cleared before anything
  // starts, so a chat that takes Pane down is never tried twice.
  if (wasRunning.length) {
    saveState(sessions);
    wasRunning.forEach((sessionId, index) => setTimeout(() => {
      const result = restartSession(sessionId);
      log(result.error ? `[restore] Not resuming ${sessionId}: ${result.error}` : `[restore] Resumed ${sessionId}`);
    }, index * 250));
  }

  return new Promise((resolve) => {
    // Attach WebSocket server to the same HTTP server
    const httpServer = (server as any).server || server;
    const wss = new WebSocketServer({ noServer: true, maxPayload: TERMINAL_WS_MAX_PAYLOAD_BYTES });
    const multiplayerWss = new WebSocketServer({ noServer: true, maxPayload: TERMINAL_WS_MAX_PAYLOAD_BYTES, perMessageDeflate: false });
    let streamGeneration = 0;
    const closeMultiplayerStreams = () => { ++streamGeneration; for (const ws of multiplayerWss.clients) ws.close(1012, "OpenUI connection changed"); };
    desktopConnections?.on("change", closeMultiplayerStreams);
    desktopConnections?.on("credentials", closeMultiplayerStreams);
    httpServer.once("close", () => { desktopConnections?.off("change", closeMultiplayerStreams); desktopConnections?.off("credentials", closeMultiplayerStreams); });
    httpServer.on("upgrade", (req: IncomingMessage, socket: any, head: Buffer) => {
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/ws" && url.searchParams.get("multiplayer") === "1") {
        if (!loopbackHost(req.headers.host, actualPort) || !trustedBrowserOrigin(req.headers.origin, actualPort)) { socket.destroy(); return; }
        const generation = streamGeneration;
        const destination = ensureLocalGateway().then(() => desktopConnections?.active ? desktopConnections.websocket(req.url || "/ws") : multiplayerPort().then(port => ({ url: `ws://localhost:${port}${req.url}`, headers: { Origin: `http://localhost:${port}`, Cookie: req.headers.cookie || "" } })));
        void destination.then(target => {
          if (generation !== streamGeneration) { socket.destroy(); return; }
          multiplayerWss.handleUpgrade(req, socket, head, downstream => {
            const upstream = new WebSocket(target.url, { headers: target.headers, maxPayload: TERMINAL_WS_MAX_PAYLOAD_BYTES });
            downstream.on("message", (data, binary) => { if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary }); });
            upstream.on("message", (data, binary) => { if (downstream.readyState === WebSocket.OPEN) { if (downstream.bufferedAmount > 16 * 1024 * 1024) downstream.close(1013, "Slow client"); else downstream.send(data, { binary }); } });
            upstream.on("error", () => downstream.close(1011, "Multiplayer unavailable"));
            downstream.on("error", () => upstream.close());
            upstream.on("close", code => downstream.close([1000, 1008, 1011, 1012, 1013].includes(code) ? code : 1011));
            downstream.on("close", () => upstream.close());
          });
        }).catch(() => socket.destroy());
        return;
      }
      wss.handleUpgrade(req, socket, head, ws => wss.emit("connection", ws, req));
    });


    wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      const parsedUrl = parseUrl(req.url || "", true);
      const sessionId = parsedUrl.query.sessionId as string;

      if (!sessionId) {
        ws.close(1008, "Session ID required");
        return;
      }

      const session = sessions.get(sessionId);
      if (!session) {
        ws.close(1008, "Session not found");
        return;
      }

      log(`[ws] Connected to ${sessionId}`);
      session.clients.add(ws);

      // Send buffered output
      if (session.outputBuffer.length > 0 && !session.isRestored && session.pty) {
        const history = session.outputBuffer.join("");
        ws.send(JSON.stringify({ type: "output", data: history }));
      }
      // A stopped session sends no text: the pane shows its own offline card
      // with the button that starts it again.

      ws.send(JSON.stringify({
        type: "status",
        status: session.status,
        isRestored: session.isRestored,
      }));

      ws.on("message", (message: Buffer) => {
        try {
          const msg = JSON.parse(message.toString());
          switch (msg.type) {
            case "chat-input": {
              const requestId = typeof msg.requestId === "string" ? msg.requestId.slice(0, 100) : undefined;
              void submitSessionChat(sessionId, msg.data, msg.attachments).then(() => {
                if (ws.readyState === 1) ws.send(JSON.stringify({ type: "chat-input-accepted", requestId }));
              }).catch(error => {
                if (ws.readyState === 1) ws.send(JSON.stringify({ type: "chat-input-error", requestId, message: error.message }));
              });
              break;
            }
            case "input":
              if (localChatBlocked(sessionId)) { ws.send(JSON.stringify({ type: "chat-input-error", message: "This chat is moving. Continue when it reconnects." })); break; }
              if (session.pty) {
                session.pty.write(msg.data);
                session.lastInputTime = Date.now();

                // Keep auto-generated titles fresh from submitted terminal prompts.
                // Claude's UserPromptSubmit hook is better structured; this is the
                // fallback for agents or shells without that hook.
                if (session.firstInputBuffer === undefined) {
                  session.firstInputBuffer = "";
                }
                if (msg.data.includes("\r") || msg.data.includes("\n")) {
                  const remaining = msg.data.split(/[\r\n]/)[0];
                  session.firstInputBuffer += remaining;
                  const query = session.firstInputBuffer.trim();
                  if (query.length > 0) {
                    scheduleSessionTitleGeneration(sessionId, query);
                  }
                  session.firstInputBuffer = "";
                } else {
                  if (msg.data === "\x7f" || msg.data === "\b") {
                    session.firstInputBuffer = session.firstInputBuffer.slice(0, -1);
                  } else if (msg.data.length === 1 && msg.data.charCodeAt(0) >= 32) {
                    session.firstInputBuffer += msg.data;
                  } else if (msg.data.length > 1 && !msg.data.startsWith("\x1b")) {
                    session.firstInputBuffer += msg.data;
                  }
                }
              }
              break;
            case "resize":
              if (session.pty) {
                session.pty.resize(msg.cols, msg.rows);
                resizeAgentScreen(session, msg.cols, msg.rows);
              }
              break;
          }
        } catch (e) {
          // Probe Agent Error Log Trigger
          if (!QUIET) console.error("[PRBE_ERROR_vbFKwR] Error processing message:", e);
        }
      });

      ws.on("close", () => {
        session.clients.delete(ws);
        log(`[ws] Disconnected from ${sessionId}`);
      });
    });

    // Periodic state save — every 10s for crash resilience
    // Not while quitting: the agents are being stopped, and a save then would
    // forget which chats were running.
    let quitting = false;
    setInterval(() => {
      if (!quitting) saveState(sessions);
    }, 10000);

    // Keep the session recording moving while no window is polling.
    setInterval(recordSessionStatuses, 5000).unref();

    // Cleanup helper
    const emergencySave = () => {
      try {
        saveState(sessions);
      } catch (e) {
        console.error("[server] Emergency save failed:", e);
      }
    };

    // Cleanup on exit
    process.on("SIGINT", () => {
      log("[server] Saving state before exit...");
      emergencySave();
      quitting = true;
      for (const [, session] of sessions) {
        if (session.pty) session.pty.kill();
        if (session.stateTrackerPty) session.stateTrackerPty.kill();
      }
      // Only call process.exit when running standalone (not embedded in Electron).
      // When embedded, Electron manages the process lifecycle — calling process.exit()
      // here kills the process before electron-updater can install and relaunch.
      if (require.main === module) {
        process.exit(0);
      }
    });

    // Crash-resilient: save on SIGTERM, uncaughtException, unhandledRejection
    process.on("SIGTERM", () => {
      log("[server] SIGTERM received, saving state...");
      emergencySave();
      process.exit(0);
    });

    process.on("SIGHUP", () => {
      log("[server] SIGHUP received, saving state...");
      emergencySave();
    });

    process.on("uncaughtException", (err) => {
      console.error("[server] Uncaught exception, saving state:", err);
      emergencySave();
      process.exit(1);
    });

    process.on("unhandledRejection", (reason) => {
      console.error("[server] Unhandled rejection, saving state:", reason);
      emergencySave();
    });

    resolve(actualPort);
  });
}

// If run directly (not imported by Electron main)
if (require.main === module) {
  startServer();
}
