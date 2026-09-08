import { randomUUID } from "crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { CODEX_CHECKPOINT_MAX_BYTES, readCodexCheckpoint, type CodexCheckpoint } from "./codexCheckpoint";
import { MultiplayerError, type MultiplayerStore } from "./multiplayerStore";

export type RunnerBinding = { hostId: string; runnerId: string; sessionId?: string };
/** Trusted desktop adapters, registered by backend code, not browser-supplied
 * URLs. Mutations must be idempotent for the supplied move ID and generation.
 * retire/discard resolve only after the whole runner is positively stopped. */
export interface SessionRunnerHost {
  id: string;
  name: string;
  userId: string;
  receiving?: boolean;
  localSource?: boolean;
  available?(): boolean;
  checkpoint(binding: RunnerBinding, moveId: string): Promise<CodexCheckpoint>;
  stage(binding: RunnerBinding, checkpoint: CodexCheckpoint, moveId: string): Promise<void>;
  retire(binding: RunnerBinding, moveId: string): Promise<void>;
  restore(binding: RunnerBinding, moveId: string): Promise<void>;
  discard(binding: RunnerBinding, moveId: string): Promise<void>;
  activate(binding: RunnerBinding, checkpoint: CodexCheckpoint, generation: number, moveId: string): Promise<void>;
  state(binding: RunnerBinding, generation: number): Promise<"active" | "staged" | "stopped" | "unknown">;
  messages(binding: RunnerBinding): Promise<any>;
  prompt(binding: RunnerBinding, text: string, attachments: string[], generation: number, actorId?: string): Promise<void>;
  pause(binding: RunnerBinding, paused: boolean, generation: number): Promise<void>;
  image(binding: RunnerBinding, id: string): Promise<Response>;
  upload(binding: RunnerBinding, body: FormData): Promise<any>;
}
type Phase = "capturing" | "staging" | "cancelling" | "retiring" | "activating" | "completed" | "cancelled" | "stopped";
type Move = { id: string; requestId: string; userId: string; source: RunnerBinding; target: RunnerBinding; generation: number; phase: Phase; cancelled?: boolean; checkpoint?: boolean };
type Receipt = { requestId: string; userId: string; hostId: string; generation: number; state: "completed" | "cancelled" | "stopped" };
type Entry = { binding: RunnerBinding; generation: number; move?: Move; receipts: Receipt[] };
type State = { version: 1; sessions: Record<string, Entry> };
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SESSION = /^mp-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HOST = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const JOURNAL_MAX_BYTES = 2 * 1024 * 1024;
const RECEIPT_LIMIT = 256; // Refuse more moves instead of forgetting retry IDs.
const terminal = (phase?: Phase) => !phase || ["completed", "cancelled", "stopped"].includes(phase);

/** One gateway process owns this durable runner journal. Account grants remain
 * in MultiplayerStore; this journal is the sole authority for runner routing.
 * It never infers that an unreachable computer has stopped. */
