import { existsSync, lstatSync, readFileSync, readdirSync } from "fs";
import { join } from "path";
import { LocalCodexCapture } from "./localCodexCapture";
import { localChatBlocked } from "./localChatFence";
import { MultiplayerError, type MultiplayerStore, type SessionGrant } from "./multiplayerStore";
import type { LocalChatBridge } from "./localSessionChat";
import type { RunnerBinding, SessionRunnerHost } from "./sessionRunnerCoordinator";
import type { CodexCheckpoint } from "./codexCheckpoint";

const SESSION = /^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const LOCAL_SOURCE_HOST = "local-source";
export type LocalSourceAccess = {
  terminal: (localId: string) => { pid: number } | undefined;
  drain: (localId: string) => Promise<void>;
};

/** Read only this desktop's private source journals before local input opens. */
export function restoreLocalSourceFences(directory: string) {
  return savedCaptures(directory, { terminal: () => undefined, drain: async () => {} });
}
function savedCaptures(directory: string, access: LocalSourceAccess) {
  const captures = new Map<string, LocalCodexCapture>();
  if (!existsSync(directory)) return captures;
  const root = lstatSync(directory);
  if (!root.isDirectory() || root.isSymbolicLink()) throw new Error("Invalid local source directory");
  for (const session of readdirSync(directory, { withFileTypes: true })) {
    if (!SESSION.test(session.name)) continue;
    if (!session.isDirectory() || session.isSymbolicLink()) throw new Error("Invalid local source session");
    const parent = join(directory, session.name);
    for (const move of readdirSync(parent, { withFileTypes: true })) {
      if (!UUID.test(move.name)) continue;
      if (!move.isDirectory() || move.isSymbolicLink()) throw new Error("Invalid local source move");
      const path = join(parent, move.name), file = join(path, "source.json");
      if (!existsSync(file)) continue;
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 128 * 1024 || stat.mode & 0o077) throw new Error("Invalid private source journal");
      const record = JSON.parse(readFileSync(file, "utf8"));
      const capture = new LocalCodexCapture({ directory: path, sessionId: record.sessionId, moveId: move.name, terminal: () => access.terminal(record.sessionId), drain: () => access.drain(record.sessionId) });
      captures.set(`${session.name}/${move.name}`, capture);
    }
  }
  return captures;
}

/** Source-only adapter. The grant resolves the local ID; no caller supplies a
 * PID, history path, receiving folder, command or credentials. */
export class LocalCodexSourceHost implements SessionRunnerHost {
  readonly id: string;
  readonly receiving = false;
  readonly localSource = true;
  readonly name: string;
  readonly userId: string;
  private readonly directory: string;
  private readonly captures: Map<string, LocalCodexCapture>;
  private readonly resolveSource: (id: string) => Pick<SessionGrant, "userId" | "agent" | "sourceSessionId" | "localSessionId"> | undefined;
  constructor(private readonly options: { userId: string; name: string; chat: LocalChatBridge; access: LocalSourceAccess } & ({ store: MultiplayerStore } | { id: string; directory: string; source: LocalCodexSourceHost["resolveSource"] })) {
    this.userId = options.userId; this.name = options.name;
    this.id = "store" in options ? LOCAL_SOURCE_HOST : options.id;
    this.directory = "store" in options ? join(options.store.directory, "local-sources") : options.directory;
    this.resolveSource = "store" in options ? id => options.store.state.grants[id] : options.source;
    this.captures = savedCaptures(this.directory, options.access);
  }
  available() { return process.platform === "darwin"; }
  private source(binding: RunnerBinding) {
    const id = binding.sessionId || binding.runnerId, grant = this.resolveSource(id);
    if (binding.hostId !== this.id || !SESSION.test(id) || binding.runnerId !== id || !grant || grant.userId !== this.userId || !["codex", "claude"].includes(grant.agent)) throw new MultiplayerError("This local chat belongs to another source", 403);
    const localId = grant.sourceSessionId || grant.localSessionId;
    if (!localId || !/^[A-Za-z0-9_-]{1,160}$/.test(localId)) throw new MultiplayerError("The original local chat is missing", 409);
    return { id, localId, agent: grant.agent };
  }
  private capture(binding: RunnerBinding, moveId: string) {
    const source = this.source(binding);
    if (source.agent !== "codex") throw new MultiplayerError("Moving an original Claude chat is not supported yet", 409);
    if (!UUID.test(moveId)) throw new MultiplayerError("Invalid local session move");
    const key = `${source.id}/${moveId}`;
    let capture = this.captures.get(key);
    if (capture && capture.sessionId !== source.localId) throw new MultiplayerError("This source journal belongs to another local chat", 409);
    if (!capture) {
      capture = new LocalCodexCapture({ directory: join(this.directory, source.id, moveId), sessionId: source.localId, moveId, terminal: () => this.options.access.terminal(source.localId), drain: () => this.options.access.drain(source.localId) });
      this.captures.set(key, capture);
    }
    return capture;
  }
  async checkpoint(binding: RunnerBinding, moveId: string) {
    try { return await this.capture(binding, moveId).checkpoint(); }
    catch (error) { throw new MultiplayerError((error as Error).message, 409); }
  }
  retire(binding: RunnerBinding, moveId: string) { return this.capture(binding, moveId).retire(); }
  restore(binding: RunnerBinding, moveId: string) { return this.capture(binding, moveId).restore(); }
  private unsupported(): never { throw new MultiplayerError("A retired local terminal cannot receive a shared agent", 409); }
  async stage(_binding: RunnerBinding, _checkpoint: CodexCheckpoint, _moveId: string) { this.unsupported(); }
  async activate(_binding: RunnerBinding, _checkpoint: CodexCheckpoint, _generation: number, _moveId: string) { this.unsupported(); }
  async discard(_binding: RunnerBinding, _moveId: string) { this.unsupported(); }
  async state(binding: RunnerBinding): Promise<"active" | "unknown"> {
    const { localId } = this.source(binding);
    return this.options.access.terminal(localId) && !localChatBlocked(localId) ? "active" : "unknown";
  }
  messages(binding: RunnerBinding) { return this.options.chat.messages(this.source(binding).localId); }
  prompt(binding: RunnerBinding, text: string, attachments: string[]) { return this.options.chat.prompt(this.source(binding).localId, text, attachments); }
  async pause(_binding: RunnerBinding, _paused: boolean, _generation: number) { throw new MultiplayerError("Finish this local chat's handoff first", 409); }
  image(binding: RunnerBinding, id: string) { return this.options.chat.image(this.source(binding).localId, id); }
  upload(binding: RunnerBinding, body: FormData) { return this.options.chat.upload(this.source(binding).localId, body); }
}
