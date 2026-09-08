import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { promisify } from "util";
import { MultiplayerError, type MultiplayerPreferences } from "./multiplayerStore";
import { MultiplayerSandbox } from "./multiplayerSandbox";
import { readCodexCheckpoint, type CodexCheckpoint } from "./codexCheckpoint";
import { parseCodexConversation } from "./chatTranscript";
import { goalFields } from "./chatGoal";
import { IMAGE_MAX_BYTES, imageType, IMAGE_PROMPT_LABEL } from "./chatAttachments";
import type { RunnerBinding, SessionRunnerHost } from "./sessionRunnerCoordinator";

const exec = promisify(execFile), DOCKER = process.env.OPENUI_DOCKER || "docker";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SESSION = /^mp-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const PHASES = ["creating", "staged", "activating", "active", "capturing", "frozen", "retiring", "retired", "discarded"] as const;
type Phase = typeof PHASES[number];
type Record = { version: 1; hostId: string; ownerId: string; runnerId: string; sessionId?: string; role: "adopted" | "received"; phase: Phase; generation: number; containerId?: string; nativeId?: string; path?: string; cwd?: string; creationMove?: string; checkpointHash?: string; captureMove?: string; permissions?: "openui_shared"; cancelled: string[] };
export type CodexRunnerProvider = { id: string; requiresOpenaiAuth: boolean; settings: { name: string; base_url: string; wire_api: "responses"; requires_openai_auth: boolean } };
export interface CodexRunnerHostOptions {
  id: string;
  name: string;
  userId: string;
  directory: string;
  sandbox?: MultiplayerSandbox;
  preferences?: MultiplayerPreferences;
  provider?: CodexRunnerProvider;
  /** Local desktop code can create the sandbox with this chat's explicitly
   * selected project. The gateway never supplies a local filesystem path. */
  createWorkspace?: (binding: RunnerBinding, checkpoint: CodexCheckpoint, preferences: MultiplayerPreferences) => Promise<void>;
  validateWorkspace?: (runnerId: string) => Promise<void>;
  /** Trusted native desktop integration: stage ONLY the selected project and
   * this computer owner's own login. Must be idempotent; never execute the
   * incoming project. The returned path is inside this isolated container. */
  prepareWorkspace: (runnerId: string, checkpoint: CodexCheckpoint) => Promise<{ cwd: string }>;
  toolsAvailable?: () => boolean;
  sessionTool?: (input: { sessionId: string; runnerId: string; generation: number; actorId: string; name: string; args: unknown; expiresAt?: number }) => Promise<unknown>;
}

/** Real local Docker adapter. Its private journal is owned by one desktop
 * process. The native service survives reconnection; a retired container or
 * cancelled move can never be revived by a delayed operation. */
