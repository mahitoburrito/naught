import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { serve } from "@hono/node-server";
import { createHash, randomUUID } from "crypto";
import { existsSync, readFileSync, statSync } from "fs";
import { homedir } from "os";
import { extname, join, resolve, sep } from "path";
import { WebSocketServer, WebSocket } from "ws";
import { MultiplayerStore, MultiplayerError, publicUser, textField, LOGIN_LIFETIME, type MultiplayerUser, type AutomationScope } from "./services/multiplayerStore";
import { MultiplayerSandbox } from "./services/multiplayerSandbox";
import { parseTerminalClientMessage, sendTerminalMessage, TerminalInputRateLimiter } from "./services/multiplayerTransport";
import { terminalOutputToPlainText } from "./services/multiplayerReplay";
import { MultiplayerTunnel, type MultiplayerTunnelOptions } from "./services/multiplayerTunnel";
import { normalizeGoal } from "./services/chatGoal";
import { LocalSessionChat, type LocalChatBridge } from "./services/localSessionChat";
import { IMAGE_MAX_BYTES } from "./services/chatAttachments";
import { SharedItems } from "./services/sharedItems";
import { sharedItemRoutes } from "./routes/sharedItems";
import { MultiplayerDevices } from "./services/multiplayerDevices";
import { NativeFilePublisher, type NativeSyncOptions } from "./services/nativeFileSync";
import { SessionRunnerCoordinator, type SessionRunnerHost } from "./services/sessionRunnerCoordinator";
import { RunnerDevices } from "./services/runnerDevices";
import { CodexRunnerHost } from "./services/codexRunnerHost";
import { RunnerTransportHub, RUNNER_SOCKET_PATH, runnerHostId } from "./services/runnerTransport";
import { LocalCodexSourceHost, LOCAL_SOURCE_HOST, type LocalSourceAccess } from "./services/localCodexSourceHost";

