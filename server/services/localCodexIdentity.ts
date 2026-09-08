import { execFile } from "child_process";
import { promisify } from "util";
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync } from "fs";
import { basename, dirname, join } from "path";

const exec = promisify(execFile);
const UUID = "[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}";
const ROLLOUT = new RegExp(`^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-(${UUID})\\.jsonl$`);
const PREFIX_LIMIT = 1024 * 1024;
export type LocalProcess = { pid: number; parent: number; started: string; state?: string };
export type LocalOpenFile = { pid: number; command: string; fd: string; type: string; inode: string; path: string };
export type LocalCodexIdentity = { nativeId: string; path: string; writer: LocalProcess; device: number; inode: number };
export interface LocalProcessInspector {
  processes(): Promise<LocalProcess[]>;
  files(pids: number[]): Promise<LocalOpenFile[]>;
}

/** Only process IDs/start times and the selected process tree's open files.
 * Never inspect environment variables or scan the user's Codex home. */
export const localProcessInspector: LocalProcessInspector = {
  async processes() {
    const { stdout } = await exec("/bin/ps", ["-axo", "pid=,ppid=,stat=,lstart="], { timeout: 3000, maxBuffer: 2 * 1024 * 1024, env: { LC_ALL: "C" } });
    return stdout.split("\n").filter(line => line.trim()).map(line => {
      const row = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
      if (!row) throw new Error("Could not identify the local agent processes");
      return { pid: Number(row[1]), parent: Number(row[2]), state: row[3], started: row[4] };
    });
  },
  async files(pids) {
    if (!pids.length || pids.length > 128 || pids.some(pid => !Number.isSafeInteger(pid) || pid < 2)) throw new Error("Invalid local process selection");
    let stdout: string;
    try { ({ stdout } = await exec(process.platform === "darwin" ? "/usr/sbin/lsof" : "lsof", ["-n", "-P", "-a", "-p", pids.join(","), "-F0pcftin"], { timeout: 3000, maxBuffer: 4 * 1024 * 1024, env: { LC_ALL: "C", PATH: "/usr/sbin:/usr/bin:/sbin:/bin" } })); }
    catch (error) {
      // A startup helper can exit between ps and lsof. Its partial listing
      // cannot prove a unique writer; let the next chat poll inspect again.
      if ((error as any).code === 1) return [];
      throw new Error("Could not inspect this local chat's open history");
    }
    const files: LocalOpenFile[] = [];
    let pid = 0, command = "", file: Partial<LocalOpenFile> | undefined;
    const flush = () => { if (file?.path && file.fd && file.type && file.inode) files.push(file as LocalOpenFile); file = undefined; };
    for (const raw of stdout.split("\0")) {
      const field = raw.replace(/^\n/, ""), value = field.slice(1);
      if (field[0] === "p") { flush(); pid = Number(value); command = ""; }
      else if (field[0] === "c") command = value;
      else if (field[0] === "f") { flush(); file = { pid, command, fd: value }; }
      else if (file && field[0] === "t") file.type = value;
      else if (file && field[0] === "i") file.inode = value;
      else if (file && field[0] === "n") file.path = value;
    }
    flush(); return files;
  },
};

export function localProcessTree(rows: LocalProcess[], root: number) {
  const selected = new Map<number, LocalProcess>();
  const first = rows.find(row => row.pid === root); if (!first) return selected;
  selected.set(root, first);
  for (let changed = true; changed;) {
    changed = false;
    for (const row of rows) if (!selected.has(row.pid) && selected.has(row.parent)) {
      selected.set(row.pid, row); changed = true;
      if (selected.size > 128) throw new Error("This terminal has too many processes to identify its chat");
    }
  }
  return selected;
}
const sameProcess = (a: LocalProcess, b?: LocalProcess) => !!b && a.pid === b.pid && a.parent === b.parent && a.started === b.started;

