import { randomUUID } from "crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { MultiplayerError, tokenHash, type MultiplayerStore, type MultiplayerUser } from "./multiplayerStore";

export const RUNNER_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export type RunnerDevice = { id: string; userId: string; name: string; tokenHash: string; expiresAt: number; revoked?: true; kind?: "source" };
type State = { version: 1; devices: RunnerDevice[] };
const LIMIT = 256 * 1024;

/** Separate from file-sync credentials. A device key can answer only its own
 * runner channel; it cannot read accounts, list chats, or issue agent commands. */
export class RunnerDevices {
  private readonly file: string;
  private state: State;
  private failed = false;
  constructor(private readonly store: MultiplayerStore) {
    this.file = join(store.directory, "runner-devices.json");
    this.state = { version: 1, devices: [] };
    if (existsSync(this.file)) {
      const stat = lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > LIMIT || (stat.mode & 0o077)) throw new Error("Runner keys need a private regular file");
      this.state = JSON.parse(readFileSync(this.file, "utf8"));
      if (this.state.version !== 1 || !Array.isArray(this.state.devices) || this.state.devices.length > 1000) throw new Error("Invalid runner devices");
      const ids = new Set<string>(), hashes = new Set<string>();
      for (const device of this.state.devices) {
        if (device?.kind !== undefined && device.kind !== "source") throw new Error("Invalid saved computer kind");
        if (!device || !RUNNER_UUID.test(device.id) || !RUNNER_UUID.test(device.userId) || !/^[a-f0-9]{64}$/.test(device.tokenHash) || typeof device.name !== "string" || !device.name.trim() || device.name.length > 100 || !Number.isSafeInteger(device.expiresAt) || (device.revoked !== undefined && device.revoked !== true) || ids.has(device.id) || hashes.has(device.tokenHash)) throw new Error("Invalid saved runner key");
        ids.add(device.id); hashes.add(device.tokenHash);
      }
    }
  }
  private save(next: State) {
    const temporary = `${this.file}.${randomUUID()}.tmp`;
    try {
      if (this.failed) throw new Error("Runner key journal failed");
      const bytes = JSON.stringify(next); if (Buffer.byteLength(bytes) > LIMIT) throw new Error("Runner key journal is full");
      const fd = openSync(temporary, "wx", 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.file);
      const dir = openSync(this.store.directory, "r"); try { fsyncSync(dir); } finally { closeSync(dir); }
      this.state = next;
    } catch { this.failed = true; try { unlinkSync(temporary); } catch {} throw new MultiplayerError("Could not save the computer connection", 503); }
  }
  private usable(device: RunnerDevice) {
    const user = this.store.user(device.userId);
    return !this.failed && !device.revoked && device.expiresAt > Date.now() && !!user?.passwordHash && !user.disabled;
  }
  all() { return this.state.devices.filter(device => this.usable(device)); }
  list(user: MultiplayerUser) { return this.all().filter(device => device.userId === user.id).map(({ id, name, expiresAt }) => ({ id, name, expiresAt })); }
  register(user: MultiplayerUser, input: unknown) {
    const value = input as { id: string; name: string; tokenHash: string; kind?: "source" };
    if (!value || Object.keys(value).some(key => !["id", "name", "tokenHash", "kind"].includes(key)) || value.kind !== undefined && value.kind !== "source" || !RUNNER_UUID.test(value.id) || typeof value.name !== "string" || !value.name.trim() || value.name.length > 100 || !/^[a-f0-9]{64}$/.test(value.tokenHash)) throw new MultiplayerError("Invalid computer connection");
    const existing = this.state.devices.find(device => device.id === value.id);
    if (existing) {
      if (existing.userId !== user.id || existing.tokenHash !== value.tokenHash || existing.kind !== value.kind || !this.usable(existing)) throw new MultiplayerError("This computer link cannot be replaced. Create a new link.", 409);
      return { ...existing };
    }
    if (this.state.devices.some(device => device.tokenHash === value.tokenHash) || this.state.devices.length >= 1000 || this.all().filter(device => device.userId === user.id).length >= 10) throw new MultiplayerError("Remove an old computer connection first", 409);
    const device: RunnerDevice = { ...value, name: value.name.trim(), userId: user.id, expiresAt: Date.now() + 30 * 86400_000 };
    this.save({ version: 1, devices: [...this.state.devices, device] });
    return { ...device };
  }
  authenticate(token: string | undefined) {
    if (!token || !/^our_[A-Za-z0-9_-]{43}$/.test(token)) return;
    const hash = tokenHash(token), device = this.state.devices.find(device => device.tokenHash === hash);
    return device && this.usable(device) ? { ...device } : undefined;
  }
  revoke(user: MultiplayerUser, id: string) {
    const device = this.state.devices.find(value => value.id === id && value.userId === user.id);
    if (!device) throw new MultiplayerError("Computer not found", 404);
    // Keep its identity tombstone: an old runner binding must never point to a
    // freshly registered computer that happens to reuse the same device ID.
    this.save({ version: 1, devices: this.state.devices.map(value => value === device ? { ...value, revoked: true } : value) });
  }
}
