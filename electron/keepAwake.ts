import { app, powerSaveBlocker } from "electron";
import { existsSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";

// Agents keep working after the user walks away. While any chat has a live
// agent, hold off idle sleep the way `caffeinate -i` does. The display may
// still sleep, and closing the lid still sleeps the Mac.
let blocker: number | null = null;
let enabled = true;
let timer: ReturnType<typeof setInterval> | undefined;

const preferenceFile = () => join(app.getPath("userData"), "pane-keep-awake.json");

export function keepAwakeEnabled() { return enabled; }
export function keepAwakeActive() { return blocker !== null && powerSaveBlocker.isStarted(blocker); }

function apply(liveAgents: number) {
  const wanted = enabled && liveAgents > 0;
  if (wanted && !keepAwakeActive()) blocker = powerSaveBlocker.start("prevent-app-suspension");
  if (!wanted && blocker !== null) {
    if (powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
    blocker = null;
  }
}

export function startKeepAwake(liveAgents: () => number) {
  try {
    if (existsSync(preferenceFile())) enabled = JSON.parse(readFileSync(preferenceFile(), "utf8")).enabled !== false;
  } catch { /* An unreadable preference means the default: on. */ }
  const check = () => { try { apply(liveAgents()); } catch { /* Sleep prevention is best effort. */ } };
  check();
  timer = setInterval(check, 15_000);
  return check;
}

export function setKeepAwake(value: boolean, liveAgents: number) {
  enabled = value;
  try { writeFileSync(preferenceFile(), JSON.stringify({ enabled })); } catch { /* Applies for this run regardless. */ }
  apply(liveAgents);
}

export function stopKeepAwake() {
  if (timer) clearInterval(timer);
  apply(0);
}
