import { randomUUID } from "crypto";
import { chmodSync, closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "fs";
import { isAbsolute, join } from "path";
import { selectedItemPath } from "./sharedItems";
import { MultiplayerError } from "./multiplayerStore";
import type { RunnerBinding } from "./sessionRunnerCoordinator";

const SESSION = /^mp-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const LOCAL_PROJECT_CWD = "/workspace/project";
export type LocalProject = { path: string; device: string; inode: string };
type Plan = { sessionId: string; project: LocalProject };
type Journal = { version: 1; origin: string; userId: string; hostId: string; selections: Record<string, LocalProject>; runners: Record<string, Plan> };

function validProject(project: LocalProject) {
  return !!project && typeof project.path === "string" && project.path.length <= 4096 && isAbsolute(project.path) && !/[\x00-\x1f\x7f]/.test(project.path) && typeof project.device === "string" && typeof project.inode === "string" && /^\d+$/.test(project.device) && /^\d+$/.test(project.inode);
}
/** Pin the directory itself; replacing it with a new directory or shortcut is
 * a new choice, not permission to silently redirect a running shared agent. */
export function checkLocalProject(project: LocalProject) {
  try {
    if (!validProject(project) || selectedItemPath(project.path, "folder").path !== project.path) throw new Error();
    const stat = lstatSync(project.path, { bigint: true });
    if (stat.dev.toString() !== project.device || stat.ino.toString() !== project.inode) throw new Error();
  } catch { throw new MultiplayerError("The chosen project moved or changed. Choose it again before starting a new local runner.", 409); }
  return project;
}

/** Agent paths refer only to the project chosen on this computer. Never map
 * an arbitrary host path, or follow even an in-project shortcut. */
export function selectedProjectItem(project: LocalProject, path: unknown, kind: unknown) {
  checkLocalProject(project);
  if (typeof path !== "string" || !path || path.length > 2048 || /[\\\x00-\x1f\x7f]/.test(path)) throw new MultiplayerError("Choose a file or folder inside this chat's project");
  const relative = path === LOCAL_PROJECT_CWD ? "." : path.startsWith(LOCAL_PROJECT_CWD + "/") ? path.slice(LOCAL_PROJECT_CWD.length + 1) : path;
  const parts = relative === "." ? [] : relative.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) throw new MultiplayerError("Choose a file or folder inside this chat's project");
  let candidate = project.path;
  try {
    for (const part of parts) {
      candidate = join(candidate, part);
      if (lstatSync(candidate).isSymbolicLink()) throw new Error();
    }
  } catch { throw new MultiplayerError("Choose an existing project item, not a shortcut"); }
  const selected = selectedItemPath(candidate, kind);
  if (selected.path !== candidate) throw new MultiplayerError("Choose a file or folder inside this chat's project");
  return selected;
}

/** Local desktop authority only. No HTTP or runner-wire method can choose a
 * path. One account's directory has one journal owner, like its runner host. */
