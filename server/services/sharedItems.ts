import { createHash, randomUUID } from "crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, statSync } from "fs";
import { basename, isAbsolute, join, relative, sep } from "path";
import { homedir } from "os";
import { MultiplayerError, MultiplayerStore, textField, type MultiplayerUser, type SharedItemGrant } from "./multiplayerStore";

export const SHARED_FILE_MAX_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 5000;
// These rules apply to every path segment, including later folder additions.
// They are not a claim that arbitrary source text contains no secrets.
export const SHARED_EXCLUSIONS = [".git", ".env*", ".ssh", ".aws", ".kube", ".claude", ".codex", ".openui*", ".st*", "node_modules", "__pycache__", ".venv", "*.pem", "*.key"];
export const excluded = (name: string) => /^(?:\.git|\.ssh|\.aws|\.kube|\.claude|\.codex|node_modules|__pycache__|\.venv)$/i.test(name) || /^(?:\.env|\.openui|\.st)/i.test(name) || /\.(pem|key)$/i.test(name);
export type SharedEntry = { path: string; size: number; modifiedAt: number };
type Inventory = { entries: SharedEntry[]; version: string; state: "ready" | "unavailable"; error?: string };

export function selectedItemPath(path: unknown, kind: unknown): { path: string; name: string; kind: "file" | "folder" } {
  if (kind !== "file" && kind !== "folder") throw new MultiplayerError("Choose a file or folder");
  const source = textField(path, "local path", 4096);
  if (!isAbsolute(source)) throw new MultiplayerError("Use the exact full path to the file or folder");
  let canonical: string;
  try {
    if (lstatSync(source).isSymbolicLink()) throw new Error("Link");
    canonical = realpathSync(source);
    const info = lstatSync(canonical);
    if (kind === "file" ? !info.isFile() || info.nlink !== 1 : !info.isDirectory()) throw new Error("Wrong kind");
  } catch { throw new MultiplayerError("Choose an existing file or folder, not a shortcut"); }
  const home = realpathSync(homedir());
  if (kind === "file" && lstatSync(canonical).size > SHARED_FILE_MAX_BYTES) throw new MultiplayerError("This file is larger than the current 32 MB limit");
  if (canonical === sep || home === canonical || home.startsWith(canonical + sep) || canonical.split(sep).some(excluded)) throw new MultiplayerError("Choose one project or item, not a home or private folder");
  return { path: canonical, name: basename(canonical), kind };
}

export class SharedItems {
  localSync?: (id: string) => { origin: string; scheme: string; state: string };
  constructor(readonly store: MultiplayerStore) {}

