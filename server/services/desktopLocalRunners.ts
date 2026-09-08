import { randomUUID } from "crypto";
import { EventEmitter } from "events";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { basename, dirname, join, relative, isAbsolute, sep } from "path";
import { DesktopConnections } from "./desktopConnections";
import { DesktopRunnerConnection } from "./desktopRunnerConnection";
import { CodexRunnerHost, type CodexRunnerProvider } from "./codexRunnerHost";
import { LocalRunnerProjects, LOCAL_PROJECT_CWD, selectedProjectItem, type LocalProject } from "./localRunnerProjects";
import { type PublishingAccount } from "./desktopPublishing";
import { nativeToolPage } from "./nativeToolPage";
import { LocalCodexLogins } from "./localCodexLogins";
import { NativeCodexLogin, type NativeLoginState } from "./nativeCodexLogin";
import { MultiplayerSandbox } from "./multiplayerSandbox";
import { MultiplayerError } from "./multiplayerStore";
import { selectedItemPath } from "./sharedItems";

const SESSION = /^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Input = { sessionId: string; accountId: string };
export type SyncedProjectItem = { id: string; origin?: string; userId?: string; name: string; kind: string; path: string; syncState: string };
export type RunHereState = Input & { phase: "connecting" | "choosing" | "sign-in" | "waiting" | "moving" | "ready" | "error" | "cancelled"; message: string; userCode?: string; verificationUrl?: string; startedAt?: number };
type Helper = { sessionId: string; containerId?: string };
type Runtime = { hostId: string; userId: string; origin: string; projects: LocalRunnerProjects; logins: LocalCodexLogins; helpers: Record<string, Helper>; helperFile: string; failed?: boolean };
type Operation = { input: Input; origin: string; revision: number; state: RunHereState; cancelled: boolean; finished?: boolean; client?: NativeCodexLogin; helperId?: string; runtime?: Runtime; cancelLogin?: () => void; done?: Promise<void> };

/** Orchestrates the existing chat, picker, native login and durable move. The
 * only external entry points take public chat/account IDs, never host paths. */
