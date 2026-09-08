import { createHash, randomBytes, randomUUID } from "crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "fs";
import { basename, dirname, join, relative, sep, isAbsolute } from "path";
import { SyncthingRuntime, type SyncthingOptions } from "./syncthingRuntime";
import { SharedFileBridge, type BridgeStatus } from "./sharedFileBridge";
import type { SyncFolder } from "./multiplayerDevices";
import { selectedItemPath } from "./sharedItems";

type Identity = { origin: string; token: string; userId: string; expiresAt: number };
type Binding = { id: string; name: string; kind: "file" | "folder"; localRoot: string; onlyFile?: string; managed?: boolean };
type State = { version: 1; identity?: Identity; bindings: Record<string, Binding>; publications?: Record<string, string> };
export type Publication = { publicationId: string; name: string; kind: "file" | "folder"; deviceId: string };
export type LocalSyncStatus = { state: "syncing" | "reconnecting" | "disconnected"; items: Record<string, BridgeStatus & { path: string; peers: { online: number; total: number } }> };

export function syncOrigin(value: string) {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) throw new Error("Use an HTTPS OpenUI address");
  return url.origin;
}
/** A desktop-side connection. No local path is sent to the other computer.
 * Opening a received item creates a fresh copy; connecting an existing project
 * is a separate explicit binding. Every poll rechecks the server's named grants. */
