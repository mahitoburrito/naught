import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";

export interface MultiplayerPreferences {
  theme: "dark" | "light";
  fontSize: number;
  instructions: string;
  model: string;
}
export interface MultiplayerUser {
  id: string;
  username: string;
  name: string;
  role: "owner" | "member";
  passwordHash?: string;
  disabled?: boolean;
  preferences: MultiplayerPreferences;
  layout?: Record<string, { x: number; y: number }>;
  layoutAreas?: Record<string, "private" | "shared">;
}
interface Login { userId: string; expiresAt: number }
interface Invite { userId: string; expiresAt: number }
export interface SessionGrant {
  userId: string;
  createdBy: string;
  createdAt: number;
  name: string;
  agent: "claude" | "codex";
  sharedWith: Record<string, "view" | "prompt" | "control">;
  localSessionId?: string;
  sourceSessionId?: string; // Original desktop card alias, retained after a move.
  sourceHostId?: string; // Personal source device. Never resolve its IDs on the gateway's filesystem.
  localMirror?: true; // Private remote access; keep the original desktop card unchanged.
  sourceStatus?: "idle" | "disconnected";
  pendingShares?: Record<string, { message: string; requestedAt: number }>;
  paused?: boolean;
  handoff?: string;
  handoffKey?: string;
}
export interface SharedItemGrant {
  userId: string;
  createdAt: number;
  name: string;
  kind: "file" | "folder";
  sourcePath: string; // Host-only binding; never serialize to a recipient.
  publicationId?: string; // A remote source; sourcePath is a checked gateway copy.
  sharedWith: Record<string, "prompt">;
}
export interface SessionNotification {
  id: string;
  userId: string;
  senderId: string;
  sessionId: string;
  kind: "shared" | "created" | "item";
  message: string;
  createdAt: number;
  readAt?: number;
}
/** A decision or note a member wrote down. The whole team can read these; the chat they came from stays private. */
export interface TeamLogEntry {
  id: string;
  userId: string;
  kind: "decision" | "note";
  text: string;
  chat: string;
  agentId: string;
  /** The folder's name only, never its path on the author's computer. */
  project: string;
  at: number;
}
const MAX_TEAM_LOG = 20_000;
export const AUTOMATION_SCOPES = ["read", "create", "share", "control", "manage", "settings"] as const;
export type AutomationScope = typeof AUTOMATION_SCOPES[number];
interface AutomationToken { id: string; userId: string; scopes: AutomationScope[]; expiresAt: number }
interface State {
  version: 1;
  users: MultiplayerUser[];
  logins: Record<string, Login>;
  invites: Record<string, Invite>;
  grants: Record<string, SessionGrant>;
  items?: Record<string, SharedItemGrant>;
  publicOrigin?: string;
  automation?: Record<string, AutomationToken>;
  notifications?: SessionNotification[];
  log?: TeamLogEntry[];
}
export class MultiplayerError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 503 = 400) { super(message); }
}
export const LOGIN_LIFETIME = 7 * 24 * 60 * 60 * 1000;
const defaults = (): MultiplayerPreferences => ({ theme: "light", fontSize: 14, instructions: "", model: "" });
export const tokenHash = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");
export function textField(value: unknown, label: string, max: number, required = true): string {
  if (typeof value !== "string" || value.length > max || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw new MultiplayerError(`Invalid ${label}`);
  }
  const result = value.trim();
  if (required && !result) throw new MultiplayerError(`${label} is required`);
  return result;
}
function username(value: unknown) {
  const result = textField(value, "username", 40).toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{1,39}$/.test(result)) throw new MultiplayerError("Use 2–40 letters, numbers, dots or dashes for your username");
  return result;
}
async function passwordKey(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => error ? reject(error) : resolve(key)));
}
async function hashPassword(value: unknown) {
  if (typeof value !== "string" || value.length < 12 || value.length > 256) throw new MultiplayerError("Use a password with 12–256 characters");
  const salt = randomBytes(16).toString("hex");
  return `${salt}:${(await passwordKey(value, salt)).toString("hex")}`;
}
export function publicUser(user: MultiplayerUser) {
  return { id: user.id, username: user.username, name: user.name, role: user.role, disabled: !!user.disabled, joined: !!user.passwordHash };
}

/** One process owns this small, atomically replaced, private account file. */
export class MultiplayerStore {
  readonly file: string;
  readonly setupFile: string;
  state: State;
  private setupHash?: string;
  private authBusy = false;
  private listeners = new Set<() => void>();

