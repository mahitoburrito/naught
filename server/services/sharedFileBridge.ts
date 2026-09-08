import { createHash, randomUUID } from "crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { dirname, isAbsolute, join, relative, sep } from "path";
import { homedir } from "os";
import { excluded, SHARED_FILE_MAX_BYTES } from "./sharedItems";

type Entry = { hash: string; data: Buffer; mode: number };
type State = { version: 1; localRoot: string; stagingRoot: string; onlyFile?: string; files: Record<string, { local: string | null; staging: string | null }> };
type Tree = { entries: Map<string, Entry>; blocked: Set<string>; conflicts: Set<string> };
export type BridgeStatus = { changed: number; conflicts: string[]; blocked: string[] };

/** File transport only touches a dedicated staging root. This bridge is the
 * boundary to a locally chosen working folder: regular files only, no shortcuts,
 * hard links, secret paths, broad parent shares, or automatic conflict overwrite.
 * No shell, hooks, or imported executable code runs here. */
export class SharedFileBridge {
  private state: State;
  private marker: string;
  constructor(readonly localRoot: string, readonly stagingRoot: string, readonly stateFile: string, readonly onlyFile?: string, managedCopy = false) {
    for (const root of [localRoot, stagingRoot]) {
      if (!isAbsolute(root) || realpathSync(root) !== root || lstatSync(root).isSymbolicLink() || !lstatSync(root).isDirectory()) throw new Error("Choose a real local folder");
    }
    // A single file can live above the private helper directory (for example,
    // ~/plan.md above ~/.openui). Its exact-name filter still excludes siblings.
    // Folder shares must never contain staging or recursively copy themselves.
    if (localRoot === stagingRoot || localRoot.startsWith(stagingRoot + sep) || (!onlyFile && stagingRoot.startsWith(localRoot + sep))) throw new Error("Working and sync folders must be separate");
    const home = realpathSync(homedir());
    if ((!managedCopy && localRoot.split(sep).some(excluded)) || (!onlyFile && (localRoot === sep || home === localRoot || home.startsWith(localRoot + sep)))) throw new Error("Choose one project, not a home or private folder");
    if (onlyFile && (onlyFile.includes("/") || onlyFile.includes("\\") || excluded(onlyFile) || !this.valid(onlyFile))) throw new Error("Invalid shared file");
    this.state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : { version: 1, localRoot, stagingRoot, onlyFile, files: {} };
    if (this.state.version !== 1 || this.state.localRoot !== localRoot || this.state.stagingRoot !== stagingRoot || this.state.onlyFile !== onlyFile) throw new Error("This sync journal belongs to another folder");
    this.state.files = Object.assign(Object.create(null), this.state.files);
    this.marker = `.openui-sync-${createHash("sha256").update(stateFile).digest("hex").slice(0, 16)}.marker`;
    for (const root of [localRoot, stagingRoot]) {
      const marker = join(root, this.marker);
      if (!existsSync(marker)) {
        if (existsSync(stateFile)) throw new Error("A sync folder was replaced. Reconnect it without overwriting local work.");
        writeFileSync(marker, "OpenUI sync folder\n", { flag: "wx", mode: 0o600 });
      }
    }
  }
  private valid(path: string) { return !!path && path.length <= 4096 && !path.includes("\\") && !/[\x00-\x1f\x7f]/.test(path) && path.split("/").every(part => !!part && part !== "." && part !== ".." && !excluded(part)); }
  private path(root: string, name: string, create = false) {
    if (!this.valid(name) || (this.onlyFile && name !== this.onlyFile)) throw new Error("File is outside this share");
    if (realpathSync(root) !== root || lstatSync(root).isSymbolicLink()) throw new Error("The chosen folder moved");
    const parts = name.split("/"); let parent = root;
    for (const part of parts.slice(0, -1)) {
      parent = join(parent, part);
      try { if (lstatSync(parent).isSymbolicLink() || !lstatSync(parent).isDirectory()) throw new Error("Unsafe folder path"); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !create) throw error; mkdirSync(parent, { mode: 0o700 }); }
    }
    if (realpathSync(parent) !== parent) throw new Error("Folder path changed");
    const path = join(root, name), inside = relative(root, path);
    if (isAbsolute(inside) || inside.startsWith(".." + sep)) throw new Error("File escaped the chosen folder");
    return path;
  }
  private read(root: string, name: string): Entry | null {
    let fd: number | undefined;
    try {
      const path = this.path(root, name);
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1 || before.size > SHARED_FILE_MAX_BYTES) throw new Error("Only regular files up to 32 MB can sync");
      const buffer = Buffer.alloc(before.size + 1); let length = 0, read = 0;
      do { read = readSync(fd, buffer, length, buffer.length - length, length); length += read; } while (read && length < buffer.length);
      const data = buffer.subarray(0, length), after = fstatSync(fd);
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || data.length > SHARED_FILE_MAX_BYTES || this.path(root, name) !== path) throw new Error("File changed during sync");
      return { data, hash: createHash("sha256").update(data).digest("hex"), mode: before.mode & 0o777 };
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    finally { if (fd !== undefined) closeSync(fd); }
  }
  private scan(root: string): Tree {
    const entries = new Map<string, Entry>(), blocked = new Set<string>(), conflicts = new Set<string>(); let count = 0, bytes = 0;
    if (realpathSync(root) !== root || lstatSync(root).isSymbolicLink()) throw new Error("The chosen folder moved");
    if (!existsSync(join(root, this.marker))) throw new Error("The sync folder marker is missing. Saved files were left alone.");
    const visit = (name: string, depth: number) => {
      if (!this.valid(name)) return;
      if (name.includes(".sync-conflict-")) conflicts.add(name);
      if (++count > 5000 || depth > 32) throw new Error("Choose a smaller folder (up to 5,000 entries)");
      try {
        const path = this.path(root, name), stat = lstatSync(path);
        if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) { blocked.add(name); return; }
        if (stat.isDirectory()) { if (this.onlyFile) { blocked.add(name); return; } for (const entry of readdirSync(path)) visit(`${name}/${entry}`, depth + 1); }
        else {
          bytes += stat.size; if (bytes > 256 * 1024 * 1024) throw new Error("Choose a folder smaller than 256 MB");
          const value = this.read(root, name); if (value) entries.set(name, value);
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") blocked.add(name);
        // A partial scan must never look like mass deletion.
        if (bytes > 256 * 1024 * 1024 || count > 5000) throw error;
      }
    };
    if (this.onlyFile) {
      visit(this.onlyFile, 0);
      for (const name of readdirSync(root)) if (this.valid(name) && name.includes(".sync-conflict-")) conflicts.add(name);
    } else for (const name of readdirSync(root)) visit(name, 0);
    return { entries, blocked, conflicts };
  }
  private write(root: string, name: string, expected: string | null, next: Entry | null) {
    const current = this.read(root, name);
    if ((current?.hash || null) !== expected) throw new Error("File changed during sync");
    if (current) {
      // Both local and incoming replacements have a recoverable content copy.
      const backup = join(dirname(this.stateFile), "versions", current.hash);
      mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
      if (!existsSync(backup)) writeFileSync(backup, current.data, { mode: 0o600, flag: "wx" });
    }
    const path = this.path(root, name, !!next);
    if (!next) { if (current) unlinkSync(path); return; }
    const temp = join(dirname(path), `.openui-sync-${randomUUID()}`);
    try {
      writeFileSync(temp, next.data, { flag: "wx", mode: current?.mode ?? 0o600 });
      chmodSync(temp, current?.mode ?? 0o600);
      if ((this.read(root, name)?.hash || null) !== expected || this.path(root, name) !== path) throw new Error("File changed during sync");
      renameSync(temp, path);
    } finally { if (existsSync(temp)) unlinkSync(temp); }
  }
  tick(): BridgeStatus {
    const local = this.scan(this.localRoot), staging = this.scan(this.stagingRoot);
    const status: BridgeStatus = { changed: 0, conflicts: [...new Set([...local.conflicts, ...staging.conflicts])], blocked: [...new Set([...local.blocked, ...staging.blocked])] };
    const names = new Set([...local.entries.keys(), ...staging.entries.keys(), ...Object.keys(this.state.files)]);
    for (const name of names) {
      if (!this.valid(name) || status.blocked.some(path => name === path || name.startsWith(path + "/"))) continue;
      const left = local.entries.get(name) || null, right = staging.entries.get(name) || null;
      const l = left?.hash || null, r = right?.hash || null;
      const base = this.state.files[name] || { local: null, staging: null };
      try {
        if (l === r) { if (l) this.state.files[name] = { local: l, staging: r }; else delete this.state.files[name]; continue; }
        if (l === base.local && r !== base.staging) { this.write(this.localRoot, name, l, right); this.state.files[name] = { local: r, staging: r }; }
        else if (r === base.staging && l !== base.local) { this.write(this.stagingRoot, name, r, left); this.state.files[name] = { local: l, staging: l }; }
        else { status.conflicts.push(name); continue; }
        status.changed++;
      } catch { status.blocked.push(name); }
    }
    mkdirSync(dirname(this.stateFile), { recursive: true, mode: 0o700 });
    const temp = this.stateFile + ".tmp";
    writeFileSync(temp, JSON.stringify(this.state), { mode: 0o600 }); renameSync(temp, this.stateFile);
    return status;
  }
}
