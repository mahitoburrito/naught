import { randomUUID } from "crypto";
import { constants, chmodSync, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { captureCodexCheckpoint, CODEX_CHECKPOINT_MAX_BYTES, readCodexCheckpoint, type CodexCheckpoint } from "./codexCheckpoint";
import { findLiveCodexTranscript, localProcessInspector, localProcessTree, type LocalCodexIdentity, type LocalProcess, type LocalProcessInspector } from "./localCodexIdentity";
import { holdLocalChat, releaseLocalChat } from "./localChatFence";

type HeldProcess = LocalProcess & { alreadyStopped: boolean };
type Phase = "freezing" | "frozen" | "restoring" | "restored" | "retiring" | "retired";
type Record = { version: 1; sessionId: string; moveId: string; phase: Phase; root: LocalProcess; identity: LocalCodexIdentity; held: HeldProcess[]; checkpointHash?: string };
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const LOCAL_ID = /^[A-Za-z0-9_-]{1,160}$/;
const sameBirth = (a: LocalProcess, b?: LocalProcess) => !!b && a.pid === b.pid && a.started === b.started;
const stopped = (p: LocalProcess) => p.state?.includes("T") === true;
const dead = (p?: LocalProcess) => !p || p.state?.includes("Z") === true;
const awake = (p: LocalProcess) => !!p.state && !stopped(p) && !dead(p);
const validProcess = (p: LocalProcess) => !!p && Number.isSafeInteger(p.pid) && p.pid > 1 && Number.isSafeInteger(p.parent) && p.parent >= 0 && typeof p.started === "string" && p.started.length > 0 && p.started.length < 100;
const operations = new Map<string, Promise<unknown>>();

/** One native source and one move. This backend-only object never accepts a
 * browser-provided PID or path. Callers supply their own live terminal handle.
 * The durable journal records every signal intent before touching a process. */
export class LocalCodexCapture {
  private record?: Record;
  private readonly inspector: LocalProcessInspector;
  private readonly file: string;
  private readonly snapshot: string;
  constructor(private readonly options: {
    directory: string; sessionId: string; moveId: string;
    terminal: () => { pid: number } | undefined;
    drain: () => Promise<void>;
    inspector?: LocalProcessInspector;
    signal?: (pid: number, signal: "SIGSTOP" | "SIGCONT" | "SIGKILL") => void;
    timeout?: number;
  }) {
    if (!LOCAL_ID.test(options.sessionId) || !UUID.test(options.moveId)) throw new Error("Invalid local handoff");
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const dir = lstatSync(options.directory);
    if (!dir.isDirectory() || dir.isSymbolicLink()) throw new Error("A local handoff needs a private state directory");
    chmodSync(options.directory, 0o700);
    const directory = realpathSync(options.directory);
    this.file = join(directory, "source.json"); this.snapshot = join(directory, "checkpoint.json");
    this.inspector = options.inspector || localProcessInspector;
    if (existsSync(this.file)) {
      const value = this.readJSON(this.file, 128 * 1024) as Record;
      if (!value || value.version !== 1 || value.sessionId !== options.sessionId || value.moveId !== options.moveId || !["freezing", "frozen", "restoring", "restored", "retiring", "retired"].includes(value.phase) || !validProcess(value.root) || !value.identity || !validProcess(value.identity.writer) || !UUID.test(value.identity.nativeId) || typeof value.identity.path !== "string" || value.identity.path.length > 8192 || /[\x00-\x1f\x7f]/.test(value.identity.path) || !Number.isSafeInteger(value.identity.device) || !Number.isSafeInteger(value.identity.inode) || !Array.isArray(value.held) || value.held.length > 128 || value.held.some(p => !validProcess(p) || typeof p.alreadyStopped !== "boolean") || new Set(value.held.map(p => p.pid)).size !== value.held.length || value.checkpointHash !== undefined && !/^[a-f0-9]{64}$/.test(value.checkpointHash)) throw new Error("Invalid saved local handoff");
      this.record = value;
      const known = new Map(value.held.map(p => [p.pid, p]));
      for (const p of value.held) {
        const seen = new Set<number>(); let cursor: LocalProcess | undefined = p;
        while (cursor && cursor.pid !== value.root.pid && !seen.has(cursor.pid)) { seen.add(cursor.pid); cursor = known.get(cursor.parent); }
        if (!cursor || cursor.pid !== value.root.pid || !sameBirth(value.root, cursor)) throw new Error("Saved source processes do not belong to this terminal");
      }
      if (["frozen", "retiring", "retired"].includes(value.phase) && (!value.checkpointHash || !sameBirth(value.identity.writer, known.get(value.identity.writer.pid)))) throw new Error("Saved handoff has no captured native writer");
      if (value.phase !== "restored") holdLocalChat(options.sessionId, options.moveId);
    }
  }
  private readJSON(file: string, limit: number) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > limit) throw new Error("Invalid local handoff file");
    return JSON.parse(readFileSync(file, "utf8"));
  }
  private write(file: string, value: unknown) {
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temp, "wx", 0o600);
      try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temp, file);
      const dir = openSync(this.options.directory, "r"); try { fsyncSync(dir); } finally { closeSync(dir); }
    } finally { try { unlinkSync(temp); } catch {} }
  }
  private save(change: Partial<Record>) {
    this.assertCurrent();
    const next = { ...this.record!, ...change };
    this.write(this.file, next); this.record = next;
  }
  private assertCurrent() {
    const current = existsSync(this.file) ? this.readJSON(this.file, 128 * 1024) : undefined;
    if (JSON.stringify(current) !== JSON.stringify(this.record)) throw new Error("This handoff changed. Reconnect to its current state.");
  }
  private serial<T>(action: () => Promise<T>) {
    const work = (operations.get(this.file) || Promise.resolve()).catch(() => {}).then(() => { this.assertCurrent(); return action(); });
    operations.set(this.file, work);
    void work.finally(() => { if (operations.get(this.file) === work) operations.delete(this.file); }).catch(() => {});
    return work;
  }
  private async processes() { return new Map((await this.inspector.processes()).map(p => [p.pid, p])); }
  private async signal(p: LocalProcess, signal: "SIGSTOP" | "SIGCONT" | "SIGKILL") {
    const rows = await this.processes(), current = rows.get(p.pid);
    if (!sameBirth(p, current) || dead(current)) return;
    // Re-check on recovery too: a saved PID must never target this server or
    // one of its ancestors, even if the current process tree has changed.
    const ancestors = new Set<number>(); let self = rows.get(process.pid);
    if (!self) throw new Error("Cannot verify the handoff server's process identity");
    while (self && !ancestors.has(self.pid)) { ancestors.add(self.pid); self = rows.get(self.parent); }
    if (ancestors.has(p.pid) || p.pid === process.ppid) throw new Error("A handoff cannot signal its own server");
    this.assertCurrent();
    if (this.options.signal) this.options.signal(p.pid, signal); else process.kill(p.pid, signal);
  }
  private async wait(label: string, predicate: (rows: Map<number, LocalProcess>) => boolean) {
    const end = Date.now() + (this.options.timeout || 5000);
    do { if (predicate(await this.processes())) return; await new Promise(resolve => setTimeout(resolve, 40)); } while (Date.now() < end);
    throw new Error(label);
  }
  private async freezeTree() {
    const root = this.record!.root, held = () => this.record!.held;
    for (let pass = 0; pass <= 128; pass++) {
      const rows = await this.processes();
      if (!sameBirth(root, rows.get(root.pid))) throw new Error("The source terminal changed before it could pause");
      const tree = localProcessTree([...rows.values()], root.pid);
      const next = [...tree.values()].find(p => !held().some(saved => sameBirth(saved, p)));
      if (!next) {
        if (held().some(p => { const now = rows.get(p.pid); return sameBirth(p, now) && !dead(now) && !stopped(now!); })) throw new Error("The source did not stay paused");
        return;
      }
      if (held().some(p => p.pid === next.pid)) throw new Error("A source process changed while pausing");
      if (held().length >= 128) throw new Error("This source has too many processes to pause");
      // Parents are visited first. Repeating the tree scan also catches a
      // child created while its own parent was being stopped.
      this.save({ held: [...held(), { ...next, alreadyStopped: !!stopped(next) }] });
      const current = (await this.processes()).get(next.pid);
      if (!sameBirth(next, current) || dead(current)) continue;
      if (!stopped(current!)) await this.signal(next, "SIGSTOP");
      await this.wait("Could not confirm that the source paused", rows => { const p = rows.get(next.pid); return !sameBirth(next, p) || dead(p) || !!stopped(p!); });
    }
    throw new Error("The source process tree did not settle");
  }
  private readNative() {
    const identity = this.record!.identity, stat = lstatSync(identity.path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.dev !== identity.device || stat.ino !== identity.inode || stat.size > CODEX_CHECKPOINT_MAX_BYTES) throw new Error("The source history file changed");
    const fd = openSync(identity.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const before = fstatSync(fd);
      if (before.dev !== identity.device || before.ino !== identity.inode || before.size !== stat.size || before.nlink !== 1) throw new Error("The source history file changed");
      const bytes = Buffer.alloc(before.size);
      let count = 0;
      while (count < bytes.length) { const size = readSync(fd, bytes, count, bytes.length - count, count); if (!size) throw new Error("The source history is incomplete"); count += size; }
      const after = fstatSync(fd), path = lstatSync(identity.path);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || path.dev !== before.dev || path.ino !== before.ino || path.isSymbolicLink() || path.nlink !== 1) throw new Error("The source history changed during capture");
      return captureCodexCheckpoint(bytes, identity.nativeId);
    } finally { closeSync(fd); }
  }
  private async frozenIdentity() {
    const record = this.record!, rows = await this.processes(), writer = rows.get(record.identity.writer.pid);
    if (!sameBirth(record.identity.writer, writer) || dead(writer) || !stopped(writer!)) throw new Error("The native writer is not confirmed paused");
    const current = await findLiveCodexTranscript(record.root.pid, this.inspector);
    if (!current || current.nativeId !== record.identity.nativeId || current.writer.pid !== record.identity.writer.pid || current.device !== record.identity.device || current.inode !== record.identity.inode) throw new Error("The paused chat identity changed");
  }
  checkpoint(): Promise<CodexCheckpoint> { return this.serial(async () => {
    if (this.record && !["freezing", "frozen"].includes(this.record.phase)) throw new Error("This source handoff cannot capture again");
    if (!this.record) {
      const terminal = this.options.terminal(); if (!terminal) throw new Error("Open the original local chat first");
      const identity = await findLiveCodexTranscript(terminal.pid, this.inspector);
      if (!identity || this.options.terminal() !== terminal) throw new Error("Wait for the original chat to finish starting");
      const rows = await this.processes(), root = rows.get(terminal.pid);
      if (!root || this.options.terminal() !== terminal) throw new Error("The original terminal ended");
      // Never pause this server, its ancestors, or a terminal containing it.
      const ancestors = new Set<number>(); let self = rows.get(process.pid);
      if (!self) throw new Error("Cannot verify the handoff server's process identity");
      while (self && !ancestors.has(self.pid)) { ancestors.add(self.pid); self = rows.get(self.parent); }
      if (ancestors.has(root.pid) || localProcessTree([...rows.values()], root.pid).has(process.pid)) throw new Error("A handoff cannot pause its own server");
      holdLocalChat(this.options.sessionId, this.options.moveId);
      try { this.save({ version: 1, sessionId: this.options.sessionId, moveId: this.options.moveId, phase: "freezing", root, identity, held: [] }); }
      catch (error) { releaseLocalChat(this.options.sessionId, this.options.moveId); throw error; }
    }
    try {
      await this.options.drain();
      await this.freezeTree(); await this.frozenIdentity();
      const checkpoint = this.readNative();
      await this.frozenIdentity();
      if (this.record!.checkpointHash && this.record!.checkpointHash !== checkpoint.sha256) throw new Error("The captured history changed");
      this.write(this.snapshot, checkpoint); this.save({ phase: "frozen", checkpointHash: checkpoint.sha256 });
      return checkpoint;
    } catch (error) { await this.restoreNow(); throw error; }
  }); }
  private async restoreNow() {
    if (!this.record || this.record.phase === "restored") { releaseLocalChat(this.options.sessionId, this.options.moveId); return; }
    if (["retiring", "retired"].includes(this.record.phase)) throw new Error("A retired source cannot start again");
    this.save({ phase: "restoring" });
    for (const saved of [...this.record.held].reverse()) {
      const current = (await this.processes()).get(saved.pid);
      if (!sameBirth(saved, current) || dead(current) || saved.alreadyStopped) continue;
      if (stopped(current!)) await this.signal(saved, "SIGCONT");
      await this.wait("Could not confirm that the original chat resumed", rows => { const p = rows.get(saved.pid); return !sameBirth(saved, p) || dead(p) || awake(p!); });
    }
    this.save({ phase: "restored" }); releaseLocalChat(this.options.sessionId, this.options.moveId);
  }
  restore() { return this.serial(() => this.restoreNow()); }
  retire() { return this.serial(async () => {
    if (this.record?.phase === "retired") return;
    if (!this.record || !["frozen", "retiring"].includes(this.record.phase) || !this.record.checkpointHash) throw new Error("Capture the original chat before retiring it");
    const saved = readCodexCheckpoint(this.readJSON(this.snapshot, 46 * 1024 * 1024)).checkpoint;
    if (saved.sha256 !== this.record.checkpointHash || saved.nativeId !== this.record.identity.nativeId) throw new Error("The saved handoff changed");
    this.save({ phase: "retiring" });
    for (const process of [...this.record.held].reverse()) {
      const now = (await this.processes()).get(process.pid);
      if (!sameBirth(process, now) || dead(now)) continue;
      await this.signal(process, "SIGKILL");
      await this.wait("Waiting for the old source process to stop", rows => { const p = rows.get(process.pid); return !sameBirth(process, p) || dead(p); });
    }
    await this.wait("The original writer has not stopped", rows => { const p = rows.get(this.record!.identity.writer.pid); return !sameBirth(this.record!.identity.writer, p) || dead(p); });
    this.save({ phase: "retired" });
    // Keep the local input fence. The caller must route this chat to the new
    // runner; typing into the old host shell must never become a fallback.
  }); }
  get phase() { return this.record?.phase; }
  get sessionId() { return this.options.sessionId; }
}
