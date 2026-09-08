import { createHash, randomUUID } from "crypto";
import { EventEmitter } from "events";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";
import { syncOrigin } from "./sharedSyncClient";

type Connection = { id: string; origin: string; cookie?: string; expiresAt?: number; local?: true };
type State = { version: 1; active: string | null; connections: Record<string, Connection> };
export type DesktopOpenRequest = { origin: string; item?: string };
const RESOURCE = /^(?:mp|item)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const COOKIE = "openui_multiplayer";

export function desktopOpenRequest(input: unknown): DesktopOpenRequest {
  const value = input as Partial<DesktopOpenRequest> | null;
  if (!value || typeof value.origin !== "string" || value.origin.length > 2048 || (value.item !== undefined && (typeof value.item !== "string" || !RESOURCE.test(value.item)))) throw new Error("Choose an OpenUI address and shared item");
  return { origin: syncOrigin(value.origin), ...(value.item ? { item: value.item } : {}) };
}
export function parseDesktopOpenLink(value: string, scheme = "openui") {
  if (value.length > 4096) throw new Error("OpenUI link is too long");
  const url = new URL(value);
  if (url.protocol !== `${scheme}:` || url.hostname !== "open" || !["", "/"].includes(url.pathname) || url.username || url.password || url.port || url.hash || [...url.searchParams.keys()].some(key => !["origin", "item"].includes(key)) || url.searchParams.getAll("origin").length !== 1 || url.searchParams.getAll("item").length > 1) throw new Error("Invalid OpenUI link");
  return desktopOpenRequest({ origin: url.searchParams.get("origin"), item: url.searchParams.get("item") || undefined });
}

/** Uses the installed UI with a remote account API. Remote HTML/JS and cookies
 * never enter the privileged desktop renderer. Each origin has its own private
 * cookie; local browser cookies and bearer keys are never forwarded to it. */
