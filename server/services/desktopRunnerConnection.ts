import { createHash, randomBytes, randomUUID } from "crypto";
import { EventEmitter } from "events";
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { DesktopConnections } from "./desktopConnections";
import { RUNNER_UUID } from "./runnerDevices";
import { RunnerDeviceClient, runnerHostId } from "./runnerTransport";
import { tokenHash } from "./multiplayerStore";
import type { SessionRunnerHost } from "./sessionRunnerCoordinator";

type Identity = { version: 1; origin: string; userId: string; id: string; token: string };
export type DesktopRunnerFactory = (identity: { id: string; userId: string; name: string; directory: string; origin: string }) => SessionRunnerHost | Promise<SessionRunnerHost>;

/** Reuses the installed desktop's own sign-in. Keys and host journals are
 * separated by account AND origin, and never appear in a renderer snapshot.
 * The factory must configure the selected local project/login before work. */
export class DesktopRunnerConnection extends EventEmitter {
  private client?: RunnerDeviceClient;
  private revision = 0;
  private closed = false;
  private selected?: string | null;
  private state: "disconnected" | "connecting" | "connected" = "disconnected";
  private activeIdentity?: { hostId: string; userId: string; origin: string };
  private retry?: ReturnType<typeof setTimeout>;
  private retryCount = 0;
  private readonly hosts = new Map<string, Promise<SessionRunnerHost>>();
  private readonly reconnect = () => { this.revision++; clearTimeout(this.retry); this.retryCount = 0; this.client?.close(); this.client = undefined; this.activeIdentity = undefined; this.setState("disconnected"); void this.connect(this.revision); };
  private readonly changed = () => {
    const selected = this.options.connections.active?.id || null;
    // Opening another chat on the same account must not break an in-flight
    // prompt merely because the desktop's selected item changed.
    if (selected === this.selected) return;
    this.selected = selected; this.reconnect();
  };
  private readonly credentialsChanged = (id: string) => { if (id === this.options.connections.active?.id) this.reconnect(); };
  constructor(private readonly options: { connections: DesktopConnections; directory: string; name: string; kind?: "source"; createHost: DesktopRunnerFactory }) {
    super();
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(options.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Computer keys need a private directory");
    chmodSync(options.directory, 0o700);
    options.connections.on("change", this.changed); options.connections.on("credentials", this.credentialsChanged);
    this.changed();
  }
  snapshot() { return { state: this.state }; }
  /** Trusted native setup only; no cookie or device key is exposed. */
  currentHost() { return this.state === "connected" && this.activeIdentity ? { ...this.activeIdentity } : undefined; }
  private setState(state: typeof this.state) { this.state = state; this.emit("change", this.snapshot()); }
  private identity(origin: string, userId: string) {
    if (!RUNNER_UUID.test(userId)) throw new Error("Invalid signed-in runner account");
    const key = createHash("sha256").update(`${origin}\n${userId}`).digest("hex"), directory = join(this.options.directory, key);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const dirStat = lstatSync(directory);
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) throw new Error("Computer identity needs a private directory");
    chmodSync(directory, 0o700);
    const file = join(directory, "identity.json"); let value: Identity;
    if (existsSync(file)) {
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4096 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new Error("Computer identity must be a private regular file owned by you");
      value = JSON.parse(readFileSync(file, "utf8"));
      if (value.version !== 1 || value.origin !== origin || value.userId !== userId || !RUNNER_UUID.test(value.id) || !/^our_[A-Za-z0-9_-]{43}$/.test(value.token)) throw new Error("Computer identity belongs to another account");
    } else {
      value = { version: 1, origin, userId, id: randomUUID(), token: `our_${randomBytes(32).toString("base64url")}` };
      const temporary = `${file}.${randomUUID()}.tmp`;
      try {
        const fd = openSync(temporary, "wx", 0o600); try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
        renameSync(temporary, file); const dir = openSync(directory, "r"); try { fsyncSync(dir); } finally { closeSync(dir); }
      } catch (error) { try { unlinkSync(temporary); } catch {} throw error; }
    }
    return { value, directory };
  }
  private async connect(revision: number) {
    const current = () => !this.closed && this.revision === revision;
    if (!current() || !this.options.connections.active) return;
    this.setState("connecting");
    try {
      const account = this.options.connections.publishingAccount();
      const { user } = await account.request("/me", "GET"); if (!current()) return;
      const { value, directory } = this.identity(account.origin, user.id);
      const registered = await account.request("/runner-devices", "POST", { id: value.id, name: this.options.name, tokenHash: tokenHash(value.token), ...(this.options.kind ? { kind: this.options.kind } : {}) });
      if (!current()) return;
      if (registered.id !== value.id || registered.userId !== user.id || registered.hostId !== runnerHostId(value.id)) throw new Error("The computer link returned another identity");
      // Re-login/reconnect must reuse the same local journal owner while an
      // already accepted operation may still be finishing on the old socket.
      let pending = this.hosts.get(directory);
      if (!pending) {
        pending = Promise.resolve().then(() => this.options.createHost({ id: registered.hostId, userId: user.id, name: this.options.name, directory: join(directory, "runners"), origin: account.origin }));
        this.hosts.set(directory, pending);
        void pending.catch(() => { if (this.hosts.get(directory) === pending) this.hosts.delete(directory); });
      }
      const host = await pending;
      if (!current()) return;
      if (host.id !== registered.hostId || host.userId !== user.id) throw new Error("The local runner belongs to another account");
      const client = new RunnerDeviceClient({ origin: account.origin, token: value.token, host }); this.client = client;
      client.on("connected", () => { if (current()) { this.retryCount = 0; this.activeIdentity = { hostId: host.id, userId: user.id, origin: account.origin }; this.setState("connected"); } });
      client.on("disconnected", () => { if (current()) this.setState("connecting"); }); client.start();
    } catch {
      if (current()) {
        this.setState("disconnected");
        this.retry = setTimeout(() => { if (current()) void this.connect(revision); }, Math.min(30000, 1000 * 2 ** Math.min(this.retryCount++, 5)));
        this.retry.unref();
      }
    }
  }
  close() {
    this.closed = true; this.revision++; clearTimeout(this.retry); this.client?.close(); this.client = undefined; this.activeIdentity = undefined;
    this.options.connections.off("change", this.changed); this.options.connections.off("credentials", this.credentialsChanged); this.setState("disconnected");
  }
}