  get(user: MultiplayerUser, id: string): SharedItemGrant {
    const item = Object.hasOwn(this.store.state.items || {}, id) ? this.store.state.items![id] : undefined;
    if (!item || !this.store.canAccessResource(user, id)) throw new MultiplayerError("Item not found", 404);
    return item;
  }
  owns(user: MultiplayerUser, id: string) {
    const item = this.get(user, id);
    if (item.userId !== user.id) throw new MultiplayerError("Only the owner can share this item", 403);
    return item;
  }
  publish(user: MultiplayerUser, path: unknown, kind: unknown) {
    const selected = selectedItemPath(path, kind), canonical = selected.path;
    const existing = Object.entries(this.store.state.items || {}).find(([, item]) => item.userId === user.id && item.sourcePath === canonical && item.kind === kind);
    if (existing) return existing[0];
    if (Object.keys(this.store.state.items || {}).length >= 100) throw new MultiplayerError("Remove an old item before sharing more", 409);
    const item: SharedItemGrant = { userId: user.id, createdAt: Date.now(), name: selected.name, kind: selected.kind, sourcePath: canonical, sharedWith: {} };
    const inventory = this.inventory(item);
    if (inventory.state !== "ready") throw new MultiplayerError(inventory.error || "Could not read the selected item");
    const id = `item-${randomUUID()}`;
    this.store.state.items ||= {};
    this.store.state.items[id] = item; this.store.save();
    return id;
  }
  /** Remote computers register labels only. Every gateway path is generated here. */
  register(user: MultiplayerUser, input: { publicationId?: unknown; name?: unknown; kind?: unknown }) {
    const publicationId = textField(input.publicationId, "publication ID", 36), name = textField(input.name, "item name", 255);
    if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(publicationId) || basename(name) !== name || name === "." || name === ".." || name.includes("\\") || /[\x00-\x1f\x7f]/.test(name) || excluded(name) || !["file", "folder"].includes(input.kind as string)) throw new MultiplayerError("Choose a file or folder name");
    const existing = Object.entries(this.store.state.items || {}).find(([, item]) => item.userId === user.id && item.publicationId === publicationId);
    if (existing) {
      if (existing[1].name !== name || existing[1].kind !== input.kind) throw new MultiplayerError("This publication already names another item", 409);
      return existing[0];
    }
    if (Object.keys(this.store.state.items || {}).length >= 100) throw new MultiplayerError("Remove an old item before sharing more", 409);
    const id = `item-${randomUUID()}`, root = join(realpathSync(this.store.directory), "published-files", id);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    this.store.state.items ||= {};
    this.store.state.items[id] = { userId: user.id, createdAt: Date.now(), name, kind: input.kind as "file" | "folder", sourcePath: input.kind === "file" ? join(root, name) : root, publicationId, sharedWith: {} };
    this.store.save(); return id;
  }
  share(user: MultiplayerUser, id: string, recipientId: unknown, message: unknown = "") {
    const item = this.owns(user, id);
    const recipient = this.store.user(textField(recipientId, "recipient", 100));
    if (!recipient || recipient.disabled || recipient.id === user.id) throw new MultiplayerError("Choose another workspace member");
    const note = textField(message, "sharing note", 8000, false);
    item.sharedWith[recipient.id] = "prompt";
    const notification = this.store.notify(recipient.id, user.id, id, "item", note);
    this.store.save();
    return { id, recipientName: recipient.name, notificationId: notification.id, area: "shared", kind: item.kind, url: `/multiplayer#session=${encodeURIComponent(id)}` };
  }
  revoke(user: MultiplayerUser, id: string, recipientId: string) {
    const item = this.owns(user, id);
    delete item.sharedWith[recipientId]; this.store.removeNotifications(id, recipientId); this.store.save();
  }
  remove(user: MultiplayerUser, id: string) {
    this.owns(user, id);
    delete this.store.state.items![id]; this.store.removeNotifications(id);
    for (const member of this.store.state.users) { if (member.layout) delete member.layout[id]; if (member.layoutAreas) delete member.layoutAreas[id]; }
    this.store.save(); // This removes only the OpenUI entry, never source files.
  }
  metadata(user: MultiplayerUser, id: string) {
    const item = this.get(user, id);
    return { id, name: item.name, kind: item.kind, agent: "", ownerId: item.userId, ownerName: this.store.user(item.userId)?.name || "Teammate",
      createdAt: item.createdAt, area: this.store.area(id), permission: item.userId === user.id ? "owner" : "prompt",
      localSync: this.localSync?.(id),
      sharedWith: item.userId === user.id ? item.sharedWith : undefined };
  }
  list(user: MultiplayerUser) {
    return Object.keys(this.store.state.items || {}).filter(id => this.store.canAccessResource(user, id)).map(id => this.metadata(user, id));
  }

  /** Never follow a symlink or broaden a file share to its parent directory. */
  private checkedPath(item: SharedItemGrant, entry: string) {
    if (item.kind === "file") {
      if (entry !== item.name) throw new MultiplayerError("File not found", 404);
    } else if (!entry || entry.length > 4096 || entry.includes("\\") || /[\x00-\x1f\x7f]/.test(entry) || entry.split("/").some(part => !part || part === "." || part === ".." || excluded(part))) {
      throw new MultiplayerError("File not found", 404);
    }
    try {
      const root = item.sourcePath;
      if (realpathSync(root) !== root || lstatSync(root).isSymbolicLink()) throw new Error("Root moved");
      if (item.kind === "file") {
        if (!lstatSync(root).isFile()) throw new Error("Not a file");
        return root;
      }
      if (!lstatSync(root).isDirectory()) throw new Error("Not a folder");
      let path = root;
      for (const part of entry.split("/")) {
        path = join(path, part);
        if (lstatSync(path).isSymbolicLink()) throw new Error("Link");
      }
      const canonical = realpathSync(path);
      const inside = relative(root, canonical);
      if (!inside || inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside) || canonical !== path) throw new Error("Outside folder");
      return path;
    } catch { throw new MultiplayerError("File not found", 404); }
  }
  inventory(item: SharedItemGrant): Inventory {
    const entries: SharedEntry[] = [];
    try {
      if (realpathSync(item.sourcePath) !== item.sourcePath || lstatSync(item.sourcePath).isSymbolicLink()) throw new Error("The original item moved or is offline");
      let visited = 0;
      const walk = (path: string, prefix: string, depth: number) => {
        if (depth > 32) throw new Error("This folder has too many nested folders");
        for (const name of readdirSync(path).sort()) {
          if (++visited > MAX_ENTRIES) throw new Error("Choose a smaller folder (up to 5,000 entries)");
          if (excluded(name)) continue;
          const relativePath = prefix ? `${prefix}/${name}` : name;
          let target: string;
          try { target = this.checkedPath(item, relativePath); } catch { continue; }
          const stat = lstatSync(target);
          if (stat.isDirectory()) walk(target, relativePath, depth + 1);
          else if (stat.isFile()) {
            if (stat.size > SHARED_FILE_MAX_BYTES) throw new Error("A file is larger than the current 32 MB limit");
            entries.push({ path: relativePath, size: stat.size, modifiedAt: stat.mtimeMs });
          }
        }
      };
      if (item.kind === "folder") walk(item.sourcePath, "", 0);
      else {
        const stat = statSync(this.checkedPath(item, item.name));
        if (stat.size > SHARED_FILE_MAX_BYTES) throw new Error("This file is larger than the current 32 MB limit");
        entries.push({ path: item.name, size: stat.size, modifiedAt: stat.mtimeMs });
      }
      return { entries, version: createHash("sha256").update(JSON.stringify(entries)).digest("hex"), state: "ready" };
    } catch (error) {
      return { entries: [], version: "", state: "unavailable", error: item.publicationId ? "Waiting for files from the sharing computer" : error instanceof MultiplayerError ? "The original item moved or is offline" : (error as NodeJS.ErrnoException).code ? "The original item moved or is offline" : (error as Error).message };
    }
  }
  read(user: MultiplayerUser, id: string, entry: string) {
    const item = this.get(user, id);
    const path = this.checkedPath(item, entry);
    let fd: number | undefined;
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = fstatSync(fd);
      if (!before.isFile()) throw new MultiplayerError("File not found", 404);
      if (before.size > SHARED_FILE_MAX_BYTES) throw new MultiplayerError("This file is larger than the current 32 MB limit");
      const buffer = Buffer.alloc(before.size + 1);
      let length = 0, read = 0;
      do { read = readSync(fd, buffer, length, buffer.length - length, length); length += read; } while (read && length < buffer.length);
      const data = buffer.subarray(0, length);
      const after = fstatSync(fd);
      if (data.length > SHARED_FILE_MAX_BYTES || before.size !== after.size || before.mtimeMs !== after.mtimeMs || this.checkedPath(item, entry) !== path) throw new MultiplayerError("File changed while loading; try again", 409);
      return { data, name: basename(path), version: createHash("sha256").update(data).digest("hex") };
    } catch (error) {
      if (error instanceof MultiplayerError) throw error;
      throw new MultiplayerError("File not found", 404);
    } finally { if (fd !== undefined) closeSync(fd); }
  }
}