export class SharedSyncClient {
  readonly engine: SyncthingRuntime;
  private readonly file: string;
  private state: State;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = true;
  private inFlight?: Promise<LocalSyncStatus>;
  private engineStarted = false;
  authenticationEnded = false;
  private bridges = new Map<string, SharedFileBridge>();
  status: LocalSyncStatus = { state: "disconnected", items: {} };
  get hasIdentity() { return !!this.state.identity; }
  get connectionValid() { return !!this.state.identity && this.state.identity.expiresAt > Date.now(); }
  get connectionAccount() { return this.state.identity ? { origin: this.state.identity.origin, userId: this.state.identity.userId } : null; }
  keptItems() { return Object.values(this.state.bindings).map(binding => {
    const item = this.status.items[binding.id];
    const syncState = this.status.state !== "syncing" ? this.status.state : !item ? "unshared" : item.conflicts.length ? "conflict" : item.blocked.length ? "blocked" : !item.peers.online ? "waiting" : item.peers.online < item.peers.total ? "partial" : "connected";
    return { ...item, id: binding.id, name: binding.name, kind: binding.kind, path: this.localPath(binding), syncState };
  }); }
  constructor(readonly options: SyncthingOptions & { incomingDirectory: string; managedDirectory?: string }) {
    mkdirSync(options.directory, { recursive: true, mode: 0o700 }); chmodSync(options.directory, 0o700);
    this.file = join(options.directory, "connection.json");
    this.state = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : { version: 1, bindings: {} };
    if (this.state.version !== 1) throw new Error("Unsupported computer connection");
    this.engine = new SyncthingRuntime({ ...options, directory: join(options.directory, "engine") });
  }
  private save() { const temp = this.file + ".tmp"; writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 }); chmodSync(temp, 0o600); renameSync(temp, this.file); }
  private async request(path: string, method = "GET", body?: unknown, identity = this.state.identity) {
    if (!identity) throw new Error("Connect this computer first");
    const origin = syncOrigin(identity.origin);
    const response = await fetch(`${origin}/api/multiplayer${path}`, { method, headers: { Origin: origin, Authorization: `Bearer ${identity.token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(4000) });
    const data: any = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || "Computer connection failed"), { status: response.status });
    return data;
  }
  async pair(origin: string, name: string, approveInBrowser: (url: string) => Promise<void>, signal?: AbortSignal) {
    if (!this.stopped || this.inFlight) throw new Error("Stop sync before connecting another account");
    origin = syncOrigin(origin);
    // No folder is configured while waiting for the human. Stop the engine
    // during that wait so a slow browser approval cannot outlive its lease.
    await this.engine.start(); const deviceId = this.engine.deviceId; await this.engine.stop();
    const verifier = randomBytes(32).toString("base64url"), challenge = createHash("sha256").update(verifier).digest("base64url");
    const pendingIdentity = { origin, token: "", userId: "", expiresAt: 0 };
    const request = await this.request("/device-pairing", "POST", { name, deviceId, challenge }, pendingIdentity);
    await approveInBrowser(`${origin}/multiplayer#connect=${encodeURIComponent(request.requestId)}`);
    while (Date.now() < request.expiresAt) {
      signal?.throwIfAborted();
      const result = await this.request(`/device-pairing/${request.requestId}/exchange`, "POST", { verifier }, pendingIdentity);
      if (!result.pending) {
        if (this.state.identity && (this.state.identity.userId !== result.userId || this.state.identity.origin !== origin) && Object.keys(this.state.bindings).length) throw new Error("Use a separate local connection for another account");
        this.state.identity = { origin, token: result.token, userId: result.userId, expiresAt: result.expiresAt }; this.authenticationEnded = false; this.save(); return;
      }
      await new Promise(resolve => setTimeout(resolve, 1500));
    }
    throw new Error("Connection link expired. Try again.");
  }
  async keep(id: string, localPath?: string, destination?: { directory: string; check: () => Promise<void> }) {
    if (!/^item-[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid shared item");
    if (destination) { if (localPath) throw new Error("Choose one copy destination"); await destination.check(); }
    await this.request(`/device-sync/items/${id}`, "POST");
    const plan = await this.request("/device-sync/plan");
    const folder: SyncFolder | undefined = plan.folders.find((folder: SyncFolder) => folder.id === id);
    if (!folder) throw new Error("This item is no longer shared");
    if (destination) await destination.check();
    if (this.state.bindings[id]) {
      const existing = this.localPath(this.state.bindings[id]);
      if (destination) {
        const path = relative(destination.directory, existing);
        if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path)) throw new Error("This item is already kept outside this chat's project. Use Run here to choose that copy; its current sync stays connected.");
      }
      return existing;
    }
    if (!folder.name || basename(folder.name) !== folder.name || folder.name.includes("\\") || /[\x00-\x1f]/.test(folder.name)) throw new Error("Invalid shared name");
    let localRoot: string, onlyFile: string | undefined;
    if (localPath) {
      if (lstatSync(localPath).isSymbolicLink()) throw new Error("Choose a real file or folder");
      const canonical = realpathSync(localPath);
      if (folder.kind === "file") {
        if (!lstatSync(canonical).isFile() || basename(canonical) !== folder.name) throw new Error("Choose the matching local file");
        localRoot = dirname(canonical); onlyFile = folder.name;
      } else { if (!lstatSync(canonical).isDirectory()) throw new Error("Choose a local folder"); localRoot = canonical; }
    } else {
      const incoming = destination?.directory || this.options.incomingDirectory;
      if (!destination) mkdirSync(incoming, { recursive: true, mode: 0o700 });
      // Never reuse a pre-existing folder: that could silently adopt unrelated
      // files, even if somebody guessed the incoming item's name.
      const safe = folder.name.replace(/[^a-zA-Z0-9._ -]/g, "_").slice(0, 80);
      if (destination) localRoot = mkdtempSync(join(realpathSync(incoming), `${safe}-`));
      else { localRoot = join(realpathSync(incoming), `${safe}-${id.slice(5, 13)}`); mkdirSync(localRoot, { mode: 0o700 }); }
      if (folder.kind === "file") onlyFile = folder.name;
    }
    const binding: Binding = { id, name: folder.name, kind: folder.kind, localRoot, onlyFile };
    this.bridge(binding); this.state.bindings[id] = binding; this.save();
    return this.localPath(binding);
  }
  /** Local publisher startup already holds the saved membership. Avoid writing
   * and re-fetching the same grant on every source scan. */
  hasItem(id: string) { return Object.hasOwn(this.state.bindings, id); }
  async publish(path: unknown, kind: unknown, register: (input: Publication) => Promise<{ id: string }>) {
    const selected = selectedItemPath(path, kind);
    this.start(); await this.tick();
    if (this.status.state !== "syncing" || !this.engine.deviceId) throw new Error("Reconnect this computer before sharing a local item");
    const key = createHash("sha256").update(selected.kind).update("\0").update(selected.path).digest("hex");
    this.state.publications ||= {};
    if (!this.state.publications[key]) { this.state.publications[key] = randomUUID(); this.save(); }
    const result = await register({ publicationId: this.state.publications[key], name: selected.name, kind: selected.kind, deviceId: this.engine.deviceId });
    if (!/^item-[a-f0-9-]{36}$/.test(result.id)) throw new Error("Invalid published item");
    await this.keep(result.id, selected.path); this.start();
    return result.id;
  }
  /** Gateway-only copies are generated beneath its configured private root.
   * They can start empty, without sending a placeholder over a real file. */
  async keepManaged(id: string) {
    if (!this.options.managedDirectory || !/^item-[a-f0-9-]{36}$/.test(id)) throw new Error("Invalid managed item");
    await this.request(`/device-sync/items/${id}`, "POST");
    const plan = await this.request("/device-sync/plan");
    const folder: SyncFolder | undefined = plan.folders.find((folder: SyncFolder) => folder.id === id);
    if (!folder || !folder.name || basename(folder.name) !== folder.name || folder.name.includes("\\")) throw new Error("Invalid managed item");
    if (this.hasItem(id)) return this.localPath(this.state.bindings[id]);
    mkdirSync(this.options.managedDirectory, { recursive: true, mode: 0o700 });
    const localRoot = join(realpathSync(this.options.managedDirectory), id);
    mkdirSync(localRoot, { recursive: true, mode: 0o700 });
    const binding: Binding = { id, name: folder.name, kind: folder.kind, localRoot, onlyFile: folder.kind === "file" ? folder.name : undefined, managed: true };
    this.bridge(binding); this.state.bindings[id] = binding; this.save();
    return this.localPath(binding);
  }
  private localPath(binding: Binding) { return binding.onlyFile ? join(binding.localRoot, binding.onlyFile) : binding.localRoot; }
  private staging(id: string) { return join(this.options.directory, "items", id, "staging"); }
  private bridge(binding: Binding) {
    let bridge = this.bridges.get(binding.id);
    if (!bridge) {
      if (binding.managed && (!this.options.managedDirectory || binding.localRoot !== join(realpathSync(this.options.managedDirectory), binding.id))) throw new Error("Managed copies must stay inside this gateway's item directory");
      mkdirSync(this.staging(binding.id), { recursive: true, mode: 0o700 });
      bridge = new SharedFileBridge(binding.localRoot, realpathSync(this.staging(binding.id)), join(this.options.directory, "items", binding.id, "journal.json"), binding.onlyFile, !!binding.managed);
      this.bridges.set(binding.id, bridge);
    }
    return bridge;
  }
  async forget(id: string) {
    await this.request(`/device-sync/items/${id}`, "DELETE");
    delete this.state.bindings[id]; this.bridges.delete(id); this.save();
    if (!this.stopped) await this.tick(); // Leave both copies on disk.
  }
  async tick(): Promise<LocalSyncStatus> {
    if (this.inFlight) return this.inFlight;
    const run = async (): Promise<LocalSyncStatus> => {
      try {
        const result = await this.request("/device-sync/plan");
        const folders: SyncFolder[] = result.folders.filter((folder: SyncFolder) => Object.hasOwn(this.state.bindings, folder.id));
        if (!this.engineStarted) { await this.engine.start(); this.engineStarted = true; }
        // Revoke transport before reading/writing any working copies.
        await this.engine.apply(folders.map(folder => ({ ...folder, stagingPath: this.staging(folder.id) })));
        // An authorized plan alone does not mean another copy is online. Read
        // connections once per cycle and count only this item's approved peers.
        // These counts describe connectivity, never delivery acknowledgements.
        const connections = folders.length ? (await this.engine.request("system/connections")).connections : {};
        const items: LocalSyncStatus["items"] = {};
        for (const folder of folders) {
          const binding = this.state.bindings[folder.id];
          const peers = { online: folder.peers.filter(peer => connections?.[peer.deviceId]?.connected === true).length, total: folder.peers.length };
          items[folder.id] = { ...this.bridge(binding).tick(), path: this.localPath(binding), peers };
        }
        this.authenticationEnded = false;
        return this.status = { state: "syncing", items };
      } catch (error) {
        // The engine is also independently supervised against parent crashes.
        await this.engine.stop(); this.engineStarted = false;
        this.authenticationEnded = [401, 403].includes((error as { status?: number }).status || 0);
        return this.status = { state: this.authenticationEnded ? "disconnected" : "reconnecting", items: {} };
      }
    };
    this.inFlight = run(); try { return await this.inFlight; } finally { this.inFlight = undefined; }
  }
  start() {
    if (!this.stopped) return;
    this.stopped = false;
    const loop = async () => { await this.tick(); if (!this.stopped) this.timer = setTimeout(loop, 1500); };
    void loop();
  }
  async stop() { this.stopped = true; clearTimeout(this.timer); await this.inFlight; await this.engine.stop(); this.engineStarted = false; this.status = { state: "disconnected", items: {} }; }
}