export class LocalRunnerProjects {
  private data: Journal;
  private failed = false;
  private readonly file: string;
  constructor(private readonly options: { directory: string; origin: string; userId: string; hostId: string }) {
    const url = new URL(options.origin);
    if (url.origin !== options.origin || !["https:", "http:"].includes(url.protocol) || !UUID.test(options.userId) || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(options.hostId)) throw new Error("Invalid local project owner");
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const directory = lstatSync(options.directory);
    if (!directory.isDirectory() || directory.isSymbolicLink()) throw new Error("Projects need a private state directory");
    chmodSync(options.directory, 0o700);
    this.file = join(options.directory, "local-projects.json");
    this.data = { version: 1, origin: options.origin, userId: options.userId, hostId: options.hostId, selections: {}, runners: {} };
    if (existsSync(this.file)) {
      const stat = lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 1024 * 1024) throw new Error("Invalid local project journal");
      const saved = JSON.parse(readFileSync(this.file, "utf8")) as Journal;
      if (saved.version !== 1 || saved.origin !== options.origin || saved.userId !== options.userId || saved.hostId !== options.hostId || !saved.selections || !saved.runners || typeof saved.selections !== "object" || typeof saved.runners !== "object" || Array.isArray(saved.selections) || Array.isArray(saved.runners) || Object.keys(saved.selections).length > 100 || Object.keys(saved.runners).length > 1000) throw new Error("Invalid local project journal or another account");
      if (Object.entries(saved.selections).some(([id, p]) => !SESSION.test(id) || !validProject(p)) || Object.entries(saved.runners).some(([id, plan]) => !SESSION.test(id) || !plan || !SESSION.test(plan.sessionId) || !validProject(plan.project))) throw new Error("Invalid local project binding");
      this.data = saved; chmodSync(this.file, 0o600);
    }
  }
  private save(next: Journal) {
    if (this.failed) throw new MultiplayerError("The local project journal needs recovery", 503);
    const temporary = `${this.file}.${randomUUID()}.tmp`, contents = JSON.stringify(next);
    if (Buffer.byteLength(contents) > 1024 * 1024) throw new MultiplayerError("The saved project list is full", 409);
    try {
      writeFileSync(temporary, contents, { flag: "wx", mode: 0o600 });
      const fd = openSync(temporary, "r"); try { fsyncSync(fd); } finally { closeSync(fd); }
      renameSync(temporary, this.file);
      const directory = openSync(this.options.directory, "r"); try { fsyncSync(directory); } finally { closeSync(directory); }
      this.data = next;
    } catch (error) { this.failed = true; throw error; }
    finally { try { unlinkSync(temporary); } catch { /* Renamed, or not created. */ } }
  }
  /** Call only after this computer's owner chooses a folder in the native UI. */
  selection(sessionId: string): LocalProject | undefined {
    if (this.failed) throw new MultiplayerError("The local project journal needs recovery", 503);
    const value = SESSION.test(sessionId) && this.data.selections[sessionId];
    return value ? { ...checkLocalProject(value) } : undefined;
  }
  /** Call only after this computer's owner chooses a folder in the native UI. */
  choose(sessionId: string, path: string) {
    if (!SESSION.test(sessionId)) throw new MultiplayerError("Choose a shared chat");
    if (!this.data.selections[sessionId] && Object.keys(this.data.selections).length >= 100) throw new MultiplayerError("The saved project list is full", 409);
    const selected = selectedItemPath(path, "folder"), stat = lstatSync(selected.path, { bigint: true });
    const project = checkLocalProject({ path: selected.path, device: stat.dev.toString(), inode: stat.ino.toString() });
    // A new choice affects future runners, never an already staged one.
    this.save({ ...this.data, selections: { ...this.data.selections, [sessionId]: project } });
    return { ...project };
  }
  plan(binding: RunnerBinding): LocalProject {
    if (this.failed) throw new MultiplayerError("The local project journal needs recovery", 503);
    if (binding.hostId !== this.options.hostId || !SESSION.test(binding.runnerId) || !binding.sessionId || !SESSION.test(binding.sessionId)) throw new MultiplayerError("Choose this shared chat's project on this computer first", 409);
    const existing = this.data.runners[binding.runnerId];
    if (existing) {
      if (existing.sessionId !== binding.sessionId) throw new MultiplayerError("This runner belongs to another shared chat", 403);
      return { ...checkLocalProject(existing.project) };
    }
    const project = this.data.selections[binding.sessionId];
    if (!project) throw new MultiplayerError("Choose this shared chat's project on this computer first", 409);
    checkLocalProject(project);
    if (Object.keys(this.data.runners).length >= 1000) throw new MultiplayerError("The saved runner list is full", 409);
    this.save({ ...this.data, runners: { ...this.data.runners, [binding.runnerId]: { sessionId: binding.sessionId, project: { ...project } } } });
    return { ...project };
  }
  validate(runnerId: string): LocalProject {
    if (this.failed) throw new MultiplayerError("The local project journal needs recovery", 503);
    const plan = SESSION.test(runnerId) && this.data.runners[runnerId];
    if (!plan) throw new MultiplayerError("Choose this shared chat's project on this computer first", 409);
    return { ...checkLocalProject(plan.project) };
  }
  sessionForRunner(runnerId: string) {
    this.validate(runnerId);
    return this.data.runners[runnerId].sessionId;
  }
}
