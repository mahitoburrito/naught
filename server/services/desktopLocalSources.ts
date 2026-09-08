import { randomUUID } from "crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { DesktopConnections } from "./desktopConnections";
import { DesktopRunnerConnection } from "./desktopRunnerConnection";
import type { PublishingAccount } from "./desktopPublishing";
import { LocalCodexSourceHost, restoreLocalSourceFences, type LocalSourceAccess } from "./localCodexSourceHost";
import type { LocalChatBridge, LocalChatSession } from "./localSessionChat";
import { syncOrigin } from "./sharedSyncClient";

const SESSION = /^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const LOCAL = /^[A-Za-z0-9_-]{1,160}$/;
type Source = { id: string; localId: string; name: string; agent?: "codex" | "claude" };
type Runtime = { userId: string; origin: string; file: string; sources: Source[]; mirrored: Map<string, string>; skipped: Set<string>; failed?: boolean };
type ShareInput = { userId?: unknown; message?: unknown; permission?: unknown };

/** Restore retired/frozen input fences before the desktop accepts local writes.
 * Only private account-hash directories under our own source root are visited. */
export function restoreDesktopSourceFences(directory: string) {
  if (!existsSync(directory)) return;
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid personal source directory");
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!/^[a-f0-9]{64}$/.test(entry.name)) continue;
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error("Invalid personal source account");
    restoreLocalSourceFences(join(directory, entry.name, "runners"));
  }
}

/** Original local chats have a source-only outbound connection. The receiving
 * runner remains separate, so even a same-computer share must pass through the
 * protected project choice and positive retirement of the original terminal. */
