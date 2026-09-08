import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "crypto";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "fs";
import { join } from "path";
import { MultiplayerError, MultiplayerStore, textField, tokenHash, type MultiplayerUser } from "./multiplayerStore";

const REQUEST_LIFETIME = 5 * 60_000;
const DEVICE_LIFETIME = 90 * 24 * 60 * 60_000;
const DEVICE_ID = /^[A-Z2-7]{7}(?:-[A-Z2-7]{7}){7}$/;
// Syncthing's public ID format uses four base-32 check digits. Validate at
// enrollment so a malformed identity can't break another member's engine.
// Format: https://docs.syncthing.net/dev/device-ids.html
export function validSyncDeviceId(value: string) {
  if (!DEVICE_ID.test(value)) return false;
  const raw = value.replace(/-/g, ""), alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  if (/^A+$/.test(raw)) return false;
  for (let block = 0; block < 4; block++) {
    let sum = 0;
    for (let offset = 0; offset < 13; offset++) {
      const product = alphabet.indexOf(raw[block * 14 + offset]) * (offset % 2 ? 2 : 1);
      sum += Math.floor(product / 32) + product % 32;
    }
    if (raw[block * 14 + 13] !== alphabet[(32 - sum % 32) % 32]) return false;
  }
  return alphabet.indexOf(raw[54]) % 16 === 0;
}
type Device = { id: string; userId: string; name: string; deviceId: string; tokenHash: string; expiresAt: number; items: string[]; createdAt: number; publisher?: boolean };
type Request = { id: string; challenge: string; name: string; deviceId: string; expiresAt: number; userId?: string; credentialId?: string };
type State = { version: 1; key: string; requests: Record<string, Request>; devices: Record<string, Device> };
export type SyncPeer = { deviceId: string; name: string };
export type SyncFolder = { id: string; name: string; kind: "file" | "folder"; ownerId: string; peers: SyncPeer[] };

/** Device credentials can only manage that device's sync membership. They are
 * deliberately separate from browser logins and agent automation tokens. */