export class SessionRunnerCoordinator {
  private readonly file: string;
  private readonly checkpoints: string;
  private data: State;
  private failed = false;
  private closed = false;
  private closing = false;
  private hosts = new Map<string, SessionRunnerHost>();
  private tails = new Map<string, Promise<unknown>>();
  onChange?: (id: string) => void;
  constructor(readonly store: MultiplayerStore, hosts: SessionRunnerHost[] = []) {
    this.file = join(store.directory, "runner-state.json");
    this.checkpoints = join(store.directory, "runner-checkpoints");
    mkdirSync(this.checkpoints, { recursive: true, mode: 0o700 });
    const checkpointDirectory = lstatSync(this.checkpoints);
    if (!checkpointDirectory.isDirectory() || checkpointDirectory.isSymbolicLink()) throw new Error("Native checkpoints need a private directory");
    chmodSync(this.checkpoints, 0o700);
    if (existsSync(this.file)) {
      const stat = lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > JOURNAL_MAX_BYTES || (stat.mode & 0o077)) throw new Error("Runner state must be a private regular file");
      this.data = JSON.parse(readFileSync(this.file, "utf8"));
      if (this.data.version !== 1 || !this.data.sessions || typeof this.data.sessions !== "object" || Array.isArray(this.data.sessions)) throw new Error("Unsupported runner state");
      for (const [id, entry] of Object.entries(this.data.sessions)) {
        if (!entry || !SESSION.test(id) || !Number.isSafeInteger(entry.generation) || entry.generation < 1 || !this.validBinding(entry.binding) || !Array.isArray(entry.receipts) || entry.receipts.length > RECEIPT_LIMIT) throw new Error("Invalid runner state");
        if (entry.binding.sessionId !== undefined && entry.binding.sessionId !== id) throw new Error("Runner belongs to another public session");
        const seen = new Set<string>();
        for (const receipt of entry.receipts) {
          if (!receipt || !UUID.test(receipt.requestId) || seen.has(receipt.requestId) || !UUID.test(receipt.userId) || !HOST.test(receipt.hostId) || !Number.isSafeInteger(receipt.generation) || receipt.generation < 1 || receipt.generation > entry.generation || !["completed", "cancelled", "stopped"].includes(receipt.state)) throw new Error("Invalid move receipt");
          seen.add(receipt.requestId);
        }
        const move = entry.move;
        if (move && (!UUID.test(move.id) || !UUID.test(move.requestId) || !UUID.test(move.userId) || !Number.isSafeInteger(move.generation) || move.generation < 2 || !this.validBinding(move.source) || !this.validBinding(move.target) || move.target.runnerId !== `mp-${move.id}` || !["capturing", "staging", "cancelling", "retiring", "activating", "completed", "cancelled", "stopped"].includes(move.phase) || (move.cancelled !== undefined && typeof move.cancelled !== "boolean") || (move.checkpoint !== undefined && typeof move.checkpoint !== "boolean"))) throw new Error("Invalid saved session move");
        if (move) {
          if ([move.source, move.target].some(binding => binding.sessionId !== undefined && binding.sessionId !== id)) throw new Error("Move belongs to another public session");
          const onTarget = entry.binding.hostId === move.target.hostId && entry.binding.runnerId === move.target.runnerId;
          const onSource = entry.binding.hostId === move.source.hostId && entry.binding.runnerId === move.source.runnerId;
          if (!(onTarget && entry.generation === move.generation || onSource && entry.generation === move.generation - 1) || (["activating", "completed"].includes(move.phase) && !onTarget) || (["capturing", "staging", "cancelling", "retiring", "cancelled"].includes(move.phase) && !onSource) || (["staging", "retiring", "activating", "completed"].includes(move.phase) && !move.checkpoint)) throw new Error("Runner binding disagrees with its move");
        }
      }
    } else this.data = { version: 1, sessions: {} };
    for (const host of hosts) this.register(host);
  }
  private validBinding(value: RunnerBinding) { return !!value && HOST.test(value.hostId) && SESSION.test(value.runnerId) && (value.sessionId === undefined || SESSION.test(value.sessionId)); }
  register(host: SessionRunnerHost) {
    if (!HOST.test(host.id) || !UUID.test(host.userId) || !host.name || host.name.length > 100 || (this.hosts.has(host.id) && this.hosts.get(host.id) !== host)) throw new Error("Invalid or duplicate runner host");
    this.hosts.set(host.id, host);
  }
  private host(binding: RunnerBinding) {
    const host = this.hosts.get(binding.hostId);
    if (!host) throw new MultiplayerError("Reconnect the computer running this session", 503);
    return host;
  }
  private check() { if (this.closed || this.failed) throw new MultiplayerError("Runner state needs recovery before work can continue", 503); }
  private authorized(id: string, userId: string) {
    const user = this.store.user(userId);
    return !!user?.passwordHash && !user.disabled && this.store.canPrompt(user, id);
  }
  private assertAccess(id: string, userId: string) { if (!this.authorized(id, userId)) throw new MultiplayerError("Session access ended", 403); }
  private durable(file: string, bytes: string) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, "wx", 0o600);
      try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, file);
      const directory = openSync(file === this.file ? this.store.directory : this.checkpoints, "r");
      try { fsyncSync(directory); } finally { closeSync(directory); }
    } catch (error) { if (existsSync(temporary)) unlinkSync(temporary); throw error; }
  }
  private set(id: string, entry: Entry) {
    this.check();
    const next: State = { version: 1, sessions: { ...this.data.sessions, [id]: entry } };
    try { const bytes = JSON.stringify(next); if (Buffer.byteLength(bytes) > JOURNAL_MAX_BYTES) throw new Error("Runner journal is full"); this.durable(this.file, bytes); }
    catch { this.failed = true; throw new MultiplayerError("Could not save runner state. No new runner will start.", 503); }
    this.data = next;
    try { this.onChange?.(id); } catch { /* An observer cannot undo a committed move. */ }
  }
  private update(id: string, change: Partial<Move>) {
    const entry = this.data.sessions[id];
    this.set(id, { ...entry, move: { ...entry.move!, ...change } });
  }
  private path(move: Move) { return join(this.checkpoints, `${move.id}.json`); }
  private checkpoint(move: Move) {
    const path = this.path(move), stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > Math.ceil(CODEX_CHECKPOINT_MAX_BYTES / 3) * 4 + 65536) throw new Error("Invalid stored native checkpoint");
    return readCodexCheckpoint(JSON.parse(readFileSync(path, "utf8"))).checkpoint;
  }
  private serial<T>(id: string, action: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new MultiplayerError("The session service is stopping", 503));
    const previous = this.tails.get(id) || Promise.resolve();
    const work = previous.catch(() => {}).then(() => { this.check(); return action(); });
    this.tails.set(id, work);
    void work.finally(() => { if (this.tails.get(id) === work) this.tails.delete(id); }).catch(() => {});
    return work;
  }
  binding(id: string) { return this.data.sessions[id]?.binding; }
  sourceConnected(id: string) {
    const binding = this.binding(id), host = binding && this.hosts.get(binding.hostId);
    return !!host && host.available?.() !== false;
  }
  bindLocalSource(id: string, userId: string, hostId: string) {
    return this.serial(id, async () => {
      this.assertAccess(id, userId);
      const grant = this.store.state.grants[id], host = this.hosts.get(hostId), entry = this.data.sessions[id];
      if (grant.sourceHostId && grant.sourceHostId !== hostId) throw new MultiplayerError("Choose this chat's original desktop", 403);
      if (!SESSION.test(id) || !grant.localSessionId || grant.userId !== userId || !host?.localSource || host.userId !== userId || host.receiving !== false) throw new MultiplayerError("Choose this chat's original desktop", 403);
      if (entry) return;
      this.set(id, { binding: { hostId, runnerId: id, sessionId: id }, generation: 1, receipts: [] });
    });
  }
  localSource(id: string) {
    const entry = this.data.sessions[id];
    // A local grant becomes shareable only after a completed generation change.
    // An unavailable source host must never make a still-local chat look moved.
    return !!this.store.state.grants[id]?.localSessionId && (!entry || entry.generation === 1);
  }
  pending() { return Object.keys(this.data.sessions).filter(id => this.moving(id)); }
  moving(id: string) { return !terminal(this.data.sessions[id]?.move?.phase); }
  terminalAllowed(id: string) {
    const entry = this.data.sessions[id];
    return !this.closed && !this.failed && !this.closing && (!entry || (!this.moving(id) && entry.move?.phase !== "stopped" && entry.binding.hostId === "gateway" && entry.binding.runnerId === id));
  }
  summary(id: string) {
    const entry = this.data.sessions[id];
    if (!entry) return undefined;
    return { generation: entry.generation, state: this.moving(id) ? "moving" : entry.move?.phase === "stopped" ? "stopped" : "active", hostName: this.hosts.get(entry.binding.hostId)?.name || "Disconnected computer" };
  }
  status(id: string, userId: string) {
    this.assertAccess(id, userId);
    const grant = this.store.state.grants[id], entry = this.data.sessions[id];
    return { ...this.summary(id), generation: entry?.generation || 1, state: this.summary(id)?.state || "active",
      hostId: entry?.binding.hostId || "gateway",
      runnerId: entry?.binding.runnerId || id,
      canShare: grant.userId === userId,
      name: grant.name, agent: grant.agent, localSource: this.localSource(id),
      canMove: grant.agent === "codex" && (!grant.localSessionId || !!entry && this.hosts.get(entry.binding.hostId)?.localSource && grant.userId === userId) && !grant.paused && entry?.move?.phase !== "stopped" && !!this.hosts.get(entry?.binding.hostId || "gateway") && this.hosts.get(entry?.binding.hostId || "gateway")?.available?.() !== false,
      targets: [...this.hosts.values()].filter(host => host.receiving !== false && host.userId === userId && host.available?.() !== false).map(({ id, name }) => ({ id, name })),
      requestId: entry?.move?.userId === userId ? entry.move.requestId : undefined,
      targetHostId: entry?.move?.userId === userId ? entry.move.target.hostId : undefined };
  }
  private finish(id: string, phase: Receipt["state"]) {
    const entry = this.data.sessions[id], move = entry.move!;
    const receipt: Receipt = { requestId: move.requestId, userId: move.userId, hostId: move.target.hostId, generation: entry.generation, state: phase };
    this.set(id, { ...entry, move: { ...move, phase }, receipts: [...entry.receipts.filter(value => value.requestId !== move.requestId), receipt] });
    return receipt;
  }
  private async cancelBeforeRetirement(id: string) {
    if (this.data.sessions[id].move!.phase !== "cancelling") this.update(id, { phase: "cancelling" });
    const entry = this.data.sessions[id], move = entry.move!;
    // No destination activation was allowed before this boundary. Stop any
    // staged destination first; a failed/unknown stop never revives the source.
    await this.host(move.target).discard(move.target, move.id);
    const owner = this.store.state.grants[id]?.userId;
    if (owner && this.authorized(id, owner)) await this.host(move.source).restore(move.source, move.id);
    else { await this.host(move.source).retire(move.source, move.id); return this.finish(id, "stopped"); }
    return this.finish(id, "cancelled");
  }
  private async drive(id: string, authenticated: () => boolean) {
    let entry = this.data.sessions[id], move = entry.move!;
    const permitted = () => !this.closed && !this.closing && authenticated() && !this.data.sessions[id].move?.cancelled && this.authorized(id, move.userId) && this.hosts.get(move.target.hostId)?.userId === move.userId;
    if (move.phase === "cancelling") return this.cancelBeforeRetirement(id);
    if (["capturing", "staging"].includes(move.phase) && !permitted()) return this.cancelBeforeRetirement(id);
    if (move.phase === "capturing") {
      try {
        const checkpoint = readCodexCheckpoint(await this.host(move.source).checkpoint(move.source, move.id)).checkpoint;
        this.durable(this.path(move), JSON.stringify(checkpoint));
        this.update(id, { phase: "staging", checkpoint: true });
      } catch (error) {
        if (!this.failed) await this.cancelBeforeRetirement(id);
        throw error;
      }
    }
    move = this.data.sessions[id].move!;
    if (move.phase === "staging") {
      if (!permitted()) return this.cancelBeforeRetirement(id);
      try { await this.host(move.target).stage(move.target, this.checkpoint(move), move.id); }
      catch (error) { await this.cancelBeforeRetirement(id); throw error; }
      if (!permitted()) return this.cancelBeforeRetirement(id);
      this.update(id, { phase: "retiring" });
    }
    move = this.data.sessions[id].move!;
    if (move.phase === "retiring") {
      // Intent is durable before stopping. A lost stop reply can only be retried;
      // no timeout or exception is taken as proof the old runner stopped.
      await this.host(move.source).retire(move.source, move.id);
      entry = this.data.sessions[id];
      this.set(id, { ...entry, binding: move.target, generation: move.generation, move: { ...entry.move!, phase: "activating" } });
    }
    move = this.data.sessions[id].move!;
    if (move.phase === "activating") {
      if (!permitted()) { await this.host(move.target).retire(move.target, move.id); return this.finish(id, "stopped"); }
      const target = this.host(move.target), state = await target.state(move.target, move.generation);
      if (state === "unknown") throw new MultiplayerError("Waiting for the receiving computer to confirm its runner", 503);
      if (!permitted()) { await target.retire(move.target, move.id); return this.finish(id, "stopped"); }
      if (state !== "active") await target.activate(move.target, this.checkpoint(move), move.generation, move.id);
      if (!permitted()) { await target.retire(move.target, move.id); return this.finish(id, "stopped"); }
      if (await target.state(move.target, move.generation) !== "active") throw new MultiplayerError("The receiving runner has not confirmed this move", 503);
      if (!permitted()) { await target.retire(move.target, move.id); return this.finish(id, "stopped"); }
      return this.finish(id, "completed");
    }
    return this.data.sessions[id].receipts.at(-1)!;
  }
  move(id: string, userId: string, requestId: string, targetHostId: string, authenticated: () => boolean) {
    if (!SESSION.test(id) || !UUID.test(requestId) || !HOST.test(targetHostId)) throw new MultiplayerError("Invalid session move");
    return this.serial(id, async () => {
      this.assertAccess(id, userId); if (!authenticated()) throw new MultiplayerError("Please sign in", 401);
      let entry = this.data.sessions[id];
      const previous = entry?.receipts.find(value => value.requestId === requestId);
      if (previous) {
        if (previous.userId !== userId || previous.hostId !== targetHostId) throw new MultiplayerError("This move request already belongs to another action", 409);
        return previous;
      }
      const targetHost = this.hosts.get(targetHostId), grant = this.store.state.grants[id];
      if (!targetHost || targetHost.receiving === false || targetHost.userId !== userId) throw new MultiplayerError("Choose your own connected computer", 403);
      const sourceHost = this.hosts.get(this.moving(id) ? entry.move!.source.hostId : entry?.binding.hostId || "gateway");
      if (grant.agent !== "codex" || grant.localSessionId && (!sourceHost?.localSource || grant.userId !== userId) || grant.paused) throw new MultiplayerError("This native session cannot move from its current host yet", 409);
      if (this.moving(id)) {
        if (entry.move!.requestId !== requestId || entry.move!.userId !== userId || entry.move!.target.hostId !== targetHostId) throw new MultiplayerError("This session already has a move to finish", 409);
        return this.drive(id, authenticated);
      }
      if (targetHost.available?.() === false) throw new MultiplayerError("Reconnect your receiving computer first", 503);
      if (entry?.move?.phase === "stopped") throw new MultiplayerError("Recover the stopped receiving runner before moving again", 409);
      if ((entry?.receipts.length || 0) >= RECEIPT_LIMIT || (entry?.generation || 1) >= Number.MAX_SAFE_INTEGER) throw new MultiplayerError("This session's move history is full", 409);
      const source = { ...(entry?.binding || { hostId: "gateway", runnerId: id }), sessionId: id }; this.host(source);
      if (source.hostId === targetHostId) {
        const receipt: Receipt = { requestId, userId, hostId: targetHostId, generation: entry?.generation || 1, state: "completed" };
        this.set(id, { ...entry, binding: source, generation: receipt.generation, receipts: [...entry?.receipts || [], receipt] });
        return receipt;
      }
      const moveId = randomUUID();
      const move: Move = { id: moveId, requestId, userId, source, target: { hostId: targetHostId, runnerId: `mp-${moveId}`, sessionId: id }, generation: (entry?.generation || 1) + 1, phase: "capturing" };
      const obsolete = entry?.move;
      this.set(id, { binding: source, generation: entry?.generation || 1, receipts: entry?.receipts || [], move });
      if (obsolete && existsSync(this.path(obsolete))) { try { unlinkSync(this.path(obsolete)); } catch { /* Private old snapshots can be cleaned up later. */ } }
      return this.drive(id, authenticated);
    });
  }
  cancel(id: string, userId: string) {
    this.assertAccess(id, userId);
    const move = this.data.sessions[id]?.move;
    if (move && !terminal(move.phase)) {
      if (move.userId !== userId && this.store.state.grants[id].userId !== userId) throw new MultiplayerError("Only the sender or session owner can cancel this move", 403);
      this.update(id, { cancelled: true });
    }
    return this.serial(id, async () => this.moving(id) ? this.drive(id, () => false) : this.status(id, userId));
  }
  /** Restart recovery never starts a destination on a guess. Before retirement
   * it cancels; afterwards it only accepts an already-active, matching runner. */
  recover(id: string) {
    return this.serial(id, async () => {
      const entry = this.data.sessions[id], move = entry?.move;
      if (!move || terminal(move.phase)) return;
      if (["capturing", "staging", "cancelling"].includes(move.phase)) return this.cancelBeforeRetirement(id);
      if (move.phase === "activating") {
        if (move.cancelled || !this.authorized(id, move.userId) || this.hosts.get(move.target.hostId)?.userId !== move.userId) { await this.host(move.target).retire(move.target, move.id); return this.finish(id, "stopped"); }
        const state = await this.host(move.target).state(move.target, move.generation);
        // Access may have changed while the remote state call was in flight.
        if (this.data.sessions[id].move?.cancelled || !this.authorized(id, move.userId)) { await this.host(move.target).retire(move.target, move.id); return this.finish(id, "stopped"); }
        if (state === "active") return this.finish(id, "completed");
      }
      // Retrying the same request with a fresh authenticated caller can finish
      // retirement/activation. Until then every prompt remains fenced out.
      throw new MultiplayerError("Reconnect to finish this session move", 503);
    });
  }
  withRunner<T>(id: string, userId: string, authenticated: () => boolean, action: (host: SessionRunnerHost | undefined, binding: RunnerBinding | undefined, generation: number) => Promise<T>) {
    return this.serial(id, async () => {
      this.assertAccess(id, userId); if (!authenticated()) throw new MultiplayerError("Please sign in", 401);
      const entry = this.data.sessions[id];
      if (this.moving(id) || entry?.move?.phase === "stopped") throw new MultiplayerError("This session is waiting for its move to finish", 409);
      if (!entry && this.store.state.grants[id]?.sourceHostId) throw new MultiplayerError("Reconnect the original desktop to finish sharing this chat", 409);
      return action(entry ? this.host(entry.binding) : undefined, entry?.binding, entry?.generation || 1);
    });
  }
  routed(id: string) {
    this.check();
    const entry = this.data.sessions[id];
    if (!entry) {
      if (this.store.state.grants[id]?.sourceHostId) throw new MultiplayerError("Reconnect the original desktop to finish sharing this chat", 409);
      return undefined;
    }
    if (this.moving(id) || entry.move?.phase === "stopped") throw new MultiplayerError("This session is moving. Its saved chat will return when connected.", 409);
    return { host: this.host(entry.binding), binding: entry.binding, generation: entry.generation };
  }
  assertMutable(id: string) { if (this.moving(id)) throw new MultiplayerError("Finish or cancel this move first", 409); }
  async close() { this.closing = true; await Promise.allSettled([...this.tails.values()]); this.closed = true; }
}
