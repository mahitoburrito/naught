import { createHash } from "crypto";
import { existsSync, readdirSync } from "fs";
import { homedir, hostname } from "os";
import { join } from "path";
import { ensureSyncthing } from "./syncthingInstall";
import { SharedSyncClient, syncOrigin, type Publication } from "./sharedSyncClient";
import { selectedItemPath } from "./sharedItems";
import { checkLocalProject, type LocalProject } from "./localRunnerProjects";
import type { MultiplayerDevices } from "./multiplayerDevices";
import type { MultiplayerStore } from "./multiplayerStore";
import type { SyncthingOptions } from "./syncthingRuntime";

export const nativeSyncDirectory = () => process.env.OPENUI_NATIVE_SYNC_DIR || join(homedir(), ".openui-native-sync");
export const nativeSyncBinary = () => ensureSyncthing(join(nativeSyncDirectory(), "engine-cache"));
export type NativeSyncOptions = { binary?: () => Promise<string>; directory?: string; transport?: Pick<SyncthingOptions, "loopbackOnly" | "peerAddresses"> };
export type KeepRequest = { origin: string; id: string };
export function parseKeepRequest(value: unknown): KeepRequest {
  const request = value as Partial<KeepRequest> | null;
  if (!request || typeof request.origin !== "string" || typeof request.id !== "string" || !/^item-[a-f0-9-]{36}$/.test(request.id)) throw new Error("This shared-item link is invalid");
  return { origin: syncOrigin(request.origin), id: request.id };
}
export function parseKeepLink(value: string, scheme = "openui"): KeepRequest {
  if (value.length > 4096) throw new Error("This shared-item link is too long");
  const url = new URL(value);
  if (url.protocol !== `${scheme}:` || url.hostname !== "keep" || !["", "/"].includes(url.pathname) || url.username || url.password || url.port || url.hash || [...url.searchParams.keys()].some(key => !["origin", "item"].includes(key)) || url.searchParams.getAll("origin").length !== 1 || url.searchParams.getAll("item").length !== 1) throw new Error("This OpenUI link is invalid");
  return parseKeepRequest({ origin: url.searchParams.get("origin"), id: url.searchParams.get("item") });
}

/** The gateway binds original local items and checked copies from remote
 * publishers. Each account gets a separate internal device, without minting
 * another browser login or giving its device key to a recipient. */
export class NativeFilePublisher {
  private clients = new Map<string, SharedSyncClient>();
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;
  private stopped = false;
  state: "preparing" | "ready" | "reconnecting" = "preparing";
  constructor(readonly store: MultiplayerStore, readonly devices: MultiplayerDevices, readonly origin: string, readonly options: NativeSyncOptions = {}) {}
  status(id: string) {
    const client = this.clients.get(this.store.state.items?.[id]?.userId || "");
    if (!client) return this.state;
    return client.status.state === "syncing" && client.status.items[id] ? "ready" : client.hasItem(id) ? "reconnecting" : "preparing";
  }
  start() {
    const loop = async () => {
      if (this.stopped) return;
      this.running = this.reconcile(); await this.running; this.running = undefined;
      if (!this.stopped) this.timer = setTimeout(loop, 1500);
    };
    void loop();
  }
  private async reconcile() {
    for (const owner of this.store.state.users.filter(user => user.passwordHash && !user.disabled)) {
      const items = Object.entries(this.store.state.items || {}).filter(([id, item]) => item.userId === owner.id && (Object.keys(item.sharedWith).some(id => !this.store.user(id)?.disabled) || this.devices.hasLocalRequests(id)));
      let client = this.clients.get(owner.id);
      try {
        if (!items.length && !client) continue;
        if (!client) {
          this.state = "preparing";
          const binary = await (this.options.binary || nativeSyncBinary)();
          if (this.stopped) return;
          const base = this.options.directory || join(this.store.directory, "native-publisher");
          client = new SharedSyncClient({ binary, directory: owner.role === "owner" ? base : join(base, "accounts", owner.id), incomingDirectory: join(this.store.directory, "unused-incoming"), managedDirectory: join(this.store.directory, "published-files"), ...this.options.transport });
          this.clients.set(owner.id, client);
        }
        if (!client.hasIdentity) {
          await client.pair(this.origin, "Sharing service", async url => { this.devices.approve(owner, new URLSearchParams(new URL(url).hash.slice(1)).get("connect")!); });
          this.devices.markPublisher(owner, client.engine.deviceId);
        }
        if (this.stopped) return;
        client.start();
        for (const [id, item] of items) if (!client.hasItem(id)) {
          if (item.publicationId) await client.keepManaged(id);
          else await client.keep(id, item.sourcePath);
        }
        // Retain private local bindings, but a no-recipient item must leave its
        // transport membership. Re-sharing reconnects through the same helper.
        for (const item of client.keptItems()) if (!items.some(([id]) => id === item.id)) await client.forget(item.id);
        this.state = client.status.state === "disconnected" ? "reconnecting" : "ready";
      } catch { this.state = "reconnecting"; }
    }
  }
  async stop() { this.stopped = true; clearTimeout(this.timer); await this.running; await Promise.allSettled([...this.clients.values()].map(client => client.stop())); }
}