export class MultiplayerDevices {
  private readonly file: string;
  private state: State;
  constructor(readonly store: MultiplayerStore) {
    this.file = join(store.directory, "devices.json");
    this.state = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf8")) : { version: 1, key: randomBytes(32).toString("hex"), requests: {}, devices: {} };
    if (this.state.version !== 1) throw new Error("Unsupported device file");
  }
  private save() {
    for (const [id, request] of Object.entries(this.state.requests)) if (request.expiresAt <= Date.now()) delete this.state.requests[id];
    const temp = this.file + ".tmp";
    writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 }); chmodSync(temp, 0o600); renameSync(temp, this.file);
  }
  begin(input: { name?: unknown; deviceId?: unknown; challenge?: unknown }) {
    if (!input || typeof input !== "object") throw new MultiplayerError("Invalid connection request");
    this.save();
    if (Object.keys(this.state.requests).length >= 100) throw new MultiplayerError("Too many connection requests. Try again shortly.", 429);
    const name = textField(input.name, "computer name", 80), deviceId = textField(input.deviceId, "device ID", 63), challenge = textField(input.challenge, "connection proof", 43);
    if (!validSyncDeviceId(deviceId) || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) throw new MultiplayerError("Invalid connection request");
    const request: Request = { id: randomBytes(24).toString("base64url"), name, deviceId, challenge, expiresAt: Date.now() + REQUEST_LIFETIME };
    this.state.requests[request.id] = request; this.save();
    return { requestId: request.id, expiresAt: request.expiresAt, pollAfterMs: 1500 };
  }
  private request(id: string) {
    const request = Object.hasOwn(this.state.requests, id) ? this.state.requests[id] : undefined;
    if (!request || request.expiresAt <= Date.now()) throw new MultiplayerError("This connection link expired. Open it again from your desktop.", 404);
    return request;
  }
  preview(user: MultiplayerUser, id: string) {
    const request = this.request(id);
    if (request.userId && request.userId !== user.id) throw new MultiplayerError("Connection not found", 404);
    return { requestId: request.id, name: request.name, deviceId: request.deviceId, expiresAt: request.expiresAt, approved: request.userId === user.id };
  }
  approve(user: MultiplayerUser, id: string) {
    this.preview(user, id);
    const request = this.request(id);
    // A public transport identity must never represent two different accounts.
    if (Object.values(this.state.devices).some(device => device.deviceId === request.deviceId && device.userId !== user.id)) throw new MultiplayerError("This computer belongs to another account", 409);
    request.userId = user.id; this.save();
    return { ok: true };
  }
  exchange(id: string, proof: unknown) {
    const request = this.request(id);
    const verifier = textField(proof, "connection proof", 128);
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw new MultiplayerError("Invalid connection proof", 403);
    const actual = createHash("sha256").update(verifier).digest("base64url");
    if (!timingSafeEqual(Buffer.from(actual), Buffer.from(request.challenge))) throw new MultiplayerError("Invalid connection proof", 403);
    const user = request.userId ? this.store.user(request.userId) : undefined;
    if (!user) return { pending: true as const };
    if (user.disabled || !user.passwordHash) throw new MultiplayerError("Access removed", 403);
    // A lost response can be retried with the same verifier, without minting a
    // second identity. Revocation still wins: missing credentials aren't reminted.
    const token = createHmac("sha256", this.state.key).update(request.id).update(request.challenge).digest("base64url");
    let device = request.credentialId ? this.state.devices[request.credentialId] : undefined;
    if (request.credentialId && !device) throw new MultiplayerError("Connection removed", 403);
    if (!device) {
      const previous = Object.values(this.state.devices).find(value => value.deviceId === request.deviceId);
      if (previous && previous.userId !== user.id) throw new MultiplayerError("This computer belongs to another account", 409);
      if (!previous && Object.values(this.state.devices).filter(value => value.userId === user.id).length >= 10) throw new MultiplayerError("Remove an old computer before connecting another", 409);
      device = { id: previous?.id || randomUUID(), userId: user.id, name: request.name, deviceId: request.deviceId, tokenHash: tokenHash(token), createdAt: previous?.createdAt || Date.now(), expiresAt: Date.now() + DEVICE_LIFETIME, items: previous?.items || [], publisher: previous?.publisher };
      this.state.devices[device.id] = device; request.credentialId = device.id; this.save();
    }
    if (device.tokenHash !== tokenHash(token)) throw new MultiplayerError("A newer connection replaced this link", 403);
    return { pending: false as const, token, id: device.id, userId: device.userId, expiresAt: device.expiresAt };
  }
  authenticate(token: string | undefined): Device | undefined {
    if (!token || token.length > 100) return;
    const hash = tokenHash(token);
    const device = Object.values(this.state.devices).find(value => value.tokenHash === hash && value.expiresAt > Date.now());
    const user = device && this.store.user(device.userId);
    return user?.passwordHash && !user.disabled ? device : undefined;
  }
  list(user: MultiplayerUser) {
    return Object.values(this.state.devices).filter(device => device.userId === user.id).map(({ id, name, deviceId, expiresAt }) => ({ id, name, deviceId, expiresAt }));
  }
  revoke(user: MultiplayerUser, id: string) {
    const device = this.state.devices[id];
    if (!device || device.userId !== user.id) throw new MultiplayerError("Computer not found", 404);
    delete this.state.devices[id]; this.save();
  }
  join(device: Device, id: string) {
    const user = this.store.user(device.userId)!;
    if (!this.store.state.items?.[id] || !this.store.canAccessResource(user, id)) throw new MultiplayerError("Item not found", 404);
    if (!device.items.includes(id)) { device.items.push(id); this.save(); }
    return { ok: true };
  }
  leave(device: Device, id: string) { device.items = device.items.filter(value => value !== id); this.save(); return { ok: true }; }
  markPublisher(user: MultiplayerUser, deviceId: string) {
    const device = Object.values(this.state.devices).find(device => device.deviceId === deviceId && device.userId === user.id);
    if (!device) throw new MultiplayerError("Publishing computer not found", 404);
    device.publisher = true; this.save();
  }
  ownsTransport(user: MultiplayerUser, deviceId: unknown) {
    return typeof deviceId === "string" && Object.values(this.state.devices).some(device => device.userId === user.id && device.deviceId === deviceId && device.expiresAt > Date.now());
  }
  hasLocalRequests(id: string) {
    return Object.values(this.state.devices).some(device => {
      const user = this.store.user(device.userId);
      return !device.publisher && device.expiresAt > Date.now() && device.items.includes(id) && user?.passwordHash && !user.disabled && this.store.canAccessResource(user, id);
    });
  }
  /** Each recipient connects only to the item's publishing device(s). This
   * prevents an honest third peer with stale grants continuing a revoked link. */
  plan(device: Device): SyncFolder[] {
    const user = this.store.user(device.userId)!;
    return device.items.flatMap(id => {
      const item = this.store.state.items?.[id];
      if (!item || !this.store.canAccessResource(user, id)) return [];
      const peers = Object.values(this.state.devices).filter(other => {
        if (other.id === device.id || !other.items.includes(id) || other.expiresAt <= Date.now()) return false;
        const member = this.store.user(other.userId);
        if (!member || member.disabled || !member.passwordHash || !this.store.canAccessResource(member, id)) return false;
        return item.userId === user.id || other.userId === item.userId;
      }).map(other => ({ deviceId: other.deviceId, name: this.store.user(other.userId)!.name }));
      return [{ id, name: item.name, kind: item.kind, ownerId: item.userId, peers }];
    });
  }
}
