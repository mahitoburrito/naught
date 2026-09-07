import { resolveChatImages, withImagePaths } from "./services/chatAttachments";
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
import { apiRoutes } from "./routes/api";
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
let multiplayerRuntime: ReturnType<typeof startMultiplayer> | undefined;
async function multiplayerPort() {
  const port = Number(process.env.OPENUI_MULTIPLAYER_PORT || 6978);
  try {
    const existing = await fetch(`http://localhost:${port}/api/multiplayer/status`, { signal: AbortSignal.timeout(500) });
    if (existing.ok) return port;
  } catch {}
  if (!multiplayerRuntime) multiplayerRuntime = startMultiplayer({ port }).catch(error => { multiplayerRuntime = undefined; throw error; });
  return (await multiplayerRuntime).port;
}
app.post("/api/multiplayer/open", async (c) => {
  try { return c.json({ url: multiplayerLocalUrl(await multiplayerPort()) }); }
  catch { return c.json({ error: "Could not open multiplayer. Check whether port 6978 is already in use." }, 500); }
});
app.post("/api/multiplayer/automation/local", async c => {
  const port = await multiplayerPort();
  const response = await fetch(`http://localhost:${port}/api/multiplayer/automation`, {
    method: "POST", headers: { Origin: `http://localhost:${port}`, Cookie: c.req.header("cookie") || "", "Content-Type": "application/json" }, body: await c.req.text(),
  });
  if (!response.ok) return response;
  const result: any = await response.json();
  const directory = process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), ".openui-multiplayer");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "tool-identity.json");
  writeFileSync(`${path}.tmp`, JSON.stringify({ origin: `http://localhost:${port}`, token: result.token, userId: result.userId }), { mode: 0o600 });
  chmodSync(`${path}.tmp`, 0o600); renameSync(`${path}.tmp`, path);
  return c.json({ installed: true, scopes: result.scopes, expiresAt: result.expiresAt });
});
app.all("/api/multiplayer/*", async c => {
  const port = await multiplayerPort();
  const method = c.req.method;
  const headers = new Headers({ Origin: `http://localhost:${port}` });
  for (const key of ["cookie", "content-type", "authorization"]) { const value = c.req.header(key); if (value) headers.set(key, value); }
  const body = method === "GET" || method === "HEAD" ? undefined : await c.req.arrayBuffer();
  if (body && body.byteLength > 32768) return c.json({ error: "Request too large" }, 413);
  return fetch(`http://localhost:${port}${c.req.path}`, { method, headers, body });
});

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
  await restoreSessions();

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

  return new Promise((resolve) => {
    // Attach WebSocket server to the same HTTP server
    const httpServer = (server as any).server || server;
    const wss = new WebSocketServer({ noServer: true, maxPayload: TERMINAL_WS_MAX_PAYLOAD_BYTES });
    const multiplayerWss = new WebSocketServer({ noServer: true, maxPayload: TERMINAL_WS_MAX_PAYLOAD_BYTES, perMessageDeflate: false });
    httpServer.on("upgrade", (req: IncomingMessage, socket: any, head: Buffer) => {
      const url = new URL(req.url || "/", "http://localhost");
      if (url.pathname === "/ws" && url.searchParams.get("multiplayer") === "1") {
        if (!loopbackHost(req.headers.host, actualPort) || !trustedBrowserOrigin(req.headers.origin, actualPort)) { socket.destroy(); return; }
        void multiplayerPort().then(port => {
          multiplayerWss.handleUpgrade(req, socket, head, downstream => {
            const upstream = new WebSocket(`ws://localhost:${port}${req.url}`, { headers: { Origin: `http://localhost:${port}`, Cookie: req.headers.cookie || "" }, maxPayload: TERMINAL_WS_MAX_PAYLOAD_BYTES });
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

      // Send buffered output or restoration message
      if (session.outputBuffer.length > 0 && !session.isRestored && session.pty) {
        const history = session.outputBuffer.join("");
        ws.send(JSON.stringify({ type: "output", data: history }));
      } else if (session.isRestored || !session.pty) {
        ws.send(JSON.stringify({
          type: "output",
          data: "\x1b[38;5;245mSession was disconnected.\r\nClick \"Spawn Fresh\" to start a new session.\x1b[0m\r\n"
        }));
      }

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
              const text = typeof msg.data === "string"
                ? msg.data.replace(/\r\n?/g, "\n").replace(/\0/g, "").trim()
                : "";
              const agentId = session.agentId.toLowerCase();
              const transcriptReady = agentId.includes("codex")
                ? Boolean(session.codexSessionId)
                : agentId.includes("claude")
                  ? Boolean(session.claudeSessionId)
                  : true;
              // A brand-new agent does not always create its transcript until
              // the first prompt is submitted. Once the PTY has gone idle, its
              // input prompt is ready even when there is no transcript yet.
              const promptReady = transcriptReady || isAgentInputPromptReady(session);

              if (!text || text.length > 12_000 || !session.pty || !promptReady) {
                ws.send(JSON.stringify({
                  type: "chat-input-error",
                  requestId,
                  message: text.length > 12_000 ? "Message exceeds 12,000 characters" : !promptReady ? "Agent is still starting" : "Session is unavailable",
                }));
                break;
              }

              const targetPty = session.pty;
              let paths: string[];
              try { paths = resolveChatImages(sessionId, msg.attachments); }
              catch (error) {
                ws.send(JSON.stringify({ type: "chat-input-error", requestId, message: error instanceof Error ? error.message : "Image is unavailable" }));
                break;
              }
              const prompt = withImagePaths(text, paths);
              const terminalText = `\x1b[200~${prompt.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")}\x1b[201~`;
              try {
                targetPty.write(terminalText);
              } catch {
                ws.send(JSON.stringify({ type: "chat-input-error", requestId, message: "Could not send to the terminal" }));
                break;
              }
              session.lastInputTime = Date.now();

              // Keep Return separate from the text. Sending both in one PTY
              // packet makes Codex and Claude treat the message as a paste with
              // a trailing newline instead of a submitted prompt.
              setTimeout(() => {
                try {
                  if (session.pty !== targetPty) throw new Error("Session ended before submission");
                  targetPty.write("\r");
                  if (ws.readyState === 1) ws.send(JSON.stringify({ type: "chat-input-accepted", requestId }));
                  scheduleSessionTitleGeneration(sessionId, text);
                } catch {
                  if (ws.readyState === 1) ws.send(JSON.stringify({ type: "chat-input-error", requestId, message: "Submission failed. Check Terminal before retrying." }));
                }
              }, 80);
              break;
            }
            case "input":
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
    setInterval(() => {
      saveState(sessions);
    }, 10000);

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