export class CodexRunnerHost implements SessionRunnerHost {
  readonly id: string; readonly name: string; readonly userId: string;
  private readonly sandbox: MultiplayerSandbox;
  private readonly tails = new Map<string, Promise<unknown>>();
  private failed = false;
  private readonly toolWatches = new Set<string>();
  constructor(private readonly options: CodexRunnerHostOptions) {
    this.id = options.id; this.name = options.name; this.userId = options.userId;
    if (!/^[a-z0-9][a-z0-9_-]{0,79}$/.test(this.id) || !UUID.test(this.userId) || !this.name || this.name.length > 100) throw new Error("Invalid local runner owner");
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const stat = lstatSync(options.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Runner state needs a private directory");
    chmodSync(options.directory, 0o700);
    this.sandbox = options.sandbox || new MultiplayerSandbox();
    if (options.provider) {
      const provider = options.provider, url = new URL(provider.settings.base_url);
      if (!/^[a-z0-9_]{1,64}$/.test(provider.id) || provider.settings.wire_api !== "responses" || !["http:", "https:"].includes(url.protocol) || url.username || url.password || provider.requiresOpenaiAuth !== provider.settings.requires_openai_auth || JSON.stringify(provider).length > 2048) throw new Error("Invalid local model provider");
    }
  }
  private key(binding: RunnerBinding) {
    if (binding.hostId !== this.id || !SESSION.test(binding.runnerId) || (binding.sessionId !== undefined && !SESSION.test(binding.sessionId))) throw new MultiplayerError("This session belongs to another computer", 403);
    if (this.failed) throw new MultiplayerError("The local runner journal needs recovery", 503);
    const record = this.load(binding.runnerId);
    if (record?.sessionId && record.sessionId !== binding.sessionId) throw new MultiplayerError("This runner belongs to another shared chat", 403);
    return binding.runnerId;
  }
  private file(id: string) { return join(this.options.directory, `${id}.json`); }
  private snapshotFile(id: string, move: string) { if (!UUID.test(move)) throw new MultiplayerError("Invalid checkpoint move"); return join(this.options.directory, `${id}-${move}.checkpoint.json`); }
  private readJSON(file: string, limit = 65536) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) || stat.size > limit) throw new Error("Invalid private runner record");
    return JSON.parse(readFileSync(file, "utf8"));
  }
  private load(id: string): Record | undefined {
    if (!existsSync(this.file(id))) return;
    const record = this.readJSON(this.file(id)) as Record;
    if (record.sessionId !== undefined && !SESSION.test(record.sessionId)) throw new Error("Invalid shared chat identity");
    if (record.permissions !== undefined && record.permissions !== "openui_shared") throw new Error("Invalid saved runner permissions");
    if (record.version !== 1 || record.hostId !== this.id || record.ownerId !== this.userId || record.runnerId !== id || !["adopted", "received"].includes(record.role) || !PHASES.includes(record.phase) || !Number.isSafeInteger(record.generation) || record.generation < 0 || !Array.isArray(record.cancelled) || record.cancelled.length > 256 || record.cancelled.some(value => !UUID.test(value)) || (record.nativeId !== undefined && !UUID.test(record.nativeId)) || (record.containerId !== undefined && !/^[a-f0-9]{64}$/.test(record.containerId)) || (record.creationMove !== undefined && !UUID.test(record.creationMove)) || (record.captureMove !== undefined && !UUID.test(record.captureMove))) throw new Error("Runner record does not match this computer");
    if (["staged", "activating", "active", "capturing", "frozen"].includes(record.phase) && (!record.containerId || !record.nativeId || !record.path || !record.cwd)) throw new Error("Runner binding is incomplete");
    return record;
  }
  private write(file: string, value: unknown) {
    if (this.failed) throw new MultiplayerError("The local runner journal needs recovery", 503);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      const fd = openSync(temporary, "wx", 0o600);
      try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, file);
      const directory = openSync(dirname(file), "r"); try { fsyncSync(directory); } finally { closeSync(directory); }
    } catch {
      this.failed = true; try { unlinkSync(temporary); } catch {}
      throw new MultiplayerError("Could not save local runner state; no new agent will start", 503);
    }
  }
  private save(record: Record) { this.write(this.file(record.runnerId), record); return record; }
  private serial<T>(binding: RunnerBinding, action: (id: string) => Promise<T>): Promise<T> {
    const id = this.key(binding), previous = this.tails.get(id) || Promise.resolve();
    const work = previous.catch(() => {}).then(() => { this.key(binding); return action(id); });
    this.tails.set(id, work); void work.finally(() => { if (this.tails.get(id) === work) this.tails.delete(id); }).catch(() => {});
    return work;
  }
  private async info(record: Record, running = true) {
    if (record.role === "received") await this.options.validateWorkspace?.(record.runnerId);
    const info = await this.sandbox.inspectRunner(record.runnerId);
    if (!info || info.Id !== record.containerId || (running && (!info.State.Running || info.State.Paused))) throw new MultiplayerError("Reconnect this exact isolated runner", 503);
    return info;
  }
  private async command(record: Record, args: string[], input?: string) {
    if (!record.containerId) throw new MultiplayerError("Runner identity is missing", 503);
    await this.info(record);
    return new Promise<string>((resolve, reject) => {
      const child = execFile(DOCKER, ["exec", "-i", "--user=1000:1000", "--env=HOME=/home/node", record.containerId!, ...args], { timeout: 30000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout, stderr) => error ? reject(new MultiplayerError(stderr.trim().slice(0, 250) || "The isolated runner did not confirm this action", 503)) : resolve(stdout));
      child.stdin?.on("error", () => {}); child.stdin?.end(input || "");
    });
  }
  private async service(record: Record, action: string, data: object = {}) {
    if (record.role === "received" && record.permissions !== "openui_shared") throw new MultiplayerError("This older runner needs the protected shared-session setup before continuing", 409);
    if (action !== "status") {
      const status = await this.service(record, "status");
      if (status?.state !== "active" || status.permissions !== "openui_shared" || status.nativeId !== record.nativeId || status.generation !== record.generation) throw new MultiplayerError("The protected native runner is not ready", 409);
    }
    const reply = JSON.parse(await this.command(record, ["node", "/opt/openui/codex-runner.cjs", "request"], JSON.stringify({ ...data, action, nativeId: record.nativeId, generation: record.generation })));
    if (reply.error) throw new MultiplayerError(String(reply.error), 409);
    if (action === "status" && reply.result?.state === "active" && reply.result.permissions !== "openui_shared") throw new MultiplayerError("This older runner needs the protected shared-session setup before continuing", 409);
    return reply.result;
  }
  private cli(action: string[]) {
    const provider = this.options.provider;
    const args = ["codex", "-c", `model_provider=${JSON.stringify(provider?.id || "openai")}`];
    if (this.options.preferences?.model) args.push("-c", `model=${JSON.stringify(this.options.preferences.model)}`);
    if (provider) for (const key of ["name", "base_url", "wire_api", "requires_openai_auth"] as const) args.push("-c", `model_providers.${provider.id}.${key}=${JSON.stringify(provider.settings[key])}`);
    return [...args, ...action];
  }
  private async adopt(id: string) {
    const existing = this.load(id); if (existing) return existing;
    const info = await this.sandbox.inspectRunner(id);
    if (!info || !info.State.Running || info.State.Paused) throw new MultiplayerError("Open this isolated Codex session first", 409);
    const native = await this.sandbox.codexThread(id, info.Id);
    return this.save({ version: 1, hostId: this.id, ownerId: this.userId, runnerId: id, role: "adopted", phase: "active", generation: 1, containerId: info.Id, nativeId: native.nativeId, path: native.path, cwd: native.cwd, cancelled: [] });
  }
  checkpoint(binding: RunnerBinding, moveId: string) {
    return this.serial(binding, async id => {
      if (!UUID.test(moveId)) throw new MultiplayerError("Invalid session move");
      let record = await this.adopt(id);
      if (record.cancelled.includes(moveId) || !["active", "capturing", "frozen"].includes(record.phase) || (record.phase !== "active" && record.captureMove !== moveId)) throw new MultiplayerError("This move is no longer allowed to capture the runner", 409);
      if (record.cancelled.length >= 256) throw new MultiplayerError("This runner's move history is full", 409);
      if (record.phase === "active") {
        await this.info(record);
        if (record.role === "received") await this.service(record, "idle");
        record = this.save({ ...record, phase: "capturing", captureMove: moveId });
      }
      const info = await this.info(record, false);
      if (!info.State.Running) throw new MultiplayerError("The source runner stopped before capture", 409);
      if (!info.State.Paused) await exec(DOCKER, ["pause", record.containerId!], { timeout: 20000, maxBuffer: 4096 });
      const snapshot = this.snapshotFile(id, moveId);
      const checkpoint = existsSync(snapshot) ? readCodexCheckpoint(this.readJSON(snapshot, 46 * 1024 * 1024)).checkpoint : await this.sandbox.frozenCodexCheckpoint(id, record.nativeId!, record.path!, record.containerId!);
      if (checkpoint.nativeId !== record.nativeId) throw new MultiplayerError("Saved native identity changed", 409);
      if (!existsSync(snapshot)) this.write(snapshot, checkpoint);
      this.save({ ...record, phase: "frozen" });
      return checkpoint;
    });
  }
  stage(binding: RunnerBinding, value: CodexCheckpoint, moveId: string) {
    return this.serial(binding, async id => {
      const checkpoint = readCodexCheckpoint(value).checkpoint;
      if (!UUID.test(moveId) || id !== `mp-${moveId}`) throw new MultiplayerError("Invalid receiving runner");
      let record = this.load(id);
      if (record && (record.creationMove !== moveId || record.checkpointHash !== checkpoint.sha256 || !["creating", "staged"].includes(record.phase))) throw new MultiplayerError("This destination belongs to a different or completed move", 409);
      if (!record) record = this.save({ version: 1, hostId: this.id, ownerId: this.userId, runnerId: id, sessionId: binding.sessionId, role: "received", phase: "creating", generation: 0, creationMove: moveId, checkpointHash: checkpoint.sha256, nativeId: checkpoint.nativeId, cancelled: [] });
      let info = await this.sandbox.inspectRunner(id);
      if (!info && record.containerId) throw new MultiplayerError("The receiving runner stopped; start a new move instead of recreating it", 409);
      if (!info) {
        const preferences = this.options.preferences || { theme: "light", fontSize: 14, instructions: "Use the selected shared project.", model: "" };
        if (this.options.createWorkspace) await this.options.createWorkspace(binding, checkpoint, preferences);
        else await this.sandbox.create(id, preferences);
        info = await this.sandbox.inspectRunner(id);
      }
      if (!info || (record.containerId && info.Id !== record.containerId)) throw new MultiplayerError("The receiving runner changed", 409);
      record = this.save({ ...record, containerId: info.Id });
      await this.info(record);
      try { await this.command(record, ["node", "-e", "require('/opt/openui/session-tools.cjs');require('fs').accessSync('/opt/openui/session-mcp.cjs');"]); }
      catch { throw new MultiplayerError("Update this computer's multiplayer image before moving the chat", 409); }
      if (record.phase === "staged" && record.permissions === "openui_shared") { await this.sandbox.stageCodexCheckpoint(id, checkpoint, { retrySame: true, containerId: info.Id }); return; }
      const project = await this.options.prepareWorkspace(id, checkpoint);
      if (!project || !/^\/workspace(?:\/[^\x00-\x1f]*)?$/.test(project.cwd) || project.cwd.split("/").includes("..")) throw new MultiplayerError("Choose a project inside the receiving runner");
      await this.command(record, ["node", "-e", "const fs=require('fs'),p=fs.realpathSync(process.argv[1]);if(p!=='/workspace'&&!p.startsWith('/workspace/'))throw Error('Project outside runner');if(!fs.statSync(p).isDirectory())throw Error('Project is not a folder');", project.cwd]);
      // Read-only native config validation catches unsupported/reserved provider
      // settings before the coordinator retires the source. It starts no agent.
      try { await this.command(record, this.cli(["features", "list"])); }
      catch { throw new MultiplayerError("Check this computer's Codex settings before moving the session", 409); }
      try { await this.command(record, ["node", "/opt/openui/codex-permissions.cjs", "check", project.cwd]); }
      catch { throw new MultiplayerError("This computer could not protect the shared session's login and control files", 409); }
      if (!this.options.provider || this.options.provider.requiresOpenaiAuth) {
        try { await this.command(record, this.cli(["login", "status"])); }
        catch { throw new MultiplayerError("Sign into Codex for this receiving workspace before moving the session", 409); }
      }
      const staged = await this.sandbox.stageCodexCheckpoint(id, checkpoint, { retrySame: true, containerId: info.Id });
      this.save({ ...record, phase: "staged", path: staged.path, cwd: project.cwd, permissions: "openui_shared" });
    });
  }
  activate(binding: RunnerBinding, value: CodexCheckpoint, generation: number, moveId: string) {
    return this.serial(binding, async id => {
      const checkpoint = readCodexCheckpoint(value).checkpoint;
      let record = this.load(id);
      if (record?.permissions !== "openui_shared") throw new MultiplayerError("Check this receiver's protected setup before activating it", 409);
      if (!record || record.creationMove !== moveId || record.checkpointHash !== checkpoint.sha256 || record.nativeId !== checkpoint.nativeId || !["staged", "activating", "active"].includes(record.phase) || !Number.isSafeInteger(generation) || generation < 2 || (record.generation !== 0 && record.generation !== generation)) throw new MultiplayerError("This receiving generation is no longer allowed to start", 409);
      if (record.phase === "active") { if ((await this.service(record, "status")).state !== "active") throw new MultiplayerError("The receiving Codex needs recovery", 503); return; }
      const config = { sessionId: record.sessionId, nativeId: record.nativeId, path: record.path, cwd: record.cwd, generation, provider: this.options.provider, model: this.options.preferences?.model || undefined };
      record = this.save({ ...record, phase: "activating", generation });
      await this.command(record, ["node", "-e", "const fs=require('fs'),path='/home/node/.openui-codex-runner.json';let raw='';process.stdin.on('data',b=>{raw+=b;if(raw.length>4096)process.exit(1)});process.stdin.on('end',()=>{if(fs.existsSync(path)){if(fs.lstatSync(path).isSymbolicLink()||fs.readFileSync(path,'utf8')!==raw)throw Error('Native binding changed');return;}fs.writeFileSync(path,raw,{flag:'wx',mode:384});});"], JSON.stringify(config));
      await exec(DOCKER, ["exec", "-d", "--user=1000:1000", record.containerId!, "node", "/opt/openui/codex-runner.cjs", "serve"], { timeout: 20000, maxBuffer: 4096 });
      const deadline = Date.now() + 25000;
      let last = "Waiting for native Codex";
      while (Date.now() < deadline) {
        try {
          const status = await this.service(record, "status");
          if (status.state === "active" && status.nativeId === record.nativeId && status.generation === generation) { this.save({ ...record, phase: "active" }); this.watchTools(id); return; }
          if (status.state === "stopped") throw new Error(status.error || "Native Codex stopped");
        } catch (error) { last = (error as Error).message; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new MultiplayerError(last, 503);
    });
  }
  restore(binding: RunnerBinding, moveId: string) {
    return this.serial(binding, async id => {
      const record = this.load(id);
      if (!record) return; // Capture failed before adopting or touching the source.
      if (record.cancelled.includes(moveId)) return;
      if (UUID.test(moveId) && record.phase === "active" && record.captureMove !== moveId) {
        // Idle/login preflight can refuse before freeze intent is written. The
        // current runner is untouched; record cancellation without pausing it.
        if (record.cancelled.length >= 256) throw new MultiplayerError("This runner's move history is full", 409);
        this.save({ ...record, cancelled: [...record.cancelled, moveId] }); return;
      }
      if (!UUID.test(moveId) || record.captureMove !== moveId || !["capturing", "frozen", "active"].includes(record.phase)) throw new MultiplayerError("A retired or different runner cannot be restored", 409);
      const info = await this.info(record, false);
      if (!info.State.Running) throw new MultiplayerError("The source is stopped; it cannot be restored by a guess", 503);
      if (info.State.Paused) await exec(DOCKER, ["unpause", record.containerId!], { timeout: 20000, maxBuffer: 4096 });
      this.save({ ...record, phase: "active", cancelled: [...record.cancelled, moveId] });
    });
  }
  private async stop(id: string, moveId: string, discard: boolean) {
    let record = this.load(id);
    if (record?.cancelled.includes(moveId)) return;
    if (record && ["retired", "discarded"].includes(record.phase)) return;
    if (discard && (id !== `mp-${moveId}` || record && (record.creationMove !== moveId || !["creating", "staged", "retiring"].includes(record.phase)))) throw new MultiplayerError("Cannot discard an active or different receiver", 409);
    if (!discard && UUID.test(moveId) && record && moveId !== record.captureMove && moveId !== record.creationMove) throw new MultiplayerError("This stop belongs to another move", 409);
    const info = await this.sandbox.inspectRunner(id);
    if (record?.containerId && info && info.Id !== record.containerId) throw new MultiplayerError("Runner identity changed", 409);
    record ||= { version: 1, hostId: this.id, ownerId: this.userId, runnerId: id, role: discard ? "received" : "adopted", phase: "retiring", generation: 0, creationMove: discard ? moveId : undefined, cancelled: [] };
    record = this.save({ ...record, phase: "retiring", containerId: record.containerId || info?.Id });
    if (record.containerId) await this.sandbox.retireRunner(id, record.containerId);
    this.save({ ...record, phase: discard ? "discarded" : "retired" });
  }
  retire(binding: RunnerBinding, moveId: string) { return this.serial(binding, id => this.stop(id, moveId, false)); }
  discard(binding: RunnerBinding, moveId: string) { return this.serial(binding, id => this.stop(id, moveId, true)); }
  state(binding: RunnerBinding, generation: number): Promise<"active" | "staged" | "stopped" | "unknown"> {
    return this.serial(binding, async id => {
      const record = this.load(id);
      if (!record || ["retired", "discarded"].includes(record.phase)) return "stopped";
      if (record.role === "received" && record.permissions !== "openui_shared") return "unknown";
      if (record.phase === "staged") { try { await this.info(record); return "staged"; } catch { return "unknown"; } }
      if (!["active", "activating"].includes(record.phase) || record.generation !== generation) return "unknown";
      try {
        if (record.role === "adopted") { await this.info(record); return "active"; }
        const status = await this.service(record, "status");
        if (status.nativeId === record.nativeId && status.generation === generation && status.state === "active") {
          if (record.phase === "activating") this.save({ ...record, phase: "active" });
          this.watchTools(id); return "active";
        }
        return "unknown";
      } catch { return "unknown"; }
    });
  }
  private watchTools(id: string) {
    if (!this.options.sessionTool || this.toolWatches.has(id) || this.options.toolsAvailable?.() === false) return;
    this.toolWatches.add(id);
    const tick = async () => {
      let record;
      try { record = this.load(id); }
      catch { this.toolWatches.delete(id); return; }
      if (!record || record.phase !== "active" || record.role !== "received" || !record.sessionId || this.failed || this.options.toolsAvailable?.() === false) { this.toolWatches.delete(id); return; }
      try {
        const calls = await this.service(record, "tool-claim");
        if (!Array.isArray(calls) || calls.length > 8 || Buffer.byteLength(JSON.stringify(calls)) > 32768) throw new Error("Invalid OpenUI tool requests");
        for (const call of calls) {
          if (!call || !UUID.test(call.id) || !UUID.test(call.actorId) || !["openui_send_session", "openui_share", "openui_keep_local", "openui_local_items"].includes(call.name)) throw new Error("Invalid OpenUI tool request");
          let reply;
          try { reply = { ok: true, data: await this.options.sessionTool!({ sessionId: record.sessionId, runnerId: id, generation: record.generation, actorId: call.actorId, name: call.name, args: call.args, expiresAt: call.expiresAt }) }; }
          catch (error) { reply = { ok: false, error: error instanceof MultiplayerError ? error.message : ["openui_keep_local", "openui_local_items"].includes(call.name) ? "OpenUI could not confirm this local copy. Check local items before retrying." : "OpenUI could not confirm sharing. Check the Share panel before retrying." }; }
          // A claimed action is never repeated after an ambiguous connection.
          await this.service(record, "tool-finish", { id: call.id, reply });
        }
      } catch { /* A missing reply expires in the native tool; never replay it. */ }
      const timer = setTimeout(tick, 1000); timer.unref();
    };
    void tick();
  }
  prompt(binding: RunnerBinding, text: string, attachments: string[], generation: number, actorId?: string) {
    return this.serial(binding, async id => {
      const record = this.load(id);
      if (!record || record.phase !== "active" || record.generation !== generation) throw new MultiplayerError("This prompt belongs to an old or inactive runner", 409);
      if (record.role === "adopted") { await this.info(record); return this.sandbox.prompt(id, "codex", text, attachments); }
      this.watchTools(id);
      await this.service(record, "prompt", { requestId: randomUUID(), text, attachments, actorId });
    });
  }
  async messages(binding: RunnerBinding) {
    const id = this.key(binding), record = this.load(id);
    if (!record || record.phase !== "active") throw new MultiplayerError("The native chat is not connected yet", 409);
    if (record.role === "adopted") return this.sandbox.messages(id, "codex");
    const result = await this.service(record, "transcript"), parsed = parseCodexConversation(result.raw);
    const messages = parsed.messages.map(message => {
      if (message.role !== "user" || !message.text?.includes(IMAGE_PROMPT_LABEL)) return message;
      const at = message.text.lastIndexOf(IMAGE_PROMPT_LABEL), paths = message.text.slice(at + IMAGE_PROMPT_LABEL.length).split("\n");
      const attachments = paths.filter(path => /^\/workspace\/\.openui-images\/[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(path)).map((path, index) => ({ id: path.split("/").at(-1)!, name: `Image ${index + 1}`, filePath: "", url: "" }));
      return attachments.length ? { ...message, text: message.text.slice(0, at), attachments } : message;
    });
    return { available: true, state: "ready", messages, working: result.working, ...goalFields(result.goalSnapshot, parsed.goal) };
  }
  pause(binding: RunnerBinding, paused: boolean, generation: number) {
    return this.serial(binding, async id => {
      const record = this.load(id);
      if (!record || record.phase !== "active" || record.generation !== generation) throw new MultiplayerError("This runner cannot change pause state", 409);
      const info = await this.info(record, false);
      if (!info.State.Running) throw new MultiplayerError("The runner stopped", 409);
      if (!!info.State.Paused !== paused) await exec(DOCKER, [paused ? "pause" : "unpause", record.containerId!], { timeout: 20000, maxBuffer: 4096 });
    });
  }
  upload(binding: RunnerBinding, body: FormData) {
    return this.serial(binding, async id => { const record = this.load(id); if (!record || record.phase !== "active") throw new MultiplayerError("Runner is not active", 409); await this.info(record); return this.sandbox.upload(id, body); });
  }
  async image(binding: RunnerBinding, imageId: string) {
    const id = this.key(binding), record = this.load(id);
    if (!record || record.phase !== "active" || !/^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/.test(imageId)) throw new MultiplayerError("Image not found", 404);
    await this.info(record);
    const { stdout } = await exec(DOCKER, ["exec", "--user=1000:1000", record.containerId!, "node", "-e", "const fs=require('fs'),p=process.argv[1],s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.size>20971520||fs.realpathSync(p)!==p)throw Error('Invalid scoped image');process.stdout.write(fs.readFileSync(p));", `/workspace/.openui-images/${imageId}`], { encoding: "buffer", timeout: 20000, maxBuffer: IMAGE_MAX_BYTES + 4096 });
    const type = imageType(stdout); if (!type) throw new MultiplayerError("Image not found", 404);
    return new Response(new Uint8Array(stdout), { headers: { "Content-Type": type } });
  }
}