export class DesktopLocalSources {
  private readonly link: DesktopRunnerConnection;
  private readonly runtimes = new Map<string, Runtime>();
  private revision = 0;
  private closed = false;
  private syncing = false;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly changed = () => { this.revision++; };
  constructor(private readonly options: { connections: DesktopConnections; directory: string; name: string; chat: LocalChatBridge; access: LocalSourceAccess; enumerate?: () => LocalChatSession[] }) {
    options.connections.on("change", this.changed); options.connections.on("credentials", this.changed);
    this.link = new DesktopRunnerConnection({ ...options, kind: "source", createHost: identity => {
      const file = join(dirname(identity.directory), "sources.json");
      let sources: Source[] = [];
      if (existsSync(file)) {
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256 * 1024 || stat.mode & 0o077 || process.getuid && stat.uid !== process.getuid()) throw new Error("Local source identities need a private regular file");
        const saved = JSON.parse(readFileSync(file, "utf8"));
        if (saved.version !== 1 || saved.userId !== identity.userId || saved.origin !== identity.origin || saved.hostId !== identity.id || !Array.isArray(saved.sources) || saved.sources.length > 1000) throw new Error("Local sources belong to another account");
        sources = saved.sources;
        const ids = new Set(), locals = new Set();
        for (const source of sources) {
          if (source?.agent !== undefined && !["codex", "claude"].includes(source.agent)) throw new Error("Invalid saved local agent");
          if (!source || !SESSION.test(source.id) || !LOCAL.test(source.localId) || typeof source.name !== "string" || !source.name || source.name.length > 200 || ids.has(source.id) || locals.has(source.localId)) throw new Error("Invalid saved local source");
          ids.add(source.id); locals.add(source.localId);
        }
      }
      const runtime: Runtime = { userId: identity.userId, origin: identity.origin, file, sources, mirrored: new Map(), skipped: new Set() };
      const host = new LocalCodexSourceHost({ ...identity, chat: options.chat, access: options.access, source: id => {
        if (runtime.failed) throw new Error("The local source journal is unavailable");
        const source = runtime.sources.find(row => row.id === id);
        return source ? { userId: identity.userId, agent: source.agent || "codex", sourceSessionId: source.localId } : undefined;
      } });
      this.runtimes.set(identity.id, runtime); return host;
    } });
    this.link.on("change", () => {
      const identity = this.link.currentHost(), runtime = identity && this.runtimes.get(identity.hostId);
      if (runtime) { runtime.mirrored.clear(); runtime.skipped.clear(); void this.syncPrivate(); }
    });
    this.timer = setInterval(() => { void this.syncPrivate(); }, 2000); this.timer.unref();
  }
  private save(hostId: string, runtime: Runtime, sources: Source[]) {
    const temporary = `${runtime.file}.${randomUUID()}.tmp`;
    try {
      if (runtime.failed) throw new Error("Local source journal failed");
      const bytes = JSON.stringify({ version: 1, hostId, userId: runtime.userId, origin: runtime.origin, sources });
      if (sources.length > 1000 || Buffer.byteLength(bytes) > 256 * 1024) throw new Error("Too many saved local sources");
      const fd = openSync(temporary, "wx", 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, runtime.file);
      const dir = openSync(dirname(runtime.file), "r"); try { fsyncSync(dir); } finally { closeSync(dir); }
      runtime.sources = sources;
    } catch (error) { runtime.failed = true; try { unlinkSync(temporary); } catch {} throw error; }
  }
  /** Only native callers use this to distinguish an existing personal mirror
   * from an older embedded-gateway source. Nothing is exposed to another user. */
  owns(localId: string) {
    const identity = this.link.currentHost();
    if (identity) return !!this.runtimes.get(identity.hostId)?.sources.some(row => row.localId === localId);
    return [...this.runtimes.values()].some(runtime => runtime.origin === this.options.connections.active?.origin && runtime.sources.some(row => row.localId === localId));
  }
  private sourceFor(hostId: string, runtime: Runtime, info: LocalChatSession) {
    const name = info.name.slice(0, 200) || "Agent chat";
    let source = runtime.sources.find(row => row.localId === info.sessionId);
    if (source && (source.agent || "codex") !== info.agent) throw new Error("This local chat changed its agent identity");
    if (!source || source.name !== name) {
      source = { id: source?.id || `mp-${randomUUID()}`, localId: info.sessionId, name, agent: info.agent };
      this.save(hostId, runtime, [...runtime.sources.filter(row => row.localId !== info.sessionId), source]);
    }
    return source;
  }
  /** One private account snapshot per new/renamed chat, then only on reconnect.
   * No invitation, directory, history bytes or agent login is published here. */
  async syncPrivate() {
    if (this.closed || this.syncing || !this.options.enumerate) return;
    const identity = this.link.currentHost(), runtime = identity && this.runtimes.get(identity.hostId);
    if (!identity || !runtime || runtime.failed) return;
    this.syncing = true; const revision = this.revision;
    const current = () => !this.closed && revision === this.revision && this.link.currentHost()?.hostId === identity.hostId;
    try {
      const account = this.options.connections.publishingAccount();
      const fingerprint = (info: LocalChatSession) => `${info.agent}\n${info.name.slice(0, 200)}\n${!!this.options.access.terminal(info.sessionId)}`;
      const candidates = this.options.enumerate().filter(info => LOCAL.test(info.sessionId) && ["codex", "claude"].includes(info.agent) && !runtime.skipped.has(info.sessionId) && runtime.mirrored.get(info.sessionId) !== fingerprint(info));
      // Older local shares already have an embedded-gateway identity. Keep it.
      if (this.options.connections.active?.local && candidates.some(info => !runtime.sources.some(row => row.localId === info.sessionId))) {
        const chats = await account.request("/sessions", "GET"); if (!current()) return;
        for (const info of candidates) if (!runtime.sources.some(row => row.localId === info.sessionId) && chats.some((chat: any) => chat.sourceSessionId === info.sessionId)) runtime.skipped.add(info.sessionId);
      }
      for (const info of candidates) {
        if (!current()) return;
        const connected = !!this.options.access.terminal(info.sessionId);
        if (runtime.skipped.has(info.sessionId) || !connected && !runtime.sources.some(row => row.localId === info.sessionId)) continue;
        const source = this.sourceFor(identity.hostId, runtime, info);
        await account.request("/source-sessions/private", "POST", { id: source.id, hostId: identity.hostId, sourceSessionId: source.localId, name: source.name, agent: info.agent, connected });
        if (!current()) return;
        runtime.mirrored.set(info.sessionId, `${info.agent}\n${info.name.slice(0, 200)}\n${connected}`);
      }
    } catch { /* A disconnected or signed-out account retries without sharing. */ }
    finally { this.syncing = false; }
  }
  async share(localId: string, input: ShareInput, account: PublishingAccount = this.options.connections.publishingAccount()) {
    if (!LOCAL.test(localId) || !input || Object.keys(input).some(key => !["userId", "message", "permission"].includes(key))) throw new Error("Choose one exact local chat");
    const revision = this.revision, end = Date.now() + 15000;
    const check = () => { if (this.closed || revision !== this.revision || this.options.connections.active?.origin !== account.origin) throw new Error("OpenUI sign-in changed. Share from your chosen account."); };
    check();
    while (!this.link.currentHost() && Date.now() < end) { await new Promise(resolve => setTimeout(resolve, 100)); check(); }
    const identity = this.link.currentHost();
    if (!identity || identity.origin !== account.origin) throw new Error("Your computer is reconnecting. Try sharing again shortly.");
    const runtime = this.runtimes.get(identity.hostId);
    if (!runtime || runtime.failed) throw new Error("Your local chat connection is unavailable");
    const intent = await account.request("/source-session-intents", "POST", { ...input, hostId: identity.hostId });
    check();
    if (intent.userId !== identity.userId) throw new Error("Use this desktop's own OpenUI agent account");
    let source = runtime.sources.find(row => row.localId === localId);
    if (!source) {
      const info = await this.options.chat.info(localId); check();
      if (!info || info.agent !== "codex" || !this.options.access.terminal(localId)) throw new Error("Choose a live Codex chat on this desktop");
      // Re-read after the await: simultaneous Share calls reuse one identity.
      source = runtime.sources.find(row => row.localId === localId);
      if (!source) {
        source = this.sourceFor(identity.hostId, runtime, info);
      }
    }
    if ((source.agent || "codex") !== "codex") throw new Error("Protected local sharing currently needs a Codex chat");
    check();
    const result = await account.request("/source-sessions", "POST", { ...input, id: source.id, hostId: identity.hostId, sourceSessionId: source.localId, name: source.name });
    check(); return result;
  }
  close() { this.closed = true; clearInterval(this.timer); this.link.close(); this.options.connections.off("change", this.changed); this.options.connections.off("credentials", this.changed); }
}

/** Only two fixed sharing actions accept a local agent's revocable bearer key.
 * The native publisher checks the selected origin before either request. */
export function agentSourceAccount(origin: string, authorization: string): PublishingAccount {
  origin = syncOrigin(origin);
  if (!/^Bearer [A-Za-z0-9_-]{43}$/.test(authorization)) throw new Error("Use your own OpenUI agent key");
  return { origin, request: async (path, method, body) => {
    if (!["/source-session-intents", "/source-sessions"].includes(path) || method !== "POST") throw new Error("Invalid local session action");
    const response = await fetch(`${origin}/api/multiplayer${path}`, { method, headers: { Authorization: authorization, Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(60000) });
    const result: any = await response.json();
    if (!response.ok) throw Object.assign(new Error(result.error || "Could not share this chat"), { status: response.status });
    return result;
  } };
}