export class DesktopConnections extends EventEmitter {
  private state: State;
  private file: string;
  private authRevision = new Map<string, number>();
  private pendingItem?: string;
  private selectionRevision = 0;
  constructor(readonly directory: string) {
    super();
    mkdirSync(directory, { recursive: true, mode: 0o700 }); chmodSync(directory, 0o700);
    this.file = join(directory, "connections.json");
    if (existsSync(this.file)) {
      const stat = lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new Error("OpenUI connections must be a private file owned by you");
      this.state = JSON.parse(readFileSync(this.file, "utf8"));
      if (this.state.version !== 1 || !this.state.connections || Object.keys(this.state.connections).length > 20) throw new Error("Invalid saved OpenUI connections");
      for (const [id, connection] of Object.entries(this.state.connections)) {
        if (connection.id !== id || this.id(syncOrigin(connection.origin)) !== id || (connection.cookie && !/^openui_multiplayer=[A-Za-z0-9_-]{43}$/.test(connection.cookie))) throw new Error("Invalid saved OpenUI connection");
        if (connection.local !== undefined && (connection.local !== true || new URL(connection.origin).protocol !== "http:" || new URL(connection.origin).hostname !== "localhost")) throw new Error("Invalid local desktop connection");
      }
      if (this.state.active && !this.state.connections[this.state.active]) throw new Error("Invalid active OpenUI connection");
    } else this.state = { version: 1, active: null, connections: {} };
  }
  private id(origin: string) { return createHash("sha256").update(origin).digest("hex").slice(0, 24); }
  private save() { const temp = this.file + "." + randomUUID(); writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600, flag: "wx" }); renameSync(temp, this.file); }
  get active() { const value = this.state.active && this.state.connections[this.state.active]; return value ? { id: value.id, origin: value.origin, local: !!value.local } : null; }
  snapshot() { return { enabled: true, active: this.state.active, item: this.pendingItem, connections: Object.values(this.state.connections).map(({ id, origin }) => ({ id, origin })) }; }
  /** Native main-process only. Adopt the embedded gateway's existing login
   * after checking its account. No HTTP route accepts cookies or calls this. */
  async adoptLocal(input: { origin: string; item?: string; accountId: string; cookie: string; expiresAt: number; quiet?: boolean }, stillCurrent: () => Promise<boolean>) {
    const request = desktopOpenRequest(input), url = new URL(request.origin), revision = this.selectionRevision;
    if (this.active || url.protocol !== "http:" || url.hostname !== "localhost" || input.item !== undefined && !/^mp-[a-f0-9-]{36}$/.test(input.item) || !/^[a-f0-9-]{36}$/.test(input.accountId) || !/^openui_multiplayer=[A-Za-z0-9_-]{43}$/.test(input.cookie) || !Number.isFinite(input.expiresAt) || input.expiresAt <= Date.now()) throw new Error("Use the current local OpenUI sign-in");
    const response = await fetch(`${request.origin}/api/multiplayer/me`, { headers: { Origin: request.origin, Cookie: input.cookie }, redirect: "error", signal: AbortSignal.timeout(10000) });
    const me: any = response.ok ? await response.json() : null;
    if (me?.user?.id !== input.accountId || !await stillCurrent() || this.active || revision !== this.selectionRevision) throw new Error("OpenUI sign-in changed. Open the chat again.");
    const id = this.id(request.origin);
    if (!this.state.connections[id] && Object.keys(this.state.connections).length >= 20) throw new Error("Remove an old OpenUI connection first");
    this.state.connections[id] = { id, origin: request.origin, cookie: input.cookie, expiresAt: Math.min(input.expiresAt, Date.now() + 30 * 86400000), local: true };
    this.open(request, !!input.quiet);
  }
  publishingAccount() {
    const connection = this.connection(), cookie = connection.cookie;
    const check = () => { if (this.state.connections[this.state.active || ""] !== connection || connection.cookie !== cookie) throw new Error("OpenUI sign-in changed. Share again from the chosen account."); };
    return { origin: connection.origin, request: async (path: string, method: string, body?: unknown) => {
      check();
      const response = await this.forward(`/api/multiplayer${path}`, method, new Headers({ "Content-Type": "application/json" }), body === undefined ? undefined : new TextEncoder().encode(JSON.stringify(body)).buffer);
      check(); const data: any = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.error || "Could not share this item"), { status: response.status });
      return data;
    } };
  }
  open(input: unknown, quiet = false) {
    const request = desktopOpenRequest(input), id = this.id(request.origin);
    if (!this.state.connections[id]) {
      if (Object.keys(this.state.connections).length >= 20) throw new Error("Remove an old OpenUI connection first");
      this.state.connections[id] = { id, origin: request.origin };
    }
    this.selectionRevision++; this.pendingItem = request.item;
    this.state.active = id; this.save(); this.emit("change", { ...this.snapshot(), item: request.item, ...(quiet ? { quiet: true } : {}) });
    return { ...this.snapshot(), item: request.item };
  }
  select(id: unknown) {
    if (id !== null && (typeof id !== "string" || !Object.hasOwn(this.state.connections, id))) throw new Error("OpenUI connection not found");
    this.selectionRevision++; this.pendingItem = undefined;
    this.state.active = id as string | null; this.save(); this.emit("change", this.snapshot()); return this.snapshot();
  }
  remove(id: string) {
    if (!Object.hasOwn(this.state.connections, id)) throw new Error("OpenUI connection not found");
    this.selectionRevision++; delete this.state.connections[id]; if (this.state.active === id) { this.state.active = null; this.pendingItem = undefined; }
    this.save(); this.emit("change", this.snapshot()); return this.snapshot();
  }
  private connection() {
    const connection = this.state.active && this.state.connections[this.state.active];
    if (!connection) throw new Error("Choose an OpenUI connection");
    return connection;
  }
  private headers(connection: Connection) {
    const headers = new Headers({ Origin: connection.origin });
    if (connection.cookie && (connection.expiresAt || 0) > Date.now()) headers.set("Cookie", connection.cookie);
    return headers;
  }
  private target(path: string, connection: Connection) {
    if (!path.startsWith("/api/multiplayer/") || path.includes("\\") || /[\x00-\x1f]/.test(path)) throw new Error("Only the OpenUI account API can cross this connection");
    const target = new URL(path, connection.origin);
    if (target.origin !== connection.origin || target.pathname !== path.split("?")[0] || target.hash || !target.pathname.startsWith("/api/multiplayer/")) throw new Error("Invalid OpenUI API path");
    if (target.pathname === "/api/multiplayer/items/publish" || /^\/api\/multiplayer\/local-sessions(?:\/|$)/.test(target.pathname) && !connection.local) throw new Error("Local files and agents must be shared from their own computer");
    return target;
  }
  async forward(path: string, method: string, inputHeaders: Headers, body?: ArrayBuffer) {
    const connection = this.connection(), target = this.target(path, connection);
    if (inputHeaders.has("authorization")) throw new Error("Agent keys must use their own OpenUI address");
    const headers = this.headers(connection);
    for (const name of ["content-type", "if-none-match"]) { const value = inputHeaders.get(name); if (value) headers.set(name, value); }
    const before = connection.cookie;
    const authPath = /\/(?:login|accept|setup|logout)$/.test(target.pathname);
    const revision = authPath ? (this.authRevision.get(connection.id) || 0) + 1 : undefined;
    if (revision) this.authRevision.set(connection.id, revision);
    const response = await fetch(target, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(60_000) });
    // A late response from a removed connection or an older login cannot restore
    // its credential or overwrite a newer one.
    if (this.state.connections[connection.id] === connection && (authPath ? this.authRevision.get(connection.id) === revision : connection.cookie === before)) {
      let changed = false;
      if (response.status === 401 && connection.cookie) { delete connection.cookie; delete connection.expiresAt; changed = true; }
      if (authPath) {
        for (const value of response.headers.getSetCookie()) {
          if (!value.startsWith(`${COOKIE}=`)) continue;
          const token = /^openui_multiplayer=([A-Za-z0-9_-]{43})(?:;|$)/.exec(value)?.[1];
          const maxAge = /(?:^|;)\s*Max-Age=(\d+)/i.exec(value)?.[1];
          if (token && maxAge && Number(maxAge) > 0) { connection.cookie = `${COOKIE}=${token}`; connection.expiresAt = Date.now() + Math.min(Number(maxAge), 30 * 86400) * 1000; }
          else { delete connection.cookie; delete connection.expiresAt; }
          changed = true;
        }
      }
      if (changed) { this.save(); this.emit("credentials", connection.id); }
    }
    const output = new Headers();
    for (const name of ["content-type", "cache-control", "etag", "content-disposition"]) { const value = response.headers.get(name); if (value) output.set(name, value); }
    return new Response(response.body, { status: response.status, headers: output });
  }
  websocket(path: string) {
    const connection = this.connection(), target = new URL(path, connection.origin);
    if (target.pathname !== "/ws" || target.origin !== connection.origin || target.hash || [...target.searchParams.keys()].some(key => !["multiplayer", "updates", "chat", "sessionId"].includes(key))) throw new Error("Invalid OpenUI stream");
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    return { url: target.href, headers: Object.fromEntries(this.headers(connection)) };
  }
  async approveFilePairing(value: string) {
    const url = new URL(value), request = new URLSearchParams(url.hash.slice(1));
    const id = request.get("connect");
    if (url.origin !== this.active?.origin || url.pathname !== "/multiplayer" || !id || !/^[A-Za-z0-9_-]{32}$/.test(id) || request.size !== 1 || !this.headers(this.connection()).has("cookie")) return false;
    // Keep here is already a local user action in the signed-in desktop. Reuse
    // that account's approval without sending its cookie to the sync helper.
    try { return (await this.forward(`/api/multiplayer/device-pairing/${id}/approve`, "POST", new Headers())).ok; }
    catch { return false; }
  }
}
