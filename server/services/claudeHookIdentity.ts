import { execFile } from "child_process";
import { promisify } from "util";
const exec = promisify(execFile);
export type HookProcess = { pid: number; parent: number; group: number; foreground: number };

// A background fork inherits OPENUI_SESSION_ID too. Only a hook in this PTY's
// foreground process group may move its displayed conversation to a new ID.
export function isForegroundHook(rows: HookProcess[], rootPid: number, hookPid: number): boolean {
  const root = rows.find(row => row.pid === rootPid), hook = rows.find(row => row.pid === hookPid);
  if (!root || !hook || root.foreground < 2 || hook.group !== root.foreground || hook.foreground !== root.foreground) return false;
  const seen = new Set<number>();
  let pid = hook.pid;
  while (pid > 1 && !seen.has(pid)) {
    if (pid === rootPid) return true;
    seen.add(pid); pid = rows.find(row => row.pid === pid)?.parent || 0;
  }
  return false;
}
export async function verifyForegroundHook(rootPid: number, hookPid: unknown): Promise<boolean> {
  if (!Number.isSafeInteger(rootPid) || rootPid < 2 || !Number.isSafeInteger(hookPid) || Number(hookPid) < 2) return false;
  try {
    const { stdout } = await exec("/bin/ps", ["-axo", "pid=,ppid=,pgid=,tpgid="], { timeout: 1000, maxBuffer: 1024 * 1024 });
    const rows = stdout.trim().split("\n").map(line => {
      const [pid, parent, group, foreground] = line.trim().split(/\s+/).map(Number);
      return { pid, parent, group, foreground };
    });
    return isForegroundHook(rows, rootPid, Number(hookPid));
  } catch { return false; }
}