/** Read just the first native record through a pinned, regular file descriptor.
 * Its inode must also be the one the live Codex writer has open. */
function metadata(file: LocalOpenFile) {
  if (/[\x00-\x1f\x7f]/.test(file.path) || !/^\d+$/.test(file.fd) || file.type !== "REG") return null;
  let fd: number | undefined;
  try {
    const before = lstatSync(file.path);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || String(before.ino) !== file.inode) return null;
    fd = openSync(file.path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.nlink !== 1) return null;
    const bytes = Buffer.alloc(Math.min(stat.size, PREFIX_LIMIT));
    const length = readSync(fd, bytes, 0, bytes.length, 0), end = bytes.subarray(0, length).indexOf(10);
    if (end < 0) return null;
    const record = JSON.parse(bytes.subarray(0, end).toString("utf8"));
    if (record?.type !== "session_meta" || !record.payload || !["cli", "vscode", "exec"].includes(record.payload.source)) return null;
    const after = lstatSync(file.path);
    if (after.dev !== stat.dev || after.ino !== stat.ino || after.isSymbolicLink() || after.nlink !== 1) return null;
    return { value: record.payload, device: stat.dev, inode: stat.ino };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

/** The live terminal, not a timestamp or nearby folder, supplies identity.
 * Ambiguous writers, subagents, incomplete files and stale PIDs are refused.
 * This is read-only discovery; a handoff must still stop the writer and pin
 * the file again before capturing history. */
export async function findLiveCodexTranscript(ptyPid: number, inspector: LocalProcessInspector = localProcessInspector): Promise<LocalCodexIdentity | null> {
  if (!Number.isSafeInteger(ptyPid) || ptyPid < 2) return null;
  const before = localProcessTree(await inspector.processes(), ptyPid);
  if (!before.size || before.get(ptyPid)?.state?.includes("Z")) return null;
  const files = await inspector.files([...before.values()].filter(p => !p.state?.includes("Z")).map(p => p.pid)), candidates = new Map<string, LocalCodexIdentity>();
  for (const file of files) {
    const writer = before.get(file.pid), match = ROLLOUT.exec(basename(file.path));
    if (!writer || !match || !/^codex(?:$|[-_])/.test(file.command)) continue;
    const nativeId = match[1], sessionRoot = dirname(dirname(dirname(dirname(file.path))));
    if (basename(sessionRoot) !== "sessions" || !/^\d{4}\/\d{2}\/\d{2}$/.test(file.path.slice(sessionRoot.length + 1, file.path.lastIndexOf("/")))) continue;
    // Codex 0.153.4 holds both its rollout and its
    // matching writer lock. An unrelated open transcript is not a live chat.
    const lock = join(dirname(sessionRoot), "thread-writer-locks", `${nativeId}.lock`);
    if (!files.some(value => value.pid === file.pid && value.path === lock && value.type === "REG" && /^\d+$/.test(value.fd))) continue;
    const meta = metadata(file);
    if (!meta || meta.value.id !== nativeId || meta.value.session_id && meta.value.session_id !== nativeId) continue;
    // Native metadata keeps the original cwd after a resume in another folder.
    // It is historical context, never an identity match or a filesystem grant.
    candidates.set(`${file.pid}:${nativeId}`, { nativeId, path: file.path, writer, device: meta.device, inode: meta.inode });
  }
  if (candidates.size !== 1) return null;
  const after = localProcessTree(await inspector.processes(), ptyPid), result = [...candidates.values()][0];
  if (!sameProcess(before.get(ptyPid)!, after.get(ptyPid)) || !sameProcess(result.writer, after.get(result.writer.pid))) return null;
  // A changed ancestor also invalidates the path from this terminal to writer.
  for (let pid = result.writer.pid; pid !== ptyPid;) {
    const parent = before.get(pid)!;
    if (!sameProcess(parent, after.get(pid))) return null;
    pid = parent.parent;
  }
  return result;
}