export type NativeSyncNotice = { state: "preparing" | "connecting" | "syncing" | "ready" | "error"; text: string; key?: string; name?: string; path?: string };
export class NativeFileSync {
  private clients = new Map<string, SharedSyncClient>();
  private pending = new Map<string, Promise<string>>();
  private queues = new Map<string, Promise<unknown>>();
  private stopped = false;
  private controller = new AbortController();
  private opening = new Map<string, ReturnType<typeof setTimeout>>();
  notice: NativeSyncNotice | null = null;
  constructor(readonly options: NativeSyncOptions & { openBrowser: (url: string) => Promise<void>; notify: (notice: NativeSyncNotice) => void; openLocal: (path: string) => Promise<void>; incomingDirectory?: string }) {}
  private get directory() { return this.options.directory || nativeSyncDirectory(); }
  private announce(notice: NativeSyncNotice) { this.notice = notice; this.options.notify(notice); }
  private async client(origin: string) {
    const key = createHash("sha256").update(origin).digest("hex").slice(0, 24);
    let client = this.clients.get(key);
    if (!client) {
      const binary = await (this.options.binary || (() => ensureSyncthing(join(this.directory, "engine-cache"))))();
      client = this.clients.get(key) || new SharedSyncClient({ binary, directory: join(this.directory, "connections", key), incomingDirectory: this.options.incomingDirectory || join(homedir(), "OpenUI Shared"), ...this.options.transport });
      this.clients.set(key, client);
    }
    return { key, client };
  }
  async restore() {
    const connections = join(this.directory, "connections");
    if (!existsSync(connections)) return;
    // Restore from private local records; never start an unknown origin named
    // by a web page until the user asks to keep an item there.
    const { readFileSync } = await import("fs");
    for (const entry of readdirSync(connections)) {
      if (this.stopped || !/^[a-f0-9]{24}$/.test(entry)) continue;
      try {
        const saved = JSON.parse(readFileSync(join(connections, entry, "connection.json"), "utf8"));
        const origin = syncOrigin(saved.identity?.origin);
        if (entry !== createHash("sha256").update(origin).digest("hex").slice(0, 24)) continue;
        const { client } = await this.client(origin); client.start();
      } catch { /* An unavailable/expired connection does not prevent startup. */ }
    }
  }
  keep(input: unknown): Promise<string> { return this.keepWith(input); }
  /** Trusted native entry point only: neither web links nor renderer messages
   * can choose a filesystem destination or supply this permission callback. */
  keepInProject(input: KeepRequest & { userId: string; project: LocalProject }, check: () => Promise<void>) {
    checkLocalProject(input.project);
    return this.keepWith(input, { userId: input.userId, project: input.project, check });
  }
  private keepWith(input: unknown, target?: { userId: string; project: LocalProject; check: () => Promise<void> }): Promise<string> {
    const request = parseKeepRequest(input), itemKey = `${request.origin}/${request.id}${target ? "/" + target.userId + "/" + target.project.path : ""}`;
    const existing = this.pending.get(itemKey); if (existing) return existing;
    const previous = this.queues.get(request.origin) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      if (this.stopped) throw new Error("OpenUI is closing");
      if (target) { await target.check(); checkLocalProject(target.project); }
      this.announce({ state: "preparing", text: "Preparing file sync…" });
      const { key, client } = await this.client(request.origin);
      if (!client.connectionValid || client.authenticationEnded) {
        await client.stop();
        this.announce({ state: "connecting", text: "Connect this computer in the browser once." });
        await client.pair(request.origin, hostname().split(".")[0] || "My computer", this.options.openBrowser, this.controller.signal);
      }
      const destination = target ? { directory: target.project.path, check: async () => {
        await target.check(); checkLocalProject(target.project);
        if (this.stopped) throw new Error("OpenUI is closing");
        if (client.connectionAccount?.userId !== target.userId) throw new Error("Connect file sync with this chat's own desktop account");
      } } : undefined;
      const path = await client.keep(request.id, undefined, destination); client.start();
      const item = client.keptItems().find(item => item.id === request.id)!;
      this.announce({ state: "syncing", text: `Keeping ${item.name} in sync…`, name: item.name, key });
      // A file may not have arrived yet. Don't open an empty path or claim that
      // all folder files are current merely because its directory exists.
      const openWhenReady = async () => {
        if (this.stopped) return;
        if (client.authenticationEnded) { this.opening.delete(itemKey); this.announce({ state: "error", text: "This computer connection ended. Open Keep in sync to reconnect." }); return; }
        if (client.keptItems().find(item => item.id === request.id)?.syncState === "unshared") { this.opening.delete(itemKey); this.announce({ state: "error", text: "Sharing ended for this item. Any saved copy stays on this computer." }); return; }
        if (!existsSync(path)) { const timer = setTimeout(openWhenReady, 1500); timer.unref(); this.opening.set(itemKey, timer); return; }
        this.opening.delete(itemKey);
        this.announce({ state: "ready", text: `${item.name} is kept on this computer. Saved edits sync both ways.`, name: item.name, path, key });
        if (!target) try { await this.options.openLocal(path); } catch { this.announce({ state: "error", text: "Your local copy is saved, but its window could not open.", path, key }); }
      };
      clearTimeout(this.opening.get(itemKey)); await openWhenReady();
      return path;
    }).catch(error => { this.announce({ state: "error", text: error.message || "Could not keep this item. Try again." }); throw error; }).finally(() => { this.pending.delete(itemKey); if (this.queues.get(request.origin) === operation) this.queues.delete(request.origin); });
    this.pending.set(itemKey, operation); this.queues.set(request.origin, operation); return operation;
  }
  items() { return [...this.clients].flatMap(([key, client]) => client.keptItems().map(item => ({ ...item, ...client.connectionAccount, key, connection: client.status.state }))); }
  publish(input: { origin: string; userId: string; path: unknown; kind: unknown }, register: (input: Publication) => Promise<{ id: string }>) {
    const origin = syncOrigin(input.origin), selected = selectedItemPath(input.path, input.kind);
    const previous = this.queues.get(origin) || Promise.resolve();
    const operation = previous.catch(() => {}).then(async () => {
      if (this.stopped) throw new Error("OpenUI is closing");
      this.announce({ state: "preparing", text: `Preparing ${selected.name} for ongoing sharing…` });
      const { key, client } = await this.client(origin);
      if (!client.connectionValid || client.authenticationEnded) {
        await client.stop();
        this.announce({ state: "connecting", text: "Connecting this computer for file sync…" });
        await client.pair(origin, hostname().split(".")[0] || "My computer", this.options.openBrowser, this.controller.signal);
      }
      if (client.connectionAccount?.userId !== input.userId) throw new Error("Sign in with the account connected for file sync on this computer");
      const id = await client.publish(selected.path, selected.kind, register);
      this.announce({ state: "ready", text: `${selected.name} is connected. Later saved edits sync both ways.`, key, path: selected.path, name: selected.name });
      return id;
    }).catch(error => { this.announce({ state: "error", text: error.message || "Could not share this item" }); throw error; }).finally(() => { if (this.queues.get(origin) === operation) this.queues.delete(origin); });
    this.queues.set(origin, operation); return operation;
  }
  async stop() { this.stopped = true; this.controller.abort(); for (const timer of this.opening.values()) clearTimeout(timer); this.opening.clear(); await Promise.allSettled([...this.clients.values()].map(client => client.stop())); }
}