export class DesktopLocalRunners extends EventEmitter {
  readonly link: DesktopRunnerConnection;
  private sandbox: MultiplayerSandbox;
  private runtimes = new Map<string, Runtime>();
  private operations = new Map<string, Operation>();
  private pending = new Set<Promise<void>>();
  private revision = 0;
  private selected: string | null;
  private closed = false;
  private readonly changed = () => {
    const selected = this.options.connections.active?.id || null;
    if (selected !== this.selected) { this.selected = selected; this.invalidate(); }
  };
  private readonly credentials = (id: string) => { if (id === this.selected) this.invalidate(); };
  constructor(private readonly options: {
    connections: DesktopConnections; directory: string; name: string;
    chooseFolder: (chat: { id: string; name: string; suggestedPath?: string }) => Promise<string | undefined>;
    syncedItems?: () => SyncedProjectItem[];
    publishItem?: (account: PublishingAccount, input: { path: string; kind: "file" | "folder"; userId: string; message?: string }, deadline: number, check: () => Promise<void>) => Promise<any>;
    keepItem?: (input: { origin: string; id: string; userId: string; project: LocalProject }, check: () => Promise<void>) => Promise<string>;
    openBrowser: (url: string) => Promise<void>;
    sandbox?: MultiplayerSandbox;
    provider?: CodexRunnerProvider;
    createLogin?: (input: { containerId: string; proxyIP: string; runnerId: string }) => NativeCodexLogin | Promise<NativeCodexLogin>;
    afterCreateWorkspace?: (runnerId: string) => Promise<void>;
  }) {
    super(); this.sandbox = options.sandbox || new MultiplayerSandbox();
    this.selected = options.connections.active?.id || null;
    options.connections.on("change", this.changed); options.connections.on("credentials", this.credentials);
    this.link = new DesktopRunnerConnection({ connections: options.connections, directory: options.directory, name: options.name, createHost: async identity => {
      const root = dirname(identity.directory), projects = new LocalRunnerProjects({ directory: join(root, "projects"), origin: identity.origin, userId: identity.userId, hostId: identity.id });
      const logins = new LocalCodexLogins({ directory: join(root, "logins"), origin: identity.origin, userId: identity.userId, hostId: identity.id, sandbox: this.sandbox });
      const runtime: Runtime = { hostId: identity.id, userId: identity.userId, origin: identity.origin, projects, logins, helpers: {}, helperFile: join(root, "pending-logins.json") };
      if (existsSync(runtime.helperFile)) {
        const stat = lstatSync(runtime.helperFile);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 32768) throw new Error("Invalid pending native sign-in state");
        runtime.helpers = JSON.parse(readFileSync(runtime.helperFile, "utf8"));
        if (!runtime.helpers || typeof runtime.helpers !== "object" || Array.isArray(runtime.helpers) || Object.keys(runtime.helpers).length > 100 || Object.entries(runtime.helpers).some(([id, helper]) => !SESSION.test(id) || !helper || !SESSION.test(helper.sessionId) || helper.containerId !== undefined && !/^[a-f0-9]{64}$/.test(helper.containerId))) throw new Error("Invalid pending native sign-in binding");
        // A crashed setup ran only native sign-in, never an agent. Stop that
        // exact helper; completed login owners keep their private home volume.
        for (const id of Object.keys(runtime.helpers)) await this.cleanupHelper(runtime, id);
      }
      this.runtimes.set(identity.id, runtime);
      return new CodexRunnerHost({ ...identity, sandbox: this.sandbox, provider: options.provider,
        toolsAvailable: () => this.link.currentHost()?.hostId === identity.id,
        sessionTool: input => ["openui_keep_local", "openui_local_items"].includes(input.name) ? this.localItemsFromRunner(runtime, input) : this.shareFromRunner(runtime, input),
        createWorkspace: async (binding, _checkpoint, preferences) => {
          await this.sandbox.createForLocalProject(binding.runnerId, preferences, projects.plan(binding));
          await options.afterCreateWorkspace?.(binding.runnerId);
        },
        validateWorkspace: async runnerId => { await this.sandbox.validateLocalProject(runnerId, projects.validate(runnerId)); },
        prepareWorkspace: async runnerId => {
          const sessionId = this.sessionForRunner(runtime, runnerId);
          await logins.prepare(sessionId, runnerId);
          return { cwd: LOCAL_PROJECT_CWD };
        },
      });
    } });
  }
  private sessionForRunner(runtime: Runtime, runnerId: string) {
    return runtime.projects.sessionForRunner(runnerId);
  }
  private validate(input: Input) {
    if (!input || Object.keys(input).some(key => !["sessionId", "accountId"].includes(key)) || !SESSION.test(input.sessionId) || !UUID.test(input.accountId)) throw new MultiplayerError("Choose a shared Codex chat");
    return { sessionId: input.sessionId, accountId: input.accountId };
  }
  private key(origin: string, input: Input) { return `${origin}\n${input.accountId}\n${input.sessionId}`; }
  private async localItemsFromRunner(runtime: Runtime, input: { sessionId: string; runnerId: string; generation: number; actorId: string; name: string; args: unknown; expiresAt?: number }) {
    const keep = input.name === "openui_keep_local", args = input.args as { id?: string; name?: string; from?: string; cursor?: string };
    if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(key => !(keep ? ["id", "name", "from"] : ["cursor"]).includes(key)) || !keep && args.cursor !== undefined && (typeof args.cursor !== "string" || !/^item-[a-f0-9-]{36}$/.test(args.cursor))) throw new MultiplayerError("Choose an exact shared item");
    if (keep && ((args.id === undefined) === (args.name === undefined) || args.id !== undefined && (!/^item-[a-f0-9-]{36}$/.test(args.id) || args.from !== undefined) || args.name !== undefined && (typeof args.name !== "string" || !args.name.trim() || args.name.length > 255 || /[\\/\x00-\x1f\x7f]/.test(args.name)) || args.from !== undefined && (typeof args.from !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(args.from)))) throw new MultiplayerError("Choose one shared item ID or exact name, with its owner if needed");
    const deadline = input.expiresAt, revision = this.revision, scope = keep ? "manage" : "read";
    if (!Number.isSafeInteger(deadline) || deadline! <= Date.now() || deadline! > Date.now() + 120000) throw new MultiplayerError("This local-copy request expired. Check local items before retrying.", 409);
    const current = () => {
      const host = this.link.currentHost();
      if (Date.now() >= deadline!) throw new MultiplayerError("This local-copy request expired. Check local items before retrying.", 409);
      if (this.closed || revision !== this.revision || !host || host.hostId !== runtime.hostId || host.userId !== runtime.userId || host.origin !== runtime.origin) throw new MultiplayerError("Reconnect this chat's own OpenUI account", 403);
      if (input.actorId !== runtime.userId) throw new MultiplayerError("This prompt cannot use another person's local files. Ask from this computer's own account.", 403);
      if (runtime.projects.sessionForRunner(input.runnerId) !== input.sessionId) throw new MultiplayerError("This tool belongs to another chat", 403);
    };
    current(); const account = this.options.connections.publishingAccount();
    const binding = async () => {
      current(); const status = await account.request(`/sessions/${input.sessionId}/move`, "GET"); current();
      if (status.state !== "active" || status.hostId !== runtime.hostId || status.runnerId !== input.runnerId || status.generation !== input.generation) throw new MultiplayerError("This chat has moved. Use its current runner.", 409);
    };
    await binding();
    const scopes = await account.request("/automation", "GET"); current();
    if (!Array.isArray(scopes) || !scopes.some(item => item.expiresAt > Date.now() && item.scopes?.includes(scope))) throw new MultiplayerError(`${keep ? "Keeping local files" : "Reading local items"} is off in Agent tools`, 403);
    const project = runtime.projects.validate(input.runnerId);
    const projectPath = (path: string) => {
      const child = relative(project.path, path);
      return child === ".." || child.startsWith(".." + sep) || isAbsolute(child) ? null : LOCAL_PROJECT_CWD + (child ? "/" + child.split(sep).join("/") : "");
    };
    const local = () => (this.options.syncedItems?.() || []).filter(item => item.origin === runtime.origin && item.userId === runtime.userId);
    if (!keep) return { ...nativeToolPage(local().filter(item => projectPath(item.path)).map(item => ({ id: item.id, name: item.name, kind: item.kind, path: projectPath(item.path), syncState: item.syncState, exists: existsSync(item.path) })), args.cursor), instructions: "Use nextCursor for another page until it is null. These paths belong to this chat's chosen project. Sync connection is not a promise that every file has arrived." };
    let id = args.id;
    if (!id) {
      let ownerId: string | undefined;
      if (args.from) {
        const members = await account.request("/members", "GET"); current();
        const owner = members.filter((member: any) => member.id === args.from || member.username?.toLowerCase() === args.from!.toLowerCase());
        if (owner.length !== 1) throw new MultiplayerError("Use an exact OpenUI username for the file owner");
        ownerId = owner[0].id;
      }
      const items = await account.request("/items", "GET"); current();
      const matches = items.filter((item: any) => item.name === args.name && (!ownerId || item.ownerId === ownerId));
      if (matches.length !== 1) throw new MultiplayerError(matches.length ? "More than one shared item has that name. Name its owner or use its item ID." : "That item has not been shared with this account", 404);
      id = matches[0].id;
    }
    const existing = local().find(item => item.id === id);
    if (existing && !projectPath(existing.path)) throw new MultiplayerError("This item is already kept outside this chat's project. Use Run here to choose that copy; its current sync stays connected.", 409);
    if (!this.options.keepItem) throw new MultiplayerError("Open this chat in the desktop app to keep local files", 503);
    let selected: { name: string; kind: string } | undefined;
    const check = async () => {
      await binding();
      try { selected = await account.request("/agent-native-copy-intents", "POST", { id, agentDeadline: deadline }); }
      catch (error) {
        const status = (error as { status?: number }).status;
        if (status === 404) throw new MultiplayerError("This item is no longer shared with this account", 404);
        if (status === 403) throw new MultiplayerError("Keeping local files is off in Agent tools", 403);
        throw error;
      }
      current();
      runtime.projects.validate(input.runnerId);
    };
    const path = await this.options.keepItem({ origin: runtime.origin, id: id!, userId: runtime.userId, project }, check);
    current(); const nativePath = projectPath(path);
    if (!nativePath) throw new MultiplayerError("The copy is outside this chat's chosen project", 409);
    return { id, name: selected?.name, kind: selected?.kind, path: nativePath, exists: existsSync(path), sync: "ongoing", instructions: "This copy is inside the chosen project. Saved edits sync both ways. Files may still be arriving; check the needed file before using it. Repeating Keep reuses this copy." };
  }
  private async shareFromRunner(runtime: Runtime, input: { sessionId: string; runnerId: string; generation: number; actorId: string; name: string; args: unknown; expiresAt?: number }) {
    const file = input.name === "openui_share", args = input.args as { with?: string; message?: string; path?: string; kind?: "file" | "folder" };
    if ((!file && input.name !== "openui_send_session") || !args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(key => !(file ? ["with", "message", "path", "kind"] : ["with", "message"]).includes(key)) || typeof args.with !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(args.with) || args.message !== undefined && (typeof args.message !== "string" || args.message.length > 1000 || /[\x00-\x08\x0b-\x1f\x7f]/.test(args.message))) throw new MultiplayerError("Choose an exact teammate for this chat");
    const deadline = input.expiresAt ?? (file ? 0 : Date.now() + 20000);
    if (!Number.isSafeInteger(deadline) || deadline <= Date.now() || deadline > Date.now() + 120000) throw new MultiplayerError("This sharing request expired. Check Shared before trying again.", 409);
    const revision = this.revision;
    const current = () => {
      const host = this.link.currentHost();
      if (this.closed || revision !== this.revision || !host || host.hostId !== runtime.hostId || host.userId !== runtime.userId || host.origin !== runtime.origin) throw new MultiplayerError("Reconnect this chat's own OpenUI account", 403);
      if (input.actorId !== runtime.userId) throw new MultiplayerError("This prompt cannot use another person's sharing rights. The owner can share from their OpenUI.", 403);
      if (runtime.projects.sessionForRunner(input.runnerId) !== input.sessionId) throw new MultiplayerError("This tool belongs to another chat", 403);
      if (Date.now() >= deadline) throw new MultiplayerError("This sharing request expired. Check Shared before trying again.", 409);
    };
    current();
    const account = this.options.connections.publishingAccount();
    const binding = async () => {
      current();
      const status = await account.request(`/sessions/${input.sessionId}/move`, "GET"); current();
      if (status.state !== "active" || status.hostId !== runtime.hostId || status.runnerId !== input.runnerId || status.generation !== input.generation) throw new MultiplayerError("This chat has moved. Use its current runner.", 409);
      if (!file && status.canShare !== true) throw new MultiplayerError("Only the owner can share this chat. Receiving it does not change ownership.", 403);
    };
    await binding();
    const scopes = await account.request("/automation", "GET"); current();
    if (!Array.isArray(scopes) || !scopes.some(item => item.expiresAt > Date.now() && item.scopes?.includes("share"))) throw new MultiplayerError("Sending sessions is off in Agent tools. Enable it in your OpenUI first.", 403);
    const members = await account.request("/members", "GET"); current();
    const matches = members.filter((member: any) => member.id === args.with || member.username?.toLowerCase() === args.with!.toLowerCase());
    if (matches.length !== 1) throw new MultiplayerError("Use an exact teammate username from OpenUI");
    if (file) {
      if (!this.options.publishItem) throw new MultiplayerError("Open this chat in the desktop app to share project files", 503);
      const selection = () => selectedProjectItem(runtime.projects.validate(input.runnerId), args.path, args.kind);
      const selected = selection();
      const result = await this.options.publishItem(account, { path: selected.path, kind: selected.kind, userId: matches[0].id, message: args.message }, deadline, async () => { await binding(); if (selection().path !== selected.path) throw new MultiplayerError("Choose this project item again", 409); });
      return { id: result.id, recipientName: result.recipientName, notificationId: result.notificationId, url: result.url, kind: selected.kind, sync: "ongoing", instructions: "Shared once. The preview follows saved edits. Keep in sync once on the receiving desktop for a local copy; then saved edits travel both ways." };
    }
    // The existing endpoint checks session ownership again and creates the
    // lasting grant + inbox notification. No account key enters the container.
    const result = await account.request(`/sessions/${input.sessionId}/agent-send`, "POST", { userId: matches[0].id, message: args.message || "", agentDeadline: deadline });
    return { id: result.id, recipientName: result.recipientName, area: result.area, notificationId: result.notificationId, url: result.url };
  }
  private syncedFolders(origin: string, userId: string) {
    return (this.options.syncedItems?.() || []).filter(item => {
      if (item.origin !== origin || item.userId !== userId || item.kind !== "folder" || !/^item-[a-f0-9-]{36}$/.test(item.id)) return false;
      try { return selectedItemPath(item.path, "folder").path === item.path; } catch { return false; }
    });
  }
  /** Native view of THIS account's currently active local project. The gateway
   * supplies a binding, never a filesystem path. No path leaves this method. */
  async project(input: Input) {
    input = this.validate(input);
    const revision = this.revision, host = this.link.currentHost(), origin = this.options.connections.active?.origin;
    if (!host || host.origin !== origin || host.userId !== input.accountId) return null;
    const runtime = this.runtimes.get(host.hostId); if (!runtime) return null;
    try {
      const status = await this.options.connections.publishingAccount().request(`/sessions/${input.sessionId}/move`, "GET");
      if (revision !== this.revision || this.link.currentHost()?.hostId !== host.hostId || status.state !== "active" || status.hostId !== host.hostId || !SESSION.test(status.runnerId)) return null;
      if (runtime.projects.sessionForRunner(status.runnerId) !== input.sessionId) return null;
      const project = runtime.projects.validate(status.runnerId);
      const item = this.syncedFolders(origin, input.accountId).find(item => item.path === project.path);
      const states = ["connected", "waiting", "partial", "conflict", "blocked", "reconnecting", "disconnected", "unshared"];
      return { ...input, name: item?.name || basename(project.path), syncState: item ? states.includes(item.syncState) ? item.syncState : "reconnecting" : "local" };
    } catch { return null; }
  }
  snapshot(input: Input) {
    this.validate(input);
    const origin = this.options.connections.active?.origin;
    const operation = origin && this.operations.get(this.key(origin, input));
    return operation && operation.revision === this.revision ? { ...operation.state } : null;
  }
  start(input: Input) {
    input = this.validate(input);
    if (this.closed) throw new MultiplayerError("Open the desktop app again", 503);
    const origin = this.options.connections.active?.origin;
    if (!origin) throw new MultiplayerError("Connect this desktop to OpenUI first", 409);
    const key = this.key(origin, input), old = this.operations.get(key);
    // Cancellation still owns its login helper until cleanup finishes. A fast
    // second click must not create two consumers of this chat's login.
    if (old && !old.finished) {
      if (!old.cancelled) return { accepted: true };
      throw new MultiplayerError("This chat's local setup is still finishing. Try again shortly.", 409);
    }
    if (!old && this.operations.size >= 2000) throw new MultiplayerError("Open the desktop app again before starting another local setup", 409);
    const operation: Operation = { input, origin, revision: this.revision, cancelled: false, state: { ...input, phase: "connecting", message: "Connecting this computer…", startedAt: Date.now() } };
    this.operations.set(key, operation); this.emit("change", operation.state);
    operation.done = this.run(operation).finally(() => { operation.finished = true; this.pending.delete(operation.done!); });
    this.pending.add(operation.done);
    return { accepted: true };
  }
  private current(operation: Operation) {
    if (this.closed || operation.cancelled || operation.revision !== this.revision || this.options.connections.active?.origin !== operation.origin) throw new MultiplayerError("Local setup was cancelled", 409);
  }
  private set(operation: Operation, phase: RunHereState["phase"], message: string, details: Partial<NativeLoginState> = {}) {
    operation.state = { ...operation.input, phase, message, startedAt: operation.state.startedAt, ...(details.userCode ? { userCode: details.userCode, verificationUrl: details.verificationUrl } : {}) };
    if (operation.revision === this.revision) this.emit("change", { ...operation.state });
  }
  private saveHelpers(runtime: Runtime, next: Record<string, Helper>) {
    if (runtime.failed) throw new MultiplayerError("Restart OpenUI to recover the local sign-in journal", 503);
    const temporary = `${runtime.helperFile}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, "wx", 0o600);
      try { writeFileSync(fd, JSON.stringify(next)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, runtime.helperFile);
      const directory = openSync(dirname(runtime.helperFile), "r");
      try { fsyncSync(directory); } finally { closeSync(directory); }
      runtime.helpers = next;
    } catch (error) { runtime.failed = true; throw error; }
    finally { try { unlinkSync(temporary); } catch {} }
  }
  private async cleanupHelper(runtime: Runtime, id: string) {
    const helper = runtime.helpers[id]; if (!helper) return;
    await runtime.logins.recoverPendingLogin(helper.sessionId, id);
    const info = await this.sandbox.inspectRunner(id);
    if (helper.containerId && info && info.Id !== helper.containerId) throw new MultiplayerError("The pending sign-in container changed", 409);
    if (info) await this.sandbox.retireRunner(id, info.Id);
    await this.sandbox.remove(id, { keepHome: runtime.logins.retains(helper.sessionId, id) });
    const next = { ...runtime.helpers }; delete next[id]; this.saveHelpers(runtime, next);
  }
  private async runtime(operation: Operation): Promise<Runtime> {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      this.current(operation);
      const host = this.link.currentHost();
      if (host?.origin === operation.origin && host.userId === operation.input.accountId) {
        const runtime = this.runtimes.get(host.hostId); if (runtime) return runtime;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new MultiplayerError("This computer is still connecting. Try Run here again.", 503);
  }
  private async signIn(operation: Operation, runtime: Runtime) {
    this.current(operation);
    const id = `mp-${randomUUID()}`; operation.helperId = id;
    if (Object.keys(runtime.helpers).length >= 100) throw new MultiplayerError("Finish an earlier native sign-in first", 409);
    this.saveHelpers(runtime, { ...runtime.helpers, [id]: { sessionId: operation.input.sessionId } });
    await this.sandbox.create(id, { theme: "light", fontSize: 14, instructions: "This private container is only for Codex sign-in.", model: "" });
    this.current(operation);
    const info = await this.sandbox.inspectRunner(id); if (!info) throw new MultiplayerError("Native sign-in did not start", 503);
    this.saveHelpers(runtime, { ...runtime.helpers, [id]: { ...runtime.helpers[id], containerId: info.Id } });
    const proxyIP = info.Config.Env.find((value: string) => value.startsWith("OPENUI_PROXY_IP="))?.slice("OPENUI_PROXY_IP=".length);
    const client = this.options.createLogin ? await this.options.createLogin({ containerId: info.Id, proxyIP, runnerId: id }) : new NativeCodexLogin({ containerId: info.Id, proxyIP });
    operation.client = client;
    this.current(operation);
    const ready = new Promise<void>((resolve, reject) => {
      operation.cancelLogin = () => reject(new MultiplayerError("Local sign-in cancelled", 409));
      client.on("change", (state: NativeLoginState) => {
        try { this.current(operation); } catch (error) { reject(error); return; }
        if (state.state === "ready") resolve();
        else if (state.state === "failed") reject(new MultiplayerError(state.error || "Sign into Codex again", 409));
        else if (state.state === "sign-in") {
          this.set(operation, "sign-in", "Sign into Codex for this local chat.", state);
          void this.options.openBrowser(state.verificationUrl!).catch(() => {});
        }
      });
    });
    // Attach rejection handling before native start can emit an immediate error.
    void ready.catch(() => {});
    this.set(operation, "connecting", "Opening native Codex sign-in…");
    await client.start(); await ready; this.current(operation);
    await client.close(); operation.client = undefined;
    await runtime.logins.remember(operation.input.sessionId, { runnerId: id, containerId: info.Id });
  }
  private async run(operation: Operation) {
    try {
      const account = this.options.connections.publishingAccount();
      const me = await account.request("/me", "GET"); this.current(operation);
      if (me?.user?.id !== operation.input.accountId) throw new MultiplayerError("OpenUI sign-in changed. Open the chat again.", 409);
      const path = `/sessions/${operation.input.sessionId}/move`;
      let status = await account.request(path, "GET"); this.current(operation);
      if (!status.canMove && status.state !== "moving") throw new MultiplayerError("This chat cannot move yet. Finish its current setup or resume it first.", 409);
      const runtime = await this.runtime(operation); operation.runtime = runtime;
      if (runtime.failed) throw new MultiplayerError("Restart OpenUI to recover the local sign-in journal", 503);
      if (status.hostId === runtime.hostId && status.state === "active") { this.set(operation, "ready", "This chat already runs on this computer."); return; }
      if (status.hostId !== runtime.hostId) {
        let selection;
        try { selection = runtime.projects.selection(operation.input.sessionId); } catch { /* Ask for a replacement through the native picker. */ }
        if (!selection) {
          const chats = status.localSource ? [] : await account.request("/sessions", "GET"); this.current(operation);
          const chat = status.localSource ? { id: operation.input.sessionId, name: status.name, agent: status.agent } : chats.find((value: any) => value.id === operation.input.sessionId);
          if (!chat || chat.agent !== "codex" || chat.kind === "local") throw new MultiplayerError("Choose a supported shared Codex chat", 409);
          this.set(operation, "choosing", "Choose this chat's local project.");
          const synced = this.syncedFolders(operation.origin, operation.input.accountId).filter(item => ["connected", "waiting", "partial"].includes(item.syncState));
          // A suggestion changes only the native dialog's starting location.
          // The person must still choose the folder; never infer a new grant.
          const folder = await this.options.chooseFolder({ id: chat.id, name: chat.name, suggestedPath: synced.length === 1 ? synced[0].path : undefined }); this.current(operation);
          // Recheck account and grant after the native dialog was open.
          await account.request(path, "GET"); this.current(operation);
          if (!folder) { operation.cancelled = true; throw new MultiplayerError("Folder choice cancelled", 409); }
          runtime.projects.choose(operation.input.sessionId, folder);
        }
        if (!runtime.logins.has(operation.input.sessionId)) await this.signIn(operation, runtime);
      }
      this.current(operation);
      status = await account.request(path, "GET"); this.current(operation);
      let requestId = status.state === "moving" && status.targetHostId === runtime.hostId && UUID.test(status.requestId) ? status.requestId : randomUUID();
      this.set(operation, "moving", "Continuing this chat here…");
      let receipt;
      for (;;) {
        this.current(operation);
        this.set(operation, "moving", "Moving this chat to its chosen project…");
        try { receipt = await account.request(path, "POST", { requestId, hostId: runtime.hostId }); break; }
        catch (error) {
          if (!status.localSource || (error as any)?.status !== 409 || !(error as Error).message.includes("current agent turn finish")) throw error;
          this.set(operation, "waiting", "Sharing after the agent finishes this turn…");
          // Poll the chat while its turn is busy. Repeated move attempts would
          // fill the durable receipt history during a long-running turn.
          for (;;) {
            await new Promise(resolve => setTimeout(resolve, 1500)); this.current(operation);
            const history = await account.request(`/sessions/${operation.input.sessionId}/messages`, "GET"); this.current(operation);
            if (!history.working) break;
          }
          requestId = randomUUID();
        }
      }
      this.current(operation);
      if (receipt.state === "cancelled") { requestId = randomUUID(); receipt = await account.request(path, "POST", { requestId, hostId: runtime.hostId }); this.current(operation); }
      if (receipt.state !== "completed") throw new MultiplayerError("The move needs recovery before this chat can continue", 409);
      this.set(operation, "ready", "This chat now runs on this computer.");
    } catch (error) {
      if (operation.cancelled || operation.revision !== this.revision || this.closed) this.set(operation, "cancelled", "Local setup cancelled.");
      else this.set(operation, "error", error instanceof MultiplayerError || (error as any)?.status ? (error as Error).message : "Could not continue this chat here. Check the connection and try again.");
    } finally {
      if (operation.cancelled && operation.revision === this.revision && !this.closed) await this.options.connections.publishingAccount().request(`/sessions/${operation.input.sessionId}/share-preparation`, "DELETE").catch(() => {});
      await operation.client?.close(); operation.client = undefined;
      if (operation.helperId && operation.runtime) await this.cleanupHelper(operation.runtime, operation.helperId).catch(() => {});
    }
  }
  async cancel(input: Input) {
    this.validate(input);
    const origin = this.options.connections.active?.origin, operation = origin && this.operations.get(this.key(origin, input));
    if (!operation || operation.revision !== this.revision || ["moving", "ready"].includes(operation.state.phase)) return;
    operation.cancelled = true; operation.cancelLogin?.(); await operation.client?.close();
    this.set(operation, "cancelled", "Local setup cancelled.");
  }
  async openSignIn(input: Input) {
    const state = this.snapshot(input);
    if (state?.phase === "sign-in" && state.verificationUrl) await this.options.openBrowser(state.verificationUrl);
  }
  private invalidate() { this.revision++; for (const operation of this.operations.values()) { operation.cancelled = true; operation.cancelLogin?.(); void operation.client?.close(); } }
  async close() {
    this.closed = true; this.invalidate(); this.link.close();
    this.options.connections.off("change", this.changed); this.options.connections.off("credentials", this.credentials);
    await Promise.allSettled([...this.pending]);
  }
}