const COOKIE = "openui_multiplayer";
export function multiplayerLocalUrl(port: number) {
  const directory = process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), ".openui-multiplayer");
  const file = join(directory, "accounts.json");
  const setup = join(directory, "setup-key");
  const needsSetup = !existsSync(file) || !JSON.parse(readFileSync(file, "utf8")).users.length;
  return `http://localhost:${port}/multiplayer${needsSetup && existsSync(setup) ? `#setup=${encodeURIComponent(readFileSync(setup, "utf8").trim())}` : ""}`;
}
type Client = { userId: string; sessionId: string; token: string; chat?: boolean; updates?: boolean; version?: string; alive?: boolean };
type Env = { Variables: { user: MultiplayerUser; authenticated: () => boolean } };
export async function startMultiplayer(options: { port?: number; directory?: string; sandbox?: MultiplayerSandbox; clientDist?: string; localPort?: number; localChat?: LocalChatBridge; localSource?: LocalSourceAccess; nativeSync?: true | NativeSyncOptions; nativeRunners?: boolean; runnerHosts?: SessionRunnerHost[]; tunnel?: MultiplayerTunnelOptions } = {}) {
  const store = new MultiplayerStore(options.directory || process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), ".openui-multiplayer"));
  const items = new SharedItems(store);
  const devices = new MultiplayerDevices(store);
  const sandbox = options.sandbox || new MultiplayerSandbox();
  const runners = new SessionRunnerCoordinator(store, options.runnerHosts);
  let gatewayRegistered = !!options.runnerHosts?.some(host => host.id === "gateway");
  function ensureGatewayRunner() {
    if (!options.nativeRunners || gatewayRegistered) return;
    const owner = store.state.users.find(user => user.role === "owner");
    if (!owner) return;
    // Existing isolated chats can leave the gateway. Receiving always uses a
    // personal desktop, which owns its native folder choice and local login.
    const host = new CodexRunnerHost({ id: "gateway", name: `${owner.name}'s computer`, userId: owner.id, directory: join(store.directory, "gateway-runners"), sandbox,
      prepareWorkspace: async () => { throw new MultiplayerError("Choose your personal desktop to run this chat", 409); } });
    runners.register(Object.assign(host, { receiving: false })); gatewayRegistered = true;
  }
  ensureGatewayRunner();
  const runnerDevices = new RunnerDevices(store);
  const runnerTransport = new RunnerTransportHub(runnerDevices, runners);
  const localChat = options.localChat || new LocalSessionChat(options.localPort || Number(process.env.OPENUI_LOCAL_PORT || 6968));
  let sourceRegistered = false;
  function ensureLocalSource() {
    if (sourceRegistered || !options.localSource) return;
    const owner = store.state.users.find(user => user.role === "owner");
    if (!owner) return;
    runners.register(new LocalCodexSourceHost({ store, userId: owner.id, name: `${owner.name}'s original chat`, chat: localChat, access: options.localSource }));
    sourceRegistered = true;
  }
  ensureLocalSource();
  const clientDist = options.clientDist || resolve(__dirname, "../../../client/dist");
  const app = new Hono<Env>();
  let port = options.port ?? Number(process.env.OPENUI_MULTIPLAYER_PORT || 6978);
  let publisher: NativeFilePublisher | undefined;
  if (options.nativeSync) items.localSync = id => ({ origin: store.state.publicOrigin || `http://localhost:${port}`, scheme: process.env.OPENUI_LINK_SCHEME || "openui", state: publisher?.status(id) || "preparing" });
  const clients = new Map<WebSocket, Client>();
  // Only invalidate data this account can read. A private session changing must
  // not even ring another account's update stream.
  function accountVersion(user: MultiplayerUser) {
    const sessions = Object.entries(store.state.grants).filter(([id]) => store.canAccess(user, id)).map(([id, grant]) => ({
      id, name: grant.name, agent: grant.agent, ownerId: grant.userId, paused: !!grant.paused, area: store.area(id),
      permission: grant.userId === user.id ? "owner" : grant.sharedWith[user.id],
      sharedWith: grant.userId === user.id ? grant.sharedWith : undefined,
      pendingShares: grant.userId === user.id ? grant.pendingShares : undefined,
      runner: runners.summary(id),
    }));
    return createHash("sha256").update(JSON.stringify({ sessions, items: items.list(user), notifications: store.notifications(user),
      members: store.state.users.filter(member => !member.disabled).map(publicUser) })).digest("hex");
  }
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleAccountUpdate() {
    if (updateTimer) return;
    updateTimer = setTimeout(() => {
      updateTimer = undefined;
      for (const [ws, client] of clients) {
        if (!client.updates) continue;
        const user = store.authenticate(client.token);
        if (!user) { ws.close(1008, "Access removed"); continue; }
        const version = accountVersion(user);
        if (client.version !== version) {
          client.version = version;
          sendTerminalMessage(ws, { type: "workspace-updated" });
        }
      }
    }, 40);
    updateTimer.unref();
  }
  const unsubscribe = store.subscribe(scheduleAccountUpdate);
  const unsubscribeRunnerKeys = store.subscribe(() => runnerTransport.revalidate());
  const controllers = new Map<string, WebSocket>();
  const launching = new Set<string>();
  const attaching = new Map<string, Promise<void>>();
  let authRequests = 0;
  let authWindow = Date.now();
  const attempts = new Map<string, { count: number; until: number }>();
  // A quick link never survives its process. A manually configured origin does.
  if (store.state.publicOrigin?.endsWith(".trycloudflare.com")) { store.state.publicOrigin = undefined; store.save(); }
  const tunnel = new MultiplayerTunnel(() => port, origin => {
    store.state.publicOrigin = origin || undefined; store.save();
    for (const ws of clients.keys()) ws.close(1012, "Workspace address changed");
  }, { ...options.tunnel, directory: store.directory });
  const stopTunnel = () => { try { tunnel.close(); } catch {} };
  process.once("exit", stopTunnel);
  function originForHost(host: string | undefined) {
    if (host === `localhost:${port}` || host === `127.0.0.1:${port}`) return `http://${host}`;
    const origin = store.state.publicOrigin;
    return origin && host === new URL(origin).host ? origin : null;
  }
  function cookie(c: any, token: string) {
    setCookie(c, COOKIE, token, { httpOnly: true, secure: originForHost(c.req.header("host"))?.startsWith("https:"), sameSite: "Strict", path: "/", maxAge: LOGIN_LIFETIME / 1000 });
  }
  function controllerNotice(id: string) {
    const client = clients.get(controllers.get(id)!);
    const user = client ? store.user(client.userId) : undefined;
    for (const [ws, target] of clients) {
      if (target.sessionId !== id) continue;
      const viewer = store.authenticate(target.token);
      if (viewer && store.canAccess(viewer, id)) sendTerminalMessage(ws, { type: "control", userId: user?.id || null, name: user?.name || null, controlling: controllers.get(id) === ws });
    }
  }
  function broadcast(id: string, message: unknown) {
    for (const [ws, client] of clients) {
      if (client.sessionId !== id) continue;
      const user = store.authenticate(client.token);
      if (!user || !store.canAccess(user, id)) { ws.close(1008, "Access removed"); continue; }
      sendTerminalMessage(ws, client.chat ? { type: "chat-updated" } : message);
    }
  }
  function revokeInvalidClients() {
    for (const [ws, client] of clients) {
      const user = store.authenticate(client.token);
      if (!user || (!client.updates && (!store.canAccess(user, client.sessionId) || (!client.chat && !runners.terminalAllowed(client.sessionId))))) ws.close(1008, "Access removed");
      if (controllers.get(client.sessionId) === ws && (!user || !store.canControl(user, client.sessionId) || !runners.terminalAllowed(client.sessionId))) {
        controllers.delete(client.sessionId); controllerNotice(client.sessionId);
      }
    }
  }
  function owns(user: MultiplayerUser, id: string) {
    if (!store.canAccess(user, id) || store.state.grants[id].userId !== user.id) throw new MultiplayerError("Session not found", 404);
  }
  function owner(user: MultiplayerUser) { if (user.role !== "owner") throw new MultiplayerError("Only the workspace host can do that", 403); }
  function finishLocalShare(id: string) {
    const grant = store.state.grants[id];
    if (!grant || !grant.localSessionId && !grant.pendingShares || !runners.binding(id) || runners.localSource(id) || runners.summary(id)?.state !== "active") return;
    const sender = store.user(grant.userId);
    if (!sender || sender.disabled) return;
    // The coordinator reports active only after the receiving runner confirms
    // activation. Commit access and its notification together after that point.
    delete grant.localSessionId;
    delete grant.localMirror;
    for (const [userId, pending] of Object.entries(grant.pendingShares || {})) {
      const recipient = store.user(userId);
      if (!recipient || recipient.disabled || recipient.id === sender.id) continue;
      grant.sharedWith[userId] = "prompt";
      store.notify(userId, sender.id, id, "shared", pending.message);
    }
    delete grant.pendingShares; store.save();
  }
  runners.onChange = id => { finishLocalShare(id); scheduleAccountUpdate(); revokeInvalidClients(); broadcast(id, { type: "chat-updated" }); };
  for (const id of Object.keys(store.state.grants)) finishLocalShare(id);
  sandbox.onOutput = (id, data) => { if (runners.terminalAllowed(id)) broadcast(id, { type: "output", data }); };
  sandbox.onExit = id => { if (runners.terminalAllowed(id)) broadcast(id, { type: "ended" }); };
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const expected = originForHost(c.req.header("host"));
    if (!expected) return c.json({ error: "Unknown multiplayer address" }, 403);
    const origin = c.req.header("origin");
    const bearer = /^Bearer ([A-Za-z0-9_-]+)$/.exec(c.req.header("authorization") || "")?.[1];
    if ((origin && origin !== expected) || (!['GET', 'HEAD'].includes(c.req.method) && origin !== expected && !store.automation(bearer))) return c.json({ error: "Untrusted browser origin" }, 403);
    await next();
  });
  app.use("/api/*", (c, next) => bodyLimit({ maxSize: /^\/api\/multiplayer\/sessions\/mp-[a-f0-9-]{36}\/upload-image$/.test(c.req.path) ? IMAGE_MAX_BYTES + 65536 : c.req.path.endsWith("/prompt") ? 65536 : 32768, onError: c => c.json({ error: "Request too large" }, 413) })(c, next));
  app.onError((error, c) => {
    if (error instanceof MultiplayerError) return c.json({ error: error.message }, error.status);
    if (error instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
    console.error("[multiplayer] Request failed:", error.message);
    return c.json({ error: "The operation failed. Check the host’s multiplayer log." }, 500);
  });
  app.get("/api/multiplayer/status", c => c.json({ needsSetup: !store.state.users.length, desktopLinkScheme: process.env.OPENUI_LINK_SCHEME || "openui", protectedLocalSharing: !!options.localSource }));
  app.post("/api/multiplayer/:action{setup|accept|login}", async c => {
    const input = await c.req.json();
    if (!input || typeof input !== "object") throw new MultiplayerError("Invalid sign-in");
    if (Date.now() - authWindow > 300000) { authWindow = Date.now(); authRequests = 0; attempts.clear(); }
    if (++authRequests > 50) throw new MultiplayerError("Too many sign-in attempts. Try again in five minutes.", 429);
    const handle = String(input.username || "").slice(0, 40).toLowerCase();
    const attempt = attempts.get(handle) || { count: 0, until: Date.now() + 300000 };
    if (++attempt.count > 10 && attempt.until > Date.now()) throw new MultiplayerError("Too many attempts. Try again in five minutes.", 429);
    attempts.set(handle, attempt);
    const action = c.req.param("action");
    const result = action === "login" ? await store.login(input) : await store.register(input, action === "setup");
    attempts.delete(handle);
    cookie(c, result.token);
    return c.json({ user: publicUser(result.user), preferences: result.user.preferences });
  });
  // These two endpoints reveal no account or files. The desktop must hold the
  // verifier, and an already signed-in browser approves the matching request.
  app.post("/api/multiplayer/device-pairing", async c => c.json(devices.begin(await c.req.json()), 201));
  app.post("/api/multiplayer/device-pairing/:id/exchange", async c => c.json(devices.exchange(c.req.param("id"), (await c.req.json()).verifier)));
  app.use("/api/multiplayer/device-sync/*", async (c, next) => {
    const token = /^Bearer ([A-Za-z0-9_-]+)$/.exec(c.req.header("authorization") || "")?.[1];
    const device = devices.authenticate(token);
    if (!device) return c.json({ error: "Computer connection ended" }, 401);
    const suffix = c.req.path.slice("/api/multiplayer/device-sync".length);
    if (c.req.method === "GET" && suffix === "/plan") return c.json({ folders: devices.plan(device) });
    const item = /^\/items\/(item-[a-f0-9-]{36})$/.exec(suffix)?.[1];
    if (item && c.req.method === "POST") return c.json(devices.join(device, item));
    if (item && c.req.method === "DELETE") return c.json(devices.leave(device, item));
    return c.json({ error: "Not found" }, 404);
  });
  app.use("/api/*", async (c, next) => {
    const bearer = /^Bearer ([A-Za-z0-9_-]+)$/.exec(c.req.header("authorization") || "")?.[1];
    const automation = store.automation(bearer);
    const user = bearer ? automation?.user : store.authenticate(getCookie(c, COOKIE));
    if (!user) return c.json({ error: "Please sign in" }, 401);
    if (automation) {
      const path = c.req.path.replace("/api/multiplayer", "");
      let scope: AutomationScope | undefined;
      if (c.req.method === "GET" && ["/me", "/members", "/sessions", "/health", "/notifications", "/log"].includes(path)) scope = "read";
      if (c.req.method === "POST" && path === "/log") scope = "share";
      if (c.req.method === "GET" && (path === "/items" || /^\/items\/item-[a-f0-9-]{36}(\/(preview|content))?$/.test(path))) scope = "read";
      if (c.req.method === "POST" && (path === "/items/publish" || /^\/items\/item-[a-f0-9-]{36}\/send$/.test(path))) scope = "share";
      if (c.req.method === "DELETE" && /^\/items\/item-[a-f0-9-]{36}\/shares\/[a-f0-9-]{36}$/.test(path)) scope = "share";
      if (c.req.method === "DELETE" && /^\/items\/item-[a-f0-9-]{36}$/.test(path)) scope = "manage";
      if (c.req.method === "POST" && path === "/native-copy-intents") scope = "manage";
      if (c.req.method === "POST" && ["/native-publish-intents", "/items/register"].includes(path)) scope = "share";
      if (c.req.method === "POST" && path === "/sessions") scope = "create";
      if (c.req.method === "POST" && path === "/handoffs" && automation.record.scopes.includes("create")) scope = "share";
      if (c.req.method === "POST" && /^\/sessions\/mp-[a-f0-9-]{36}\/send$/.test(path)) scope = "share";
      if (c.req.method === "POST" && /^\/local-sessions\/[A-Za-z0-9_-]+\/share$/.test(path)) scope = "share";
      if (c.req.method === "POST" && ["/source-session-intents", "/source-sessions"].includes(path)) scope = "share";
      if (c.req.method === "GET" && /^\/sessions\/mp-[a-f0-9-]{36}\/messages$/.test(path)) scope = "read";
      if (c.req.method === "GET" && /^\/sessions\/mp-[a-f0-9-]{36}\/move$/.test(path)) scope = "read";
      if (c.req.method === "POST" && /^\/sessions\/mp-[a-f0-9-]{36}\/move(\/cancel)?$/.test(path) && automation.record.scopes.includes("create")) scope = "control";
      if (["PUT", "DELETE"].includes(c.req.method) && /^\/sessions\/mp-[a-f0-9-]{36}\/shares\/[a-f0-9-]{36}$/.test(path)) scope = "share";
      if (c.req.method === "POST" && /^\/sessions\/mp-[a-f0-9-]{36}\/(input|prompt)$/.test(path)) scope = "control";
      if (["PATCH", "DELETE"].includes(c.req.method) && /^\/sessions\/mp-[a-f0-9-]{36}$/.test(path)) scope = "manage";
      if (c.req.method === "PUT" && ["/preferences", "/layout"].includes(path)) scope = "settings";
      if (!scope || !automation.record.scopes.includes(scope)) return c.json({ error: "This agent action is switched off" }, 403);
    }
    const loginToken = getCookie(c, COOKIE);
    c.set("authenticated", () => (bearer ? store.automation(bearer)?.user : store.authenticate(loginToken))?.id === user.id);
    c.set("user", user); await next();
  });
  app.get("/api/multiplayer/me", c => {
    const user = c.get("user");
    return c.json({ user: publicUser(user), preferences: user.preferences, layout: user.layout || {}, layoutAreas: user.layoutAreas || {}, publicOrigin: store.state.publicOrigin || "", connection: tunnel.status() });
  });
  app.post("/api/multiplayer/runner-devices", async c => {
    const input = await c.req.json();
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    const device = runnerDevices.register(c.get("user"), input); runnerTransport.register(device);
    return c.json({ id: device.id, hostId: runnerHostId(device.id), userId: device.userId, expiresAt: device.expiresAt }, 201);
  });
  app.get("/api/multiplayer/runner-devices", c => c.json({ devices: runnerDevices.list(c.get("user")).map(device => ({ ...device, online: runnerTransport.online(device.id) })) }));
  app.delete("/api/multiplayer/runner-devices/:id", c => {
    runnerDevices.revoke(c.get("user"), c.req.param("id")); runnerTransport.revalidate(); return c.json({ ok: true });
  });
  app.post("/api/multiplayer/native-copy-intents", async c => {
    const id = (await c.req.json())?.id;
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (typeof id !== "string") throw new MultiplayerError("Choose a shared item");
    items.get(c.get("user"), id);
    const local = items.localSync?.(id);
    if (!local) throw new MultiplayerError("Local sync is not enabled on this host", 503);
    return c.json({ id, origin: local.origin });
  });
  app.post("/api/multiplayer/agent-native-copy-intents", async c => {
    const input = await c.req.json(), user = c.get("user");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (!Object.values(store.state.automation || {}).some(record => record.userId === user.id && record.expiresAt > Date.now() && record.scopes.includes("manage"))) throw new MultiplayerError("Keeping local files is off in Agent tools", 403);
    const deadline = input?.agentDeadline;
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now() || deadline > Date.now() + 120000) throw new MultiplayerError("This local-copy request expired. Check your local items before retrying.", 409);
    const item = items.get(user, input.id);
    if (!items.localSync?.(input.id)) throw new MultiplayerError("Local sync is not enabled on this host", 503);
    return c.json({ id: input.id, name: item.name, kind: item.kind });
  });
  function agentShare(user: MultiplayerUser, deadline?: unknown, required = false) {
    if (!Object.values(store.state.automation || {}).some(record => record.userId === user.id && record.expiresAt > Date.now() && record.scopes.includes("share"))) throw new MultiplayerError("Sharing is off in Agent tools", 403);
    if ((required || deadline !== undefined) && (typeof deadline !== "number" || !Number.isSafeInteger(deadline) || deadline <= Date.now() || deadline > Date.now() + 120000)) throw new MultiplayerError("This sharing request expired. Check Shared before trying again.", 409);
  }
  for (const route of ["/api/multiplayer/native-publish-intents", "/api/multiplayer/agent-native-publish-intents"]) app.post(route, async c => {
    const input = await c.req.json(), user = c.get("user");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (!options.nativeSync) throw new MultiplayerError("File sync is not enabled on this host", 503);
    if (!input || !["file", "folder"].includes(input.kind)) throw new MultiplayerError("Choose a file or folder");
    if (input.userId !== undefined) {
      const recipient = store.user(textField(input.userId, "recipient", 100));
      if (!recipient || recipient.disabled || recipient.id === user.id) throw new MultiplayerError("Choose another workspace member");
    }
    textField(input.message ?? "", "sharing note", 8000, false);
    if (c.req.path.endsWith("/agent-native-publish-intents")) agentShare(user, input.agentDeadline, true);
    return c.json({ userId: user.id });
  });
  for (const route of ["/api/multiplayer/items/register", "/api/multiplayer/items/agent-register"]) app.post(route, async c => {
    const body = await c.req.json(), user = c.get("user");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (!options.nativeSync) throw new MultiplayerError("File sync is not enabled on this host", 503);
    const agent = c.req.path.endsWith("/agent-register");
    if (agent) agentShare(user, body?.agentDeadline, true);
    const { agentDeadline, ...input } = body || {};
    if (!body || (!agent && agentDeadline !== undefined) || Object.keys(input).some(key => !["publicationId", "name", "kind", "deviceId"].includes(key))) throw new MultiplayerError("Register only a name, kind and connected computer");
    if (!devices.ownsTransport(user, input.deviceId)) throw new MultiplayerError("Connect your own computer before sharing files", 403);
    return c.json(items.metadata(user, items.register(user, input)), 201);
  });
  app.post("/api/multiplayer/items/:id/agent-send", async c => {
    const input = await c.req.json(), user = c.get("user");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    agentShare(user, input.agentDeadline, true);
    return c.json(items.share(user, c.req.param("id"), input.userId, input.message ?? ""));
  });
  app.get("/api/multiplayer/device-pairing/:id", c => c.json(devices.preview(c.get("user"), c.req.param("id"))));
  app.post("/api/multiplayer/device-pairing/:id/approve", c => c.json(devices.approve(c.get("user"), c.req.param("id"))));
  app.get("/api/multiplayer/devices", c => c.json(devices.list(c.get("user"))));
  app.delete("/api/multiplayer/devices/:id", c => { devices.revoke(c.get("user"), c.req.param("id")); return c.json({ ok: true }); });
  app.post("/api/multiplayer/logout", c => {
    store.logout(getCookie(c, COOKIE) || ""); deleteCookie(c, COOKIE, { path: "/" }); revokeInvalidClients();
    return c.json({ ok: true });
  });
  app.put("/api/multiplayer/preferences", async c => c.json(store.preferences(c.get("user"), await c.req.json())));
  app.get("/api/multiplayer/automation", c => c.json(Object.values(store.state.automation || {}).filter(record => record.userId === c.get("user").id && record.expiresAt > Date.now()).map(({ id, scopes, expiresAt }) => ({ id, scopes, expiresAt }))));
  app.post("/api/multiplayer/automation", async c => c.json(store.issueAutomation(c.get("user"), (await c.req.json()).scopes), 201));
  app.delete("/api/multiplayer/automation", c => { store.revokeAutomation(c.get("user").id); return c.json({ ok: true }); });
  // The team log: decisions and notes from every member. Chats are not in it.
  app.get("/api/multiplayer/log", c => c.json({ entries: store.teamLog(c.req.query("q"), Number(c.req.query("limit")) || 60) }));
  app.post("/api/multiplayer/log", async c => c.json(store.addLogEntries(c.get("user"), (await c.req.json()).entries)));
  app.delete("/api/multiplayer/log/:id", c => { store.removeLogEntry(c.get("user"), c.req.param("id")); return c.json({ ok: true }); });
  app.get("/api/multiplayer/notifications", c => c.json(store.notifications(c.get("user"))));
  app.patch("/api/multiplayer/notifications/:id", c => {
    const user = c.get("user");
    const notification = (store.state.notifications || []).find(item => item.id === c.req.param("id") && item.userId === user.id && store.canAccessResource(user, item.sessionId));
    if (!notification) throw new MultiplayerError("Notification not found", 404);
    notification.readAt ||= Date.now(); store.save(); return c.json({ ok: true });
  });
  app.put("/api/multiplayer/layout", async c => {
    const user = c.get("user"); const { positions, areas } = await c.req.json();
    if (!positions || typeof positions !== "object" || Array.isArray(positions) || Object.keys(positions).length > 100) throw new MultiplayerError("Invalid canvas layout");
    const next: Record<string, { x: number; y: number }> = {};
    for (const [id, position] of Object.entries(positions) as [string, any][]) {
      if (!store.canAccessResource(user, id)) continue;
      // A delayed private-card drag must not overwrite its new Shared coordinates.
      if (areas && areas[id] !== store.area(id)) continue;
      if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || Math.abs(position.x) > 100000 || Math.abs(position.y) > 100000) throw new MultiplayerError("Invalid card position");
      next[id] = { x: position.x, y: position.y };
    }
    user.layout = next; user.layoutAreas = Object.fromEntries(Object.keys(next).map(id => [id, store.area(id)]));
    store.save(); return c.json({ ok: true });
  });
  app.get("/api/multiplayer/members", c => c.json(store.state.users.filter(user => !user.disabled).map(publicUser)));
  app.post("/api/multiplayer/invites", async c => {
    owner(c.get("user")); const result = store.invite((await c.req.json()).name);
    return c.json({ ...result, url: `${store.state.publicOrigin || originForHost(c.req.header("host"))}/multiplayer#invite=${result.token}` }, 201);
  });
  app.delete("/api/multiplayer/members/:id", c => { owner(c.get("user")); store.disable(c.req.param("id")); revokeInvalidClients(); return c.json({ ok: true }); });
  app.put("/api/multiplayer/connection", async c => {
    owner(c.get("user")); const value = textField((await c.req.json()).origin, "public address", 300, false);
    if (value) {
      let url: URL; try { url = new URL(value); } catch { throw new MultiplayerError("Use an HTTPS address"); }
      if (url.protocol !== "https:" || url.origin !== value || url.username || url.password || url.hostname === "localhost") throw new MultiplayerError("Use an HTTPS address with no path");
    }
    tunnel.stop(); store.state.publicOrigin = value || undefined; store.save();
    // A changed address invalidates existing connections from the old origin.
    for (const ws of clients.keys()) ws.close(1012, "Workspace address changed");
    return c.json({ ok: true });
  });
  app.get("/api/multiplayer/connection", c => { owner(c.get("user")); return c.json(tunnel.status()); });
  app.post("/api/multiplayer/connection", async c => { owner(c.get("user")); return c.json({ origin: await tunnel.start() }); });
  app.delete("/api/multiplayer/connection", c => { owner(c.get("user")); tunnel.stop(); return c.json({ ok: true }); });
  app.post("/api/multiplayer/phone-link", async c => {
    const user = c.get("user"), input = await c.req.json();
    if (!input || Object.keys(input).some(key => key !== "sessionId")) throw new MultiplayerError("Choose an OpenUI chat");
    const id = input.sessionId;
    if (id !== undefined && (typeof id !== "string" || !store.canAccess(user, id))) throw new MultiplayerError("Session not found", 404);
    let origin = store.state.publicOrigin;
    if (!origin) { owner(user); origin = await tunnel.start(); }
    if (!c.get("authenticated")() || id && !store.canAccess(user, id)) throw new MultiplayerError("Access ended", 403);
    const url = `${origin}/multiplayer${id ? `#session=${encodeURIComponent(id)}` : ""}`;
    // Encode the address locally. The QR holds no password or login token.
    const QRCode = require("qrcode") as { toDataURL(text: string, options: { width: number; margin: number }): Promise<string> };
    const qr = await QRCode.toDataURL(url, { width: 264, margin: 4 });
    return c.json({ url, qr, temporary: origin.endsWith(".trycloudflare.com") });
  });
  app.get("/api/multiplayer/health", async c => c.json(await sandbox.health()));
  app.route("/api/multiplayer/items", sharedItemRoutes(items, host => !!originForHost(host)?.startsWith("http://")));
  app.get("/api/multiplayer/sessions", async c => {
    const user = c.get("user");
    // Keep the owner's private alias visible after cancelled preparation. It
    // still routes to the original chat, so Cancel never strands an empty pane.
    const visible = Object.entries(store.state.grants).filter(([id]) => store.canAccess(user, id));
    const localInfo = new Map<string, any>();
    await Promise.all(visible.filter(([, grant]) => grant.localSessionId && !grant.sourceHostId).map(async ([id, grant]) => {
      try { localInfo.set(id, await localChat.info(grant.localSessionId!)); } catch {}
    }));
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    return c.json(visible.filter(([id, grant]) => store.state.grants[id] === grant && store.canAccess(user, id)).map(([id, grant]) => ({
      id, name: localInfo.get(id)?.name || grant.name, agent: grant.agent, ownerId: grant.userId, ownerName: store.user(grant.userId)?.name, createdAt: grant.createdAt,
      kind: grant.localSessionId ? "local" : "isolated", sourceSessionId: grant.userId === user.id ? grant.sourceSessionId || grant.localSessionId : undefined,
      localMirror: grant.userId === user.id ? grant.localMirror : undefined,
      status: grant.localSessionId ? grant.sourceHostId ? runners.sourceConnected(id) && grant.sourceStatus !== "disconnected" ? "idle" : "disconnected" : localInfo.get(id)?.status || "disconnected" : grant.paused ? "disconnected" : "idle",
      permission: grant.userId === user.id ? "owner" : grant.sharedWith[user.id],
      paused: !!grant.paused,
      preparingShare: grant.userId === user.id && !!grant.pendingShares,
      shareRequestedAt: grant.userId === user.id && grant.pendingShares ? Math.max(...Object.values(grant.pendingShares).map(value => value.requestedAt)) : undefined,
      hostName: runners.summary(id)?.hostName || store.state.users.find(member => member.role === "owner")?.name || "Host",
      runner: runners.summary(id),
      area: store.area(id), handoff: grant.handoff,
      sharedWith: grant.userId === user.id ? grant.sharedWith : undefined,
    })));
  });
  app.post("/api/multiplayer/sessions", async c => {
    const user = c.get("user"); const input = await c.req.json();
    const recipient = input.userId ? store.user(textField(input.userId, "recipient", 100)) : user;
    if (!recipient || recipient.disabled) throw new MultiplayerError("Choose a workspace member");
    if (input.agent !== "claude" && input.agent !== "codex") throw new MultiplayerError("Choose Claude or Codex");
    const name = textField(input.name, "session name", 120);
    if (launching.has(user.id) || Object.keys(store.state.grants).length + launching.size >= 12) throw new MultiplayerError("Wait for the current session to start, or remove an old session", 409);
    const id = `mp-${randomUUID()}`; launching.add(user.id);
    try {
      await sandbox.create(id, recipient.preferences, input.agent);
      try { store.grant(id, recipient.id, user.id, name, input.agent); }
      catch (error) { await sandbox.remove(id); throw error; }
      // Creating for another person does not grant the creator access.
      if (recipient.id !== user.id) { store.notify(recipient.id, user.id, id, "created"); store.save(); }
      return c.json({ id, recipientId: recipient.id, canAccess: recipient.id === user.id }, 201);
    } finally { launching.delete(user.id); }
  });
  function shareSession(sender: MultiplayerUser, id: string, userId: string, permission: unknown, message: unknown = "") {
    owns(sender, id);
    if (store.state.grants[id].localSessionId) throw new MultiplayerError("Finish this local chat's protected setup before sharing it", 409);
    const recipient = store.user(userId);
    if (!recipient || recipient.disabled || recipient.id === sender.id) throw new MultiplayerError("Choose another workspace member");
    if (!["view", "prompt", "control"].includes(String(permission)) || (store.state.grants[id].localSessionId && permission === "control")) throw new MultiplayerError("Choose view or prompt");
    const note = textField(message, "handoff note", 8000, false);
    store.state.grants[id].sharedWith[userId] = permission as "view" | "prompt" | "control";
    const notification = store.notify(userId, sender.id, id, "shared", note);
    store.save(); revokeInvalidClients();
    return { ok: true, id, recipientId: userId, recipientName: recipient.name, permission, area: "shared", notificationId: notification.id, url: `/multiplayer#session=${id}` };
  }
  app.post("/api/multiplayer/sessions/:id/send", async c => {
    const input = await c.req.json();
    return c.json(shareSession(c.get("user"), c.req.param("id"), textField(input.userId, "recipient", 100), input.permission ?? "prompt", input.message ?? ""));
  });
  // The personal desktop keeps its cookie outside the agent. Check its current
  // agent switch here, at the mutation, so turning it off wins over a queued call.
  app.post("/api/multiplayer/sessions/:id/agent-send", async c => {
    const input = await c.req.json(), user = c.get("user");
    if (!c.get("authenticated")() || !Object.values(store.state.automation || {}).some(record => record.userId === user.id && record.expiresAt > Date.now() && record.scopes.includes("share"))) throw new MultiplayerError("Sending sessions is off in Agent tools", 403);
    agentShare(user, input.agentDeadline);
    return c.json(shareSession(user, c.req.param("id"), textField(input.userId, "recipient", 100), "prompt", input.message ?? ""));
  });
  function sourceShareIntent(user: MultiplayerUser, input: any) {
    const device = runnerDevices.all().find(device => runnerHostId(device.id) === input?.hostId && device.userId === user.id && device.kind === "source");
    if (!device) throw new MultiplayerError("Choose your own connected desktop", 403);
    const recipient = store.user(textField(input.userId, "recipient", 100));
    if (!recipient || recipient.disabled || recipient.id === user.id) throw new MultiplayerError("Choose another workspace member");
    if (!["view", "prompt"].includes(input.permission ?? "prompt")) throw new MultiplayerError("Invalid sharing request");
    return { device, recipient, message: textField(input.message ?? "", "note", 8000, false) };
  }
  // A personal desktop must check the caller's own account before resolving a
  // local terminal. Agent keys use these same scoped routes, never a saved cookie.
  app.post("/api/multiplayer/source-session-intents", async c => {
    const input = await c.req.json();
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    sourceShareIntent(c.get("user"), input);
    return c.json({ userId: c.get("user").id });
  });
  // Private device continuity is a native account action, not an invitation.
  // No peer permission, notification, terminal path or PID is accepted here.
  app.post("/api/multiplayer/source-sessions/private", async c => {
    const input = await c.req.json(), user = c.get("user");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (!input || Object.keys(input).some(key => !["id", "hostId", "sourceSessionId", "name", "agent", "connected"].includes(key)) || input.connected !== undefined && typeof input.connected !== "boolean") throw new MultiplayerError("Invalid private chat");
    const device = runnerDevices.all().find(device => runnerHostId(device.id) === input.hostId && device.userId === user.id && device.kind === "source");
    if (!device || !runnerTransport.online(device.id)) throw new MultiplayerError("Choose your own connected desktop", 403);
    const id = textField(input.id, "session ID", 100), sourceId = textField(input.sourceSessionId, "source session", 160), name = textField(input.name, "chat name", 200);
    if (!/^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || !/^[A-Za-z0-9_-]+$/.test(sourceId) || !["claude", "codex"].includes(input.agent)) throw new MultiplayerError("Invalid private chat");
    const hostId = runnerHostId(device.id); let grant = store.state.grants[id];
    if (grant && (grant.userId !== user.id || grant.sourceHostId !== hostId || grant.sourceSessionId !== sourceId || grant.agent !== input.agent)) throw new MultiplayerError("This chat belongs to another source", 403);
    if (Object.entries(store.state.grants).some(([other, grant]) => other !== id && grant.sourceHostId === hostId && grant.sourceSessionId === sourceId)) throw new MultiplayerError("Use this chat's existing connection", 409);
    if (!grant) {
      if (Object.values(store.state.grants).filter(value => value.userId === user.id).length >= 1000) throw new MultiplayerError("Too many saved chats", 409);
      grant = store.state.grants[id] = { userId: user.id, createdBy: user.id, createdAt: Date.now(), name, agent: input.agent, sharedWith: {}, localSessionId: sourceId, sourceSessionId: sourceId, sourceHostId: hostId, localMirror: true };
    } else if (grant.localMirror) grant.name = name;
    if (grant.localSessionId) grant.sourceStatus = input.connected === false ? "disconnected" : "idle";
    store.save();
    if (grant.localSessionId) await runners.bindLocalSource(id, user.id, hostId);
    return c.json({ id, private: !Object.keys(grant.sharedWith).length });
  });
  app.post("/api/multiplayer/source-sessions", async c => {
    const input = await c.req.json(), user = c.get("user");
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (!input || Object.keys(input).some(key => !["id", "hostId", "sourceSessionId", "name", "userId", "message", "permission"].includes(key))) throw new MultiplayerError("Invalid local chat");
    const { device, recipient, message } = sourceShareIntent(user, input);
    const id = textField(input.id, "session ID", 100), sourceId = textField(input.sourceSessionId, "source session", 160);
    if (!/^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) || !/^[A-Za-z0-9_-]+$/.test(sourceId)) throw new MultiplayerError("Invalid session ID");
    const hostId = runnerHostId(device.id), name = textField(input.name, "chat name", 200);
    let grant = store.state.grants[id];
    if (grant && (grant.userId !== user.id || grant.sourceHostId !== hostId || grant.sourceSessionId !== sourceId)) throw new MultiplayerError("This chat belongs to another source", 403);
    if (grant && grant.agent !== "codex") throw new MultiplayerError("Protected local sharing currently needs a Codex chat", 409);
    if (Object.entries(store.state.grants).some(([other, grant]) => other !== id && grant.sourceHostId === hostId && grant.sourceSessionId === sourceId)) throw new MultiplayerError("Use this local chat's existing shared session", 409);
    if (grant && !grant.localSessionId) return c.json({ ...shareSession(user, id, recipient.id, "prompt", message), mode: "same-session", sourceSessionId: sourceId });
    if (!runnerTransport.online(device.id)) throw new MultiplayerError("Reconnect your desktop to share this chat", 503);
    if (!grant) {
      if (Object.values(store.state.grants).filter(value => value.userId === user.id).length >= 1000) throw new MultiplayerError("Too many saved chats", 409);
      grant = store.state.grants[id] = { userId: user.id, createdBy: user.id, createdAt: Date.now(), name, agent: "codex", sharedWith: {}, localSessionId: sourceId, sourceSessionId: sourceId, sourceHostId: hostId };
    }
    delete grant.localMirror;
    grant.pendingShares ||= {}; grant.pendingShares[recipient.id] = { message, requestedAt: Date.now() };
    store.save();
    await runners.bindLocalSource(id, user.id, hostId);
    return c.json({ id, recipientId: recipient.id, recipientName: recipient.name, mode: "preparing", needsLocalSetup: true, sourceSessionId: sourceId, message: "Preparing this chat. Your teammate gets access when its protected setup finishes." }, 202);
  });
  app.post("/api/multiplayer/local-sessions/:localId/share", async c => {
    const user = c.get("user"); owner(user);
    // Only the host's local desktop/agent can publish its local session IDs.
    if (!originForHost(c.req.header("host"))?.startsWith("http://")) throw new MultiplayerError("Share this session from its host desktop", 403);
    const sourceId = textField(c.req.param("localId"), "session ID", 160);
    if (!/^[A-Za-z0-9_-]+$/.test(sourceId)) throw new MultiplayerError("Invalid session ID");
    const input = await c.req.json();
    const recipient = store.user(textField(input.userId, "recipient", 100));
    if (!recipient || recipient.disabled || recipient.id === user.id) throw new MultiplayerError("Choose another workspace member");
    if (!["view", "prompt"].includes(input.permission ?? "prompt")) throw new MultiplayerError("Invalid sharing request");
    const message = textField(input.message ?? "", "note", 8000, false);
    ensureLocalSource();
    let existing = Object.entries(store.state.grants).find(([, grant]) => !grant.sourceHostId && (grant.sourceSessionId || grant.localSessionId) === sourceId);
    if (existing && existing[1].userId !== user.id) throw new MultiplayerError("Session not found", 404);
    if (existing && !existing[1].localSessionId) return c.json({ ...shareSession(user, existing[0], recipient.id, "prompt", message), mode: "same-session", sourceSessionId: sourceId });
    if (!options.localSource) throw new MultiplayerError("Open the updated host desktop to prepare this chat for sharing", 409);
    const info = await localChat.info(sourceId);
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (user.disabled || recipient.disabled) throw new MultiplayerError("Workspace member no longer active", 403);
    if (!info) throw new MultiplayerError("Chat session not found on this host", 404);
    if (info.agent !== "codex") throw new MultiplayerError("Protected local sharing currently needs a Codex chat", 409);
    existing = Object.entries(store.state.grants).find(([, grant]) => !grant.sourceHostId && (grant.sourceSessionId || grant.localSessionId) === sourceId);
    if (existing && existing[1].userId !== user.id) throw new MultiplayerError("Session not found", 404);
    if (existing && !existing[1].localSessionId) return c.json({ ...shareSession(user, existing[0], recipient.id, "prompt", message), mode: "same-session", sourceSessionId: sourceId });
    const id = existing?.[0] || `mp-${randomUUID()}`;
    if (!existing) store.state.grants[id] = { userId: user.id, createdBy: user.id, createdAt: Date.now(), name: info.name, agent: info.agent, sharedWith: {}, localSessionId: sourceId };
    {
      const grant = store.state.grants[id]; grant.sourceSessionId = sourceId;
      grant.pendingShares ||= {};
      // Existing legacy recipients rejoin after the same protected transition.
      for (const userId of Object.keys(grant.sharedWith)) grant.pendingShares[userId] ||= { message: "", requestedAt: Date.now() };
      grant.sharedWith = {}; grant.pendingShares[recipient.id] = { message, requestedAt: Date.now() };
      store.save(); revokeInvalidClients();
      await runners.bindLocalSource(id, user.id, LOCAL_SOURCE_HOST);
      return c.json({ id, recipientId: recipient.id, recipientName: recipient.name, mode: "preparing", needsLocalSetup: true, sourceSessionId: sourceId, message: "Preparing this chat. Your teammate gets access when its protected setup finishes." }, 202);
    }
  });
  function visibleChat(user: MultiplayerUser, id: string) {
    if (!store.canAccess(user, id)) throw new MultiplayerError("Session not found", 404);
    return store.state.grants[id];
  }
  // Backend adapters are registered by trusted code. A browser can choose only
  // its own registered computer; it cannot supply an execution URL or path.
  app.get("/api/multiplayer/sessions/:id/move", c => {
    visibleChat(c.get("user"), c.req.param("id"));
    ensureGatewayRunner();
    ensureLocalSource();
    finishLocalShare(c.req.param("id"));
    return c.json(runners.status(c.req.param("id"), c.get("user").id));
  });
  app.post("/api/multiplayer/sessions/:id/move", async c => {
    ensureGatewayRunner();
    const input = await c.req.json();
    if (!input || Object.keys(input).some(key => !["requestId", "hostId"].includes(key))) throw new MultiplayerError("Choose a connected computer");
    return c.json(await runners.move(c.req.param("id"), c.get("user").id, input.requestId, input.hostId, c.get("authenticated")));
  });
  app.post("/api/multiplayer/sessions/:id/move/cancel", async c => {
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    return c.json(await runners.cancel(c.req.param("id"), c.get("user").id));
  });
  app.delete("/api/multiplayer/sessions/:id/share-preparation", async c => {
    const id = c.req.param("id"), user = c.get("user"); owns(user, id);
    if (!c.get("authenticated")()) throw new MultiplayerError("Please sign in", 401);
    if (runners.moving(id)) await runners.cancel(id, user.id);
    if (runners.moving(id)) throw new MultiplayerError("Wait for this chat's move to stop", 409);
    delete store.state.grants[id].pendingShares; store.save();
    return c.json({ ok: true });
  });
  function sharedAttachment(id: string, attachment: any) {
    return { id: attachment.id, name: attachment.name, filePath: "", url: `/api/multiplayer/sessions/${id}/images/${encodeURIComponent(attachment.id)}` };
  }
  const promptQueues = new Map<string, { tail: Promise<void>; count: number }>();
  async function promptChat(user: MultiplayerUser, id: string, input: unknown, attachments: unknown, authenticated: () => boolean) {
    const text = textField(input, "message", 12000);
    if (attachments !== undefined && (!Array.isArray(attachments) || attachments.length > 8 || attachments.some(item => typeof item !== "string" || !/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(item)))) throw new MultiplayerError("Invalid images");
    const queue = promptQueues.get(id) || { tail: Promise.resolve(), count: 0 };
    if (queue.count >= 8) throw new MultiplayerError("Messages are still sending. Try again shortly.", 429);
    queue.count++; promptQueues.set(id, queue);
    const result = queue.tail.catch(() => {}).then(async () => {
      if (!authenticated() || !store.canPrompt(user, id)) throw new MultiplayerError("Access ended", 403);
      const grant = store.state.grants[id];
      if (grant.paused) throw new MultiplayerError("This session is paused", 409);
      await runners.withRunner(id, user.id, authenticated, async (host, binding, generation) => {
        const current = store.state.grants[id];
        if (current.paused) throw new MultiplayerError("This session is paused", 409);
        if (host && binding) await host.prompt(binding, text, attachments as string[] || [], generation, user.id);
        else if (current.localSessionId) await localChat.prompt(current.localSessionId, text, attachments as string[]);
        else await sandbox.prompt(id, current.agent, text, attachments as string[]);
      });
    });
    queue.tail = result;
    try { await result; } finally { if (!--queue.count) promptQueues.delete(id); }
  }
  app.post("/api/multiplayer/sessions/:id/prompt", async c => {
    const input = await c.req.json();
    await promptChat(c.get("user"), c.req.param("id"), input.text, input.attachments, c.get("authenticated"));
    return c.json({ ok: true });
  });
  app.get("/api/multiplayer/sessions/:id/messages", async c => {
    const id = c.req.param("id"), user = c.get("user"), grant = visibleChat(user, id);
    const runner = runners.routed(id);
    const result = runner ? await runner.host.messages(runner.binding) : grant.localSessionId ? await localChat.messages(grant.localSessionId) : await sandbox.messages(id, grant.agent);
    if (!c.get("authenticated")() || !store.canAccess(user, id)) throw new MultiplayerError("Session not found", 404);
    const body = JSON.stringify({ available: !!result.available, state: result.state, working: result.working, canPrompt: store.canPrompt(user, id),
      goal: normalizeGoal(result.goal), goalState: result.goalState === "live" ? "live" : "unavailable",
      messages: (result.messages || []).map((message: any) => ({ ...message, attachments: message.attachments?.map((attachment: any) => sharedAttachment(id, attachment)), startup: message.startup ? { ...message.startup, cwd: "Shared session" } : undefined })) });
    // A snapshot is authoritative on every reconnect. Never acknowledge a cache
    // hit until authentication and this session's grant have been checked again.
    if (result.state === "ready") {
      const etag = `"${createHash("sha256").update(body).digest("hex")}"`;
      c.header("ETag", etag);
      if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    }
    return c.body(body, 200, { "Content-Type": "application/json" });
  });
  app.get("/api/multiplayer/sessions/:id/images/:imageId", async c => {
    const user = c.get("user"), id = c.req.param("id"), grant = visibleChat(user, id);
    const imageId = c.req.param("imageId");
    if (!/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(imageId)) throw new MultiplayerError("Image not found", 404);
    const runner = runners.routed(id);
    const result = runner ? await runner.host.image(runner.binding, imageId) : grant.localSessionId ? await localChat.image(grant.localSessionId, imageId) : await sandbox.image(id, imageId);
    const bytes = await result.arrayBuffer();
    if (!c.get("authenticated")() || !store.canAccess(user, id)) throw new MultiplayerError("Session not found", 404);
    c.header("Content-Type", result.headers.get("Content-Type") || "application/octet-stream");
    return c.body(new Uint8Array(bytes));
  });
  app.post("/api/multiplayer/sessions/:id/upload-image", async c => {
    const user = c.get("user"), id = c.req.param("id"), grant = visibleChat(user, id);
    if (!store.canPrompt(user, id)) throw new MultiplayerError("Session not found", 404);
    const form = await c.req.formData();
    if (!c.get("authenticated")() || !store.canPrompt(user, id)) throw new MultiplayerError("Access ended", 403);
    const result = await runners.withRunner(id, user.id, c.get("authenticated"), async (host, binding) => host && binding ? host.upload(binding, form) : grant.localSessionId ? localChat.upload(grant.localSessionId, form) : sandbox.upload(id, form));
    if (!c.get("authenticated")() || !store.canPrompt(user, id)) throw new MultiplayerError("Access ended", 403);
    return c.json({ attachment: sharedAttachment(id, result.attachment) });
  });
  // Local terminals are never exposed remotely. An explicit note seeds a fresh sandbox.
  app.post("/api/multiplayer/handoffs", async c => {
    const sender = c.get("user"), input = await c.req.json();
    const recipient = store.user(textField(input.userId, "recipient", 100));
    if (!recipient || recipient.disabled || recipient.id === sender.id) throw new MultiplayerError("Choose another workspace member");
    const name = textField(input.name, "session name", 120);
    const message = textField(input.message, "handoff note", 8000);
    const permission = input.permission ?? "prompt";
    if (!["view", "prompt", "control"].includes(permission)) throw new MultiplayerError("Invalid sharing request");
    const agent = input.agent ?? "codex";
    if (agent !== "claude" && agent !== "codex") throw new MultiplayerError("Choose Claude or Codex");
    const handoffKey = input.handoffKey;
    if (handoffKey !== undefined && (typeof handoffKey !== "string" || !/^[a-f0-9]{64}$/.test(handoffKey))) throw new MultiplayerError("Invalid handoff key");
    const previous = handoffKey && Object.entries(store.state.grants).find(([, grant]) => grant.userId === sender.id && grant.handoffKey === handoffKey && grant.name === name && grant.handoff === message);
    if (previous) return c.json({ ...shareSession(sender, previous[0], recipient.id, permission, message), mode: "handoff", copied: "task note only" });
    if (launching.has(sender.id) || Object.keys(store.state.grants).length + launching.size >= 12) throw new MultiplayerError("Wait for the current session to start, or remove an old session", 409);
    launching.add(sender.id); const id = `mp-${randomUUID()}`;
    try {
      await sandbox.create(id, { theme: "light", fontSize: 14, instructions: "", model: "" }, agent, message);
      // Recheck membership after provisioning; disabling a person must win a race.
      if (sender.disabled || recipient.disabled) { await sandbox.remove(id); throw new MultiplayerError("Workspace member no longer active", 403); }
      try {
        store.state.grants[id] = { userId: sender.id, createdBy: sender.id, createdAt: Date.now(), name, agent, sharedWith: {}, handoff: message, handoffKey };
        const result = shareSession(sender, id, recipient.id, permission, message);
        return c.json({ ...result, mode: "handoff", copied: "task note only" }, 201);
      } catch (error) { delete store.state.grants[id]; store.removeNotifications(id); await sandbox.remove(id); throw error; }
    } finally { launching.delete(sender.id); }
  });
  app.put("/api/multiplayer/sessions/:id/shares/:userId", async c => {
    const id = c.req.param("id"), userId = c.req.param("userId"); owns(c.get("user"), id);
    if (store.state.grants[id].localSessionId) throw new MultiplayerError("Finish this local chat's protected setup before sharing it", 409);
    const user = store.user(userId);
    if (!user || user.disabled || user.id === c.get("user").id) throw new MultiplayerError("Choose another workspace member");
    const { permission } = await c.req.json();
    if (!["view", "prompt", "control"].includes(permission) || (store.state.grants[id].localSessionId && permission === "control")) throw new MultiplayerError("Invalid sharing request");
    if (store.state.grants[id].sharedWith[userId] !== permission) store.notify(userId, c.get("user").id, id, "shared");
    store.state.grants[id].sharedWith[userId] = permission; store.save(); revokeInvalidClients();
    return c.json({ ok: true });
  });
  app.patch("/api/multiplayer/sessions/:id", async c => {
    const id = c.req.param("id"); owns(c.get("user"), id); const input = await c.req.json();
    const grant = store.state.grants[id];
    if (grant.localSessionId) throw new MultiplayerError("Manage this session in its original chat", 403);
    const name = input.name === undefined ? grant.name : textField(input.name, "session name", 120);
    if (input.paused !== undefined && typeof input.paused !== "boolean") throw new MultiplayerError("Invalid pause value");
    await runners.withRunner(id, c.get("user").id, c.get("authenticated"), async (host, binding, generation) => {
      owns(c.get("user"), id);
      if (input.paused !== undefined && !!grant.paused !== input.paused) {
        if (host && binding) await host.pause(binding, input.paused, generation);
        else await sandbox.pause(id, input.paused);
        grant.paused = input.paused;
      }
      grant.name = name; store.save();
    });
    return c.json({ ok: true });
  });
  app.post("/api/multiplayer/sessions/:id/input", async c => {
    const user = c.get("user"), id = c.req.param("id");
    if (!store.canControl(user, id)) throw new MultiplayerError("Session not found or watch only", 404);
    if (controllers.has(id)) throw new MultiplayerError("A person has control. Ask them to release it first.", 409);
    if (store.state.grants[id].paused) throw new MultiplayerError("This session is paused", 409);
    const input = await c.req.json();
    const text = textField(input.text, "input", 8000);
    if (input.submit !== undefined && typeof input.submit !== "boolean") throw new MultiplayerError("Invalid submit flag");
    await runners.withRunner(id, user.id, c.get("authenticated"), async () => {
      if (!runners.terminalAllowed(id)) throw new MultiplayerError("Use this session's chat on its current computer", 409);
      await sandbox.attach(id);
      if (!c.get("authenticated")() || !store.canControl(user, id)) throw new MultiplayerError("Access ended", 403);
      if (!runners.terminalAllowed(id) || store.state.grants[id].paused || controllers.has(id)) throw new MultiplayerError("Terminal control changed", 409);
      sandbox.input(id, text + (input.submit ? "\r" : ""));
    });
    return c.json({ ok: true });
  });
  app.delete("/api/multiplayer/sessions/:id/shares/:userId", c => {
    const id = c.req.param("id"); owns(c.get("user"), id);
    delete store.state.grants[id].sharedWith[c.req.param("userId")]; store.removeNotifications(id, c.req.param("userId"));
    store.save(); revokeInvalidClients(); return c.json({ ok: true });
  });
  app.delete("/api/multiplayer/sessions/:id", async c => {
    const id = c.req.param("id"); owns(c.get("user"), id);
    await runners.withRunner(id, c.get("user").id, c.get("authenticated"), async (host, binding) => {
      owns(c.get("user"), id);
      if (host && binding) await host.retire(binding, `delete-${id}`);
      else if (!store.state.grants[id].localSessionId) await sandbox.remove(id);
      delete store.state.grants[id]; store.removeNotifications(id); store.save(); revokeInvalidClients();
    });
    return c.json({ ok: true });
  });
  app.all("/api/*", c => c.json({ error: "Not found" }, 404));
  app.get("*", c => {
    const path = c.req.path;
    if (path === "/") return c.redirect("/multiplayer");
    if (path !== "/" && path !== "/multiplayer" && !path.startsWith("/assets/")) return c.notFound();
    const file = path.startsWith("/assets/") ? resolve(clientDist, `.${path}`) : join(clientDist, "index.html");
    if (!file.startsWith(resolve(clientDist) + sep) || !existsSync(file) || !statSync(file).isFile()) return c.notFound();
    const mime: Record<string, string> = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
    return c.body(readFileSync(file), 200, { "Content-Type": mime[extname(file)] || "application/octet-stream" });
  });
  const server = await new Promise<ReturnType<typeof serve>>((resolveServer, reject) => {
    const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port }, info => { port = info.port; resolveServer(server); });
    server.once("error", reject);
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024, perMessageDeflate: false });
  if (options.nativeSync) {
    publisher = new NativeFilePublisher(store, devices, `http://localhost:${port}`, options.nativeSync === true ? {} : options.nativeSync);
    publisher.start();
  }
  server.on("upgrade", (req, socket, head) => {
    const expected = originForHost(req.headers.host);
    const url = new URL(req.url || "/", "http://localhost");
    if (url.pathname === RUNNER_SOCKET_PATH) { runnerTransport.upgrade(req, socket, head, expected); return; }
    const token = String(req.headers.cookie || "").split(";").map(value => value.trim()).find(value => value.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) || "";
    const user = store.authenticate(token); const id = url.searchParams.get("sessionId") || "";
    const chat = url.searchParams.get("chat") === "1";
    const updates = url.searchParams.get("updates") === "1";
    const allowed = !!user && (updates ? !id && !chat : store.canAccess(user, id) && (chat || (!store.state.grants[id]?.localSessionId && runners.terminalAllowed(id))));
    if (!expected || req.headers.origin !== expected || url.pathname !== "/ws" || !user || !allowed || clients.size >= 128) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); return;
    }
    wss.handleUpgrade(req, socket, head, ws => {
      const client: Client = { userId: user.id, sessionId: id, token, chat, updates, alive: true, version: updates ? accountVersion(user) : undefined };
      clients.set(ws, client);
      const requests = new Set<string>();
      const limiter = new TerminalInputRateLimiter();
      ws.on("error", () => {});
      ws.on("pong", () => { client.alive = true; });
      ws.on("close", () => {
        clients.delete(ws);
        if (controllers.get(id) === ws) { controllers.delete(id); controllerNotice(id); }
      });
      ws.on("message", (raw, binary) => {
        try {
          // This connection only announces changes. It cannot prompt an agent.
          if (updates) { ws.close(1008, "Updates are read only"); return; }
          const current = store.authenticate(token);
          if (!current || !store.canAccess(current, id)) { ws.close(1008, "Access removed"); return; }
          if (!limiter.consume(Buffer.byteLength(raw.toString()))) { ws.close(1008, "Too much input"); return; }
          const value = JSON.parse(raw.toString());
          if (chat) {
            if (binary || value.type !== "chat-input" || typeof value.requestId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(value.requestId)) throw new MultiplayerError("Invalid chat input");
            if (requests.has(value.requestId)) return;
            if (requests.size >= 1000) { ws.close(1012, "Reconnect chat"); return; }
            requests.add(value.requestId);
            void promptChat(current, id, value.data, value.attachments, () => store.authenticate(token)?.id === current.id).then(() => {
              sendTerminalMessage(ws, { type: "chat-input-accepted", requestId: value.requestId });
              broadcast(id, { type: "chat-updated" });
            }).catch(error => sendTerminalMessage(ws, { type: "chat-input-error", requestId: value.requestId, message: error.message }));
            return;
          }
          if (!runners.terminalAllowed(id)) { ws.close(1008, "Session moved"); return; }
          if (value.type === "takeControl" || value.type === "releaseControl") {
            if (!store.canControl(current, id) || binary) throw new MultiplayerError("Watch only");
            if (value.type === "takeControl") controllers.set(id, ws);
            else if (controllers.get(id) === ws) controllers.delete(id);
            controllerNotice(id); return;
          }
          const message = parseTerminalClientMessage(raw, binary);
          if (controllers.get(id) !== ws || !store.canControl(current, id)) return;
          if (store.state.grants[id].paused) return;
          if (message.type === "resize") sandbox.resize(id, message.cols, message.rows);
          else sandbox.input(id, message.data);
        } catch { ws.close(1008, "Invalid terminal input"); }
      });
      if (chat || updates) { sendTerminalMessage(ws, { type: "ready" }); return; }
      sendTerminalMessage(ws, { type: "output", data: terminalOutputToPlainText(sandbox.replay(id)).replace(/\n/g, "\r\n") });
      controllerNotice(id);
      let pending = attaching.get(id);
      if (!pending) { pending = runners.withRunner(id, user.id, () => store.authenticate(token)?.id === user.id, async () => {
        if (!runners.terminalAllowed(id)) throw new MultiplayerError("Session moved", 409);
        await sandbox.attach(id);
      }).finally(() => attaching.delete(id)); attaching.set(id, pending); }
      void pending.then(() => { if (!runners.terminalAllowed(id) || !store.authenticate(token) || !store.canAccess(user, id)) ws.close(1008, "Session moved or access ended"); else sendTerminalMessage(ws, { type: "ready" }); }).catch(() => { sendTerminalMessage(ws, { type: "error", message: "The sandbox is stopped or unavailable." }); ws.close(1011, "Sandbox unavailable"); });
    });
  });
  const timer = setInterval(() => {
    revokeInvalidClients();
    for (const [ws, client] of clients) {
      if (!client.alive) { ws.terminate(); continue; }
      client.alive = false;
      if (ws.readyState !== WebSocket.OPEN) continue;
      ws.ping();
      if (client.chat || client.updates) sendTerminalMessage(ws, { type: "heartbeat" });
    }
  }, 10000); timer.unref();
  tunnel.watch();
  for (const id of runners.pending()) void runners.recover(id).catch(() => { /* Stay fenced until the matching computer reconnects. */ });
  return { port, store, sandbox, runners, runnerDevices, runnerTransport, close: async () => {
    runnerTransport.close();
    await runners.close();
    await publisher?.stop();
    unsubscribe(); unsubscribeRunnerKeys(); clearTimeout(updateTimer);
    tunnel.close();
    process.removeListener("exit", stopTunnel);
    clearInterval(timer); for (const ws of clients.keys()) ws.terminate(); wss.close(); sandbox.close();
    await new Promise<void>(resolveClose => server.close(() => resolveClose()));
  } };
}
if (require.main === module) {
  startMultiplayer({ nativeSync: true, nativeRunners: true }).then(runtime => {
    console.log(`[multiplayer] http://localhost:${runtime.port}/multiplayer`);
    if (!runtime.store.state.users.length) console.log(`[multiplayer] Owner setup key: ${runtime.store.setupFile}`);
    const stop = () => { void runtime.close().then(() => process.exit(0)); };
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
  }).catch(error => { console.error(error.message); process.exit(1); });
}