  constructor(readonly directory: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    chmodSync(directory, 0o700);
    this.file = join(directory, "accounts.json");
    this.setupFile = join(directory, "setup-key");
    this.state = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : { version: 1, users: [], logins: {}, invites: {}, grants: {} };
    if (this.state.version !== 1 || !Array.isArray(this.state.users)) throw new Error("Unsupported multiplayer account file");
    if (!this.state.users.length) {
      const key = existsSync(this.setupFile) ? readFileSync(this.setupFile, "utf8").trim() : secret();
      writeFileSync(this.setupFile, key, { mode: 0o600 });
      chmodSync(this.setupFile, 0o600);
      this.setupHash = tokenHash(key);
    }
  }
  save() {
    const now = Date.now();
    for (const [key, value] of Object.entries(this.state.logins)) if (value.expiresAt <= now) delete this.state.logins[key];
    for (const [key, value] of Object.entries(this.state.invites)) if (value.expiresAt <= now) delete this.state.invites[key];
    const temp = `${this.file}.tmp`;
    writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 });
    chmodSync(temp, 0o600);
    renameSync(temp, this.file);
    for (const listener of this.listeners) listener();
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  user(id: string) { return this.state.users.find(user => user.id === id); }
  authenticate(token: string | undefined) {
    if (!token || token.length > 100) return undefined;
    const login = this.state.logins[tokenHash(token)];
    if (!login || login.expiresAt <= Date.now()) return undefined;
    const user = this.user(login.userId);
    return user && !user.disabled && user.passwordHash ? user : undefined;
  }
  automation(token: string | undefined) {
    if (!token || token.length > 100) return undefined;
    const record = this.state.automation?.[tokenHash(token)];
    const user = record && this.user(record.userId);
    return record && record.expiresAt > Date.now() && user?.passwordHash && !user.disabled ? { record, user } : undefined;
  }
  issueAutomation(user: MultiplayerUser, scopes: unknown) {
    if (!Array.isArray(scopes) || scopes.length > AUTOMATION_SCOPES.length || scopes.some(scope => !AUTOMATION_SCOPES.includes(scope))) throw new MultiplayerError("Choose the agent’s allowed actions");
    this.revokeAutomation(user.id);
    const token = secret();
    const record: AutomationToken = { id: randomUUID(), userId: user.id, scopes: [...new Set<AutomationScope>(["read", ...scopes])], expiresAt: Date.now() + LOGIN_LIFETIME };
    this.state.automation ||= {};
    this.state.automation[tokenHash(token)] = record; this.save();
    return { token, ...record };
  }
  revokeAutomation(userId: string) {
    for (const [key, record] of Object.entries(this.state.automation || {})) if (record.userId === userId) delete this.state.automation![key];
    this.save();
  }
  issueLogin(user: MultiplayerUser) {
    const token = secret();
    const previous = Object.entries(this.state.logins).filter(([, login]) => login.userId === user.id).sort((a, b) => a[1].expiresAt - b[1].expiresAt);
    for (const [key] of previous.slice(0, Math.max(0, previous.length - 9))) delete this.state.logins[key];
    this.state.logins[tokenHash(token)] = { userId: user.id, expiresAt: Date.now() + LOGIN_LIFETIME };
    this.save();
    return token;
  }
  logout(token: string) { delete this.state.logins[tokenHash(token)]; this.save(); }
  async register(input: any, setup: boolean) {
    // Serialize the check + password derivation + consume so invite/setup races cannot win twice.
    if (this.authBusy) throw new MultiplayerError("Another sign-in is finishing. Try again.", 409);
    this.authBusy = true;
    try {
      const hash = tokenHash(textField(input.token, "invitation", 100));
      const invite = this.state.invites[hash];
      if (setup ? this.state.users.length > 0 || hash !== this.setupHash : !invite || invite.expiresAt <= Date.now()) throw new MultiplayerError("This link has expired or was already used", 403);
      const handle = username(input.username);
      if (this.state.users.some(user => user.username === handle)) throw new MultiplayerError("That username is taken", 409);
      const name = textField(input.name, "name", 80);
      const passwordHash = await hashPassword(input.password);
      const user: MultiplayerUser = setup
        ? { id: randomUUID(), username: handle, name, role: "owner", preferences: defaults() }
        : this.user(invite.userId)!;
      if (!user || user.disabled || user.passwordHash) throw new MultiplayerError("This invitation is no longer active", 403);
      Object.assign(user, { username: handle, name, passwordHash });
      if (setup) { this.state.users.push(user); this.setupHash = undefined; }
      else delete this.state.invites[hash];
      return { user, token: this.issueLogin(user) };
    } finally { this.authBusy = false; }
  }
  async login(input: any) {
    const handle = username(input.username);
    if (typeof input.password !== "string" || input.password.length > 256) throw new MultiplayerError("Wrong username or password", 401);
    const user = this.state.users.find(user => user.username === handle && !user.disabled);
    const [salt, expected] = (user?.passwordHash || `${"0".repeat(32)}:${"0".repeat(128)}`).split(":");
    const actual = await passwordKey(input.password, salt);
    if (!timingSafeEqual(actual, Buffer.from(expected, "hex")) || !user?.passwordHash) throw new MultiplayerError("Wrong username or password", 401);
    return { user, token: this.issueLogin(user) };
  }
  invite(name: unknown) {
    if (this.state.users.length >= 20) throw new MultiplayerError("This workspace supports up to 20 people");
    const user: MultiplayerUser = { id: randomUUID(), username: "", name: textField(name, "name", 80), role: "member", preferences: defaults() };
    const token = secret();
    this.state.users.push(user);
    this.state.invites[tokenHash(token)] = { userId: user.id, expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
    this.save();
    return { user: publicUser(user), token };
  }
  disable(id: string) {
    const user = this.user(id);
    if (!user || user.role === "owner") throw new MultiplayerError("Choose a member", 400);
    user.disabled = true;
    this.revokeAutomation(id);
    for (const [key, login] of Object.entries(this.state.logins)) if (login.userId === id) delete this.state.logins[key];
    for (const [key, invite] of Object.entries(this.state.invites)) if (invite.userId === id) delete this.state.invites[key];
    this.save();
  }
  preferences(user: MultiplayerUser, input: any) {
    if (input.theme !== "dark" && input.theme !== "light") throw new MultiplayerError("Choose a theme");
    if (!Number.isInteger(input.fontSize) || input.fontSize < 11 || input.fontSize > 24) throw new MultiplayerError("Text size must be 11–24");
    const model = textField(input.model, "model", 100, false);
    if (model && !/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(model)) throw new MultiplayerError("Invalid model name");
    user.preferences = { theme: input.theme, fontSize: input.fontSize, instructions: textField(input.instructions, "instructions", 4000, false), model };
    this.save();
    return user.preferences;
  }
  canAccess(user: MultiplayerUser, sessionId: string) {
    if (user.disabled || !this.user(user.id) || this.user(user.id)?.disabled) return false;
    const grant = Object.hasOwn(this.state.grants, sessionId) ? this.state.grants[sessionId] : undefined;
    return !!grant && (grant.userId === user.id || !grant.localSessionId && Object.hasOwn(grant.sharedWith, user.id));
  }
  resource(id: string): SessionGrant | SharedItemGrant | undefined {
    return Object.hasOwn(this.state.grants, id) ? this.state.grants[id]
      : Object.hasOwn(this.state.items || {}, id) ? this.state.items![id] : undefined;
  }
  canAccessResource(user: MultiplayerUser, id: string) {
    if (Object.hasOwn(this.state.grants, id)) return this.canAccess(user, id);
    const grant = this.resource(id);
    return !user.disabled && !!this.user(user.id) && !this.user(user.id)?.disabled && !!grant &&
      (grant.userId === user.id || Object.hasOwn(grant.sharedWith, user.id));
  }
  canControl(user: MultiplayerUser, sessionId: string) {
    const grant = Object.hasOwn(this.state.grants, sessionId) ? this.state.grants[sessionId] : undefined;
    return this.canAccess(user, sessionId) && !!grant && !grant.localSessionId && (grant.userId === user.id || grant.sharedWith[user.id] === "control");
  }
  canPrompt(user: MultiplayerUser, sessionId: string) {
    const grant = Object.hasOwn(this.state.grants, sessionId) ? this.state.grants[sessionId] : undefined;
    return this.canAccess(user, sessionId);
  }
  area(sessionId: string): "private" | "shared" {
    if (this.state.grants[sessionId]?.localSessionId) return "private";
    const grant = this.resource(sessionId);
    return grant && Object.keys(grant.sharedWith).some(id => !this.user(id)?.disabled) ? "shared" : "private";
  }
  notify(userId: string, senderId: string, sessionId: string, kind: SessionNotification["kind"], message = "") {
    this.state.notifications ||= [];
    // One unread card per handoff. Retrying the same send does not ring twice.
    const existing = this.state.notifications.find(item => item.userId === userId && item.sessionId === sessionId && item.senderId === senderId && item.kind === kind && item.message === message && !item.readAt);
    if (existing) return existing;
    const notification: SessionNotification = { id: randomUUID(), userId, senderId, sessionId, kind, message, createdAt: Date.now() };
    const previous = this.state.notifications.filter(item => item.userId === userId).slice(-99);
    this.state.notifications = [...this.state.notifications.filter(item => item.userId !== userId), ...previous, notification];
    return notification;
  }
  /**
   * Adds a member's decisions and notes to the team log. An entry keeps the id
   * it has on its author's computer, so sending it twice adds it once, and a
   * member can never write over another member's entry.
   */
  addLogEntries(user: MultiplayerUser, input: unknown) {
    if (!Array.isArray(input) || input.length > 200) throw new MultiplayerError("Send up to 200 entries at a time");
    const log = this.state.log ||= [];
    const known = new Set(log.map(entry => entry.id));
    let added = 0;
    for (const raw of input as Record<string, unknown>[]) {
      const id = typeof raw?.id === "string" && /^[A-Za-z0-9-]{8,64}$/.test(raw.id) ? raw.id : "";
      if (!id || known.has(id) || (raw.kind !== "decision" && raw.kind !== "note")) continue;
      const text = typeof raw.text === "string" ? raw.text.trim().slice(0, 2000) : "";
      if (!text) continue;
      const at = typeof raw.at === "number" && Number.isFinite(raw.at) ? Math.min(raw.at, Date.now()) : Date.now();
      const short = (value: unknown, max: number) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
      log.push({ id, userId: user.id, kind: raw.kind, text, chat: short(raw.chat, 120), agentId: short(raw.agentId, 40), project: short(raw.project, 80).split(/[\\/]/).pop() || "", at });
      known.add(id); added++;
    }
    if (log.length > MAX_TEAM_LOG) log.splice(0, log.length - MAX_TEAM_LOG);
    if (added) this.save();
    return { added };
  }
  /** Every member's decisions and notes, newest first. Every word of a search must appear. */
  teamLog(query?: string, limit = 60) {
    const words = (query || "").toLocaleLowerCase().split(/\s+/).filter(Boolean).slice(0, 12);
    const authors = new Map(this.state.users.map(user => [user.id, user]));
    return (this.state.log || [])
      .filter(entry => words.every(word => `${entry.text} ${entry.chat} ${entry.project}`.toLocaleLowerCase().includes(word)))
      .sort((a, b) => b.at - a.at).slice(0, Math.max(1, Math.min(200, limit)))
      .map(({ userId, ...entry }) => ({ ...entry, author: { id: userId, name: authors.get(userId)?.name || "Former teammate" } }));
  }
  /** The author can take an entry back; so can the workspace host. */
  removeLogEntry(user: MultiplayerUser, id: string) {
    const log = this.state.log || [];
    const index = log.findIndex(entry => entry.id === id);
    if (index < 0) throw new MultiplayerError("Entry not found", 404);
    if (log[index].userId !== user.id && user.role !== "owner") throw new MultiplayerError("Only its author or the workspace host can remove this", 403);
    log.splice(index, 1); this.save();
  }
  notifications(user: MultiplayerUser) {
    // Resolve titles only after access checks. Revoked sessions disappear from inboxes too.
    return (this.state.notifications || []).filter(item => item.userId === user.id && this.canAccessResource(user, item.sessionId)).map(({ userId: _userId, ...item }) => ({
      ...item, sessionName: this.resource(item.sessionId)!.name, senderName: this.user(item.senderId)?.name || "Teammate", area: this.area(item.sessionId),
    })).sort((a, b) => b.createdAt - a.createdAt);
  }
  removeNotifications(sessionId: string, userId?: string) {
    this.state.notifications = (this.state.notifications || []).filter(item => item.sessionId !== sessionId || (!!userId && item.userId !== userId));
  }
  grant(sessionId: string, userId: string, createdBy: string, name: string, agent: "claude" | "codex") {
    this.state.grants[sessionId] = { userId, createdBy, createdAt: Date.now(), name, agent, sharedWith: {} };
    this.save();
  }
}
