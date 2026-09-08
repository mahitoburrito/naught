import { randomUUID } from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { MultiplayerSandbox, sandboxNames } from "./multiplayerSandbox";
import { MultiplayerError } from "./multiplayerStore";

const SESSION = /^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const CONTAINER = /^[a-f0-9]{64}$/;
const exec = promisify(execFile), DOCKER = process.env.OPENUI_DOCKER || "docker";
type Runner = { runnerId: string; containerId: string };
type Login = { phase: "stopping-login" | "ready" | "transferring" | "owned"; current: Runner; target?: Runner };
type Journal = { version: 1; origin: string; userId: string; hostId: string; chats: Record<string, Login>; runners: Record<string, string> };
const validRunner = (value: Runner) => !!value && SESSION.test(value.runnerId) && CONTAINER.test(value.containerId);

/** A native managed login has one live consumer. This journal moves ONLY the
 * latest auth.json between this local chat's positively stopped runners.
 * It never seeds from the desktop's main login or another chat/account. */
export class LocalCodexLogins {
  private readonly sandbox: MultiplayerSandbox;
  private readonly file: string;
  private readonly tails = new Map<string, Promise<unknown>>();
  private data: Journal;
  private failed = false;
  constructor(private readonly options: { directory: string; origin: string; userId: string; hostId: string; sandbox?: MultiplayerSandbox }) {
    const url = new URL(options.origin);
    if (url.origin !== options.origin || !["https:", "http:"].includes(url.protocol) || !UUID.test(options.userId) || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(options.hostId)) throw new Error("Invalid local login owner");
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const directory = lstatSync(options.directory);
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error("Logins need a private state directory");
    chmodSync(options.directory, 0o700);
    this.sandbox = options.sandbox || new MultiplayerSandbox();
    this.file = join(options.directory, "local-logins.json");
    this.data = { version: 1, origin: options.origin, userId: options.userId, hostId: options.hostId, chats: {}, runners: {} };
    if (existsSync(this.file)) {
      const stat = lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 256 * 1024) throw new Error("Invalid local login journal");
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as Journal;
      if (saved.version !== 1 || saved.origin !== options.origin || saved.userId !== options.userId || saved.hostId !== options.hostId || !saved.chats || typeof saved.chats !== "object" || Array.isArray(saved.chats) || Object.keys(saved.chats).length > 100 || !saved.runners || typeof saved.runners !== "object" || Array.isArray(saved.runners) || Object.keys(saved.runners).length > 1000 || Object.entries(saved.runners).some(([runner, session]) => !SESSION.test(runner) || !SESSION.test(session))) throw new Error("Local logins belong to another account");
      for (const [id, login] of Object.entries(saved.chats)) {
        if (!SESSION.test(id) || !login || !["stopping-login", "ready", "transferring", "owned"].includes(login.phase) || !validRunner(login.current) || (login.phase === "transferring" ? !validRunner(login.target!) || login.target!.runnerId === login.current.runnerId : login.target !== undefined)) throw new Error("Invalid saved login ownership");
        if ([login.current, login.target].some(runner => runner && saved.runners[runner.runnerId] !== id)) throw new Error("Login belongs to another shared chat");
      }
      this.data = saved; chmodSync(this.file, 0o600);
    }
  }
  private save(sessionId: string, login: Login) {
    if (this.failed) throw new MultiplayerError("The local login journal needs recovery", 503);
    const runners = { ...this.data.runners };
    for (const runner of [login.current, login.target]) if (runner) { this.claimable(sessionId, runner.runnerId); runners[runner.runnerId] = sessionId; }
    const next = { ...this.data, chats: { ...this.data.chats, [sessionId]: login }, runners }, temporary = `${this.file}.${randomUUID()}.tmp`;
    if (Object.keys(next.chats).length > 100 || Object.keys(runners).length > 1000) throw new MultiplayerError("The saved local login list is full", 409);
    try {
      writeFileSync(temporary, JSON.stringify(next), { flag: "wx", mode: 0o600 });
      const fd = openSync(temporary, "r"); try { fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.file);
      const directory = openSync(this.options.directory, "r"); try { fsyncSync(directory); } finally { closeSync(directory); }
      this.data = next;
    } catch (error) { this.failed = true; throw error; }
    finally { try { unlinkSync(temporary); } catch { /* Renamed or not created. */ } }
  }
  private serial<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    if (!SESSION.test(sessionId)) throw new MultiplayerError("Choose a shared chat");
    const pending = (this.tails.get(sessionId) || Promise.resolve()).catch(() => {}).then(() => {
      if (this.failed) throw new MultiplayerError("The local login journal needs recovery", 503);
      return work();
    });
    this.tails.set(sessionId, pending);
    void pending.finally(() => { if (this.tails.get(sessionId) === pending) this.tails.delete(sessionId); }).catch(() => {});
    return pending;
  }
  has(sessionId: string) { return SESSION.test(sessionId) && !!this.data.chats[sessionId]; }
  /** Finish durable stop intent after a desktop crash. This never completes an
   * unverified login: only remember() writes stopping-login after native success. */
  async recoverPendingLogin(sessionId: string, runnerId: string) {
    const login = this.data.chats[sessionId];
    if (login?.phase === "stopping-login" && login.current.runnerId === runnerId) await this.remember(sessionId, login.current);
  }
  retains(sessionId: string, runnerId: string) { const value = this.data.chats[sessionId]; return !!value && [value.current, value.target].some(runner => runner?.runnerId === runnerId); }
  private claimable(sessionId: string, runnerId: string) {
    if (this.data.runners[runnerId] && this.data.runners[runnerId] !== sessionId) throw new MultiplayerError("This login belongs to another local chat", 403);
  }
  private async stopped(runner: Runner) {
    // inspectRunner requires a successful Docker list. Unknown is never absent.
    if (await this.sandbox.inspectRunner(runner.runnerId)) throw new MultiplayerError("Stop this chat's previous local runner before reusing its login", 409);
    // Checking the immutable container ID also catches an externally renamed
    // container that still has the live credential mounted.
    const { stdout } = await exec(DOCKER, ["container", "ls", "-a", "--no-trunc", "--filter", `id=${runner.containerId}`, "--format", "{{.ID}}"], { timeout: 20000, maxBuffer: 4096 });
    if (stdout.trim()) throw new MultiplayerError("The previous local login is still in use", 409);
  }
  /** Called only after native account/login completion in a login-only
   * container. Save stop intent before removing that exact container. */
  remember(sessionId: string, runner: Runner) {
    return this.serial(sessionId, async () => {
      if (!validRunner(runner)) throw new MultiplayerError("Invalid local sign-in");
      this.claimable(sessionId, runner.runnerId);
      const old = this.data.chats[sessionId];
      if (old?.phase === "owned" && old.current.runnerId === runner.runnerId) throw new MultiplayerError("This runner already owns the chat's login", 409);
      if (old && old.current.runnerId !== runner.runnerId) {
        if (old.target) await this.stopped(old.target);
        await this.stopped(old.current);
      }
      const info = await this.sandbox.inspectRunner(runner.runnerId);
      if (info && info.Id !== runner.containerId) throw new MultiplayerError("The sign-in container changed", 409);
      if (!info && !(old?.phase === "stopping-login" && old.current.runnerId === runner.runnerId && old.current.containerId === runner.containerId)) {
        if (old?.phase === "ready" && old.current.runnerId === runner.runnerId && old.current.containerId === runner.containerId) return;
        throw new MultiplayerError("Reconnect this exact native sign-in", 409);
      }
      this.save(sessionId, { phase: "stopping-login", current: { ...runner } });
      await this.sandbox.retireRunner(runner.runnerId, runner.containerId);
      await this.stopped(runner);
      await this.sandbox.remove(runner.runnerId, { keepHome: true });
      this.save(sessionId, { phase: "ready", current: { ...runner } });
    });
  }
  /** Trusted local adapter callback after the fresh target container exists.
   * No credential bytes are returned, logged or sent to the gateway. */
  prepare(sessionId: string, runnerId: string) {
    return this.serial(sessionId, async () => {
      if (!SESSION.test(runnerId)) throw new MultiplayerError("Invalid receiving runner");
      this.claimable(sessionId, runnerId);
      let login = this.data.chats[sessionId];
      if (!login || login.phase === "stopping-login") throw new MultiplayerError("Sign into Codex for this local chat first", 409);
      const info = await this.sandbox.inspectRunner(runnerId);
      if (!info || !info.State.Running || info.State.Paused) throw new MultiplayerError("Reconnect the receiving runner", 409);
      const target = { runnerId, containerId: info.Id };
      if (login.phase === "owned" && login.current.runnerId === runnerId) {
        if (login.current.containerId !== info.Id) throw new MultiplayerError("The local login owner changed", 409);
        return; // Never overwrite this runner's refreshed auth file.
      }
      if (login.phase === "transferring" && (login.target!.runnerId !== runnerId || login.target!.containerId !== info.Id)) {
        await this.stopped(login.target!);
        // A transfer that never committed could not activate an agent. Its
        // original, stopped source remains the authoritative credential.
        login = { phase: "ready", current: login.current };
      }
      await this.stopped(login.current);
      this.save(sessionId, { phase: "transferring", current: login.current, target });
      await this.copy(login.current.runnerId, target);
      this.save(sessionId, { phase: "owned", current: target });
    });
  }
  private async copy(sourceId: string, target: Runner) {
    let bytes: Buffer | undefined;
    try {
      const volume = sandboxNames(sourceId).home;
      // Refuse a missing volume before Docker run, which could otherwise create
      // an empty one under the same name and hide the loss of the saved login.
      await exec(DOCKER, ["volume", "inspect", volume], { timeout: 20000, maxBuffer: 8192 });
      const exported = await exec(DOCKER, ["run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--user=1000:1000", "--mount", `type=volume,source=${volume},target=/saved,readonly`, "--entrypoint=node", "openui-multiplayer:1", "-e", "const fs=require('fs');for(const p of ['/saved/.codex','/saved/.codex/auth.json']){const s=fs.lstatSync(p);if(s.isSymbolicLink())throw Error('Redirected login')}const p='/saved/.codex/auth.json',s=fs.lstatSync(p);if(!s.isFile()||s.nlink!==1||s.size<2||s.size>65536)throw Error('Invalid login');const b=fs.readFileSync(p);JSON.parse(b.toString());process.stdout.write(b);"], { encoding: "buffer", timeout: 20000, maxBuffer: 65536 });
      bytes = exported.stdout;
      const value = JSON.parse(bytes.toString());
      if (!value || typeof value !== "object" || Array.isArray(value) || !(typeof value.OPENAI_API_KEY === "string" && value.OPENAI_API_KEY || value.tokens && typeof value.tokens.access_token === "string" && typeof value.tokens.refresh_token === "string")) throw new Error("Missing native login");
      await new Promise<void>((resolve, reject) => {
        const child = execFile(DOCKER, ["exec", "-i", "--user=1000:1000", target.containerId, "node", "-e", "const fs=require('fs'),root='/home/node/.codex',path=root+'/auth.json';fs.mkdirSync(root,{recursive:true,mode:448});if(fs.realpathSync(root)!==root||fs.lstatSync(root).isSymbolicLink())throw Error('Redirected login');const chunks=[];let size=0;process.stdin.on('data',b=>{size+=b.length;if(size>65536)process.exit(1);chunks.push(b)});process.stdin.on('end',()=>{const bytes=Buffer.concat(chunks);if(fs.existsSync(path)){const s=fs.lstatSync(path);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size!==bytes.length||!fs.readFileSync(path).equals(bytes))throw Error('Existing login differs');return}const fd=fs.openSync(path,'wx',384);try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd)}finally{fs.closeSync(fd)}});"], { timeout: 20000, maxBuffer: 4096 }, error => error ? reject(new Error("Login copy was not confirmed")) : resolve());
        child.stdin?.on("error", () => {}); child.stdin?.end(bytes);
      });
    } catch {
      // execFile errors can retain stdout containing auth bytes. Never forward
      // the original error or include a credential in an error message.
      throw new MultiplayerError("This local chat needs a fresh Codex sign-in", 409);
    } finally { bytes?.fill(0); }
  }
}
