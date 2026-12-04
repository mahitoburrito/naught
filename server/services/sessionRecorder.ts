import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from "fs";
import { join } from "path";
import { getDataDir } from "./persistence";

/**
 * Durable, append-only record of what every agent session did: one JSONL file
 * per session under <data>/recordings. It keeps the shape of the work (who
 * started, what was asked, which tools ran, how long a turn took, what needs a
 * person), never terminal output or tool results. Recording must never break a
 * session, so every write is best-effort.
 */
export type RecordedEventType = "created" | "restored" | "status" | "prompt" | "tool" | "turn" | "exited" | "deleted";
export interface RecordedEvent {
  v: 1;
  id: string;
  at: number;
  sessionId: string;
  type: RecordedEventType;
  status?: string;
  previous?: string;
  text?: string;
  tool?: string;
  durationMs?: number;
  outcome?: "finished" | "needs_input" | "error" | "stopped";
  source?: string;
  agentId?: string;
  name?: string;
  cwd?: string;
  attachments?: number;
  /** The transcript entry this event came from; lets a restart skip it. */
  ref?: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const KEEP_BYTES = 1024 * 1024;
const TAIL_BYTES = 256 * 1024;
const MAX_TEXT = 600;
const working = (status: string | undefined) => status === "running" || status === "tool_calling";

const lastStatus = new Map<string, string>();
const turnStartedAt = new Map<string, number>();
const lastTool = new Map<string, { tool: string; at: number }>();
const appends = new Map<string, number>();
// A deleted chat's terminal still reports its exit a moment later. Session ids
// are never reused, so a deleted id simply stops being recorded.
const deleted = new Set<string>();
let sequence = 0;

function recordingsDir() { return join(getDataDir(), "recordings"); }
function fileFor(sessionId: string) { return join(recordingsDir(), `${sessionId}.jsonl`); }

function append(event: RecordedEvent) {
  try {
    const dir = recordingsDir();
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = fileFor(event.sessionId);
    appendFileSync(file, JSON.stringify(event) + "\n", { mode: 0o600 });
    const count = (appends.get(event.sessionId) || 0) + 1;
    appends.set(event.sessionId, count);
    // Check the size now and then; a busy agent must not grow a file forever.
    if (count % 200 === 0 && statSync(file).size > MAX_FILE_BYTES) trim(file);
  } catch { /* Recording is best-effort and never interrupts a session. */ }
}

function trim(file: string) {
  const text = readFileSync(file, "utf-8");
  const cut = text.indexOf("\n", Math.max(0, text.length - KEEP_BYTES));
  writeFileSync(file, cut === -1 ? "" : text.slice(cut + 1), { mode: 0o600 });
}

export function recordEvent(sessionId: string, type: RecordedEventType, data: Partial<RecordedEvent> = {}): RecordedEvent | null {
  if (!SAFE_ID.test(sessionId) || deleted.has(sessionId)) return null;
  const at = data.at ?? Date.now();
  const event: RecordedEvent = { ...data, v: 1, id: `${at.toString(36)}-${(sequence++).toString(36)}`, at, sessionId, type };
  if (typeof event.text === "string") event.text = event.text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  append(event);
  return event;
}

/**
 * Report the status a session shows right now. Only changes are written. A
 * stretch of work that ends is also written as one "turn" with its duration.
 */
export function observeStatus(sessionId: string, status: string, at = Date.now()) {
  if (!SAFE_ID.test(sessionId) || !status || deleted.has(sessionId)) return;
  const previous = lastStatus.get(sessionId);
  if (previous === status) return;
  lastStatus.set(sessionId, status);
  // The first sighting after a start is not a change worth a line.
  if (previous === undefined) {
    if (working(status)) turnStartedAt.set(sessionId, at);
    return;
  }
  // running <-> tool_calling is one stretch of work, not two events.
  if (working(previous) && working(status)) return;
  recordEvent(sessionId, "status", { at, status, previous });
  if (working(status)) { turnStartedAt.set(sessionId, at); return; }
  const started = turnStartedAt.get(sessionId);
  if (working(previous) && started) {
    turnStartedAt.delete(sessionId);
    const outcome = status === "idle" ? "finished" : status === "waiting_input" ? "needs_input" : status === "error" ? "error" : "stopped";
    recordEvent(sessionId, "turn", { at, durationMs: Math.max(0, at - started), outcome });
  }
}

/** A tool an agent started. Repeats of the same tool within a second are one event. */
export function recordTool(sessionId: string, tool: unknown, at = Date.now()) {
  if (typeof tool !== "string" || !tool.trim()) return;
  const name = tool.trim().slice(0, 80);
  const last = lastTool.get(sessionId);
  if (last && last.tool === name && at - last.at < 1000) return;
  lastTool.set(sessionId, { tool: name, at });
  recordEvent(sessionId, "tool", { at, tool: name });
}

/** What a person asked. The composer and the agent's own hook can both report
 *  one message, so the same text within 15 seconds is written once. */
const lastPrompt = new Map<string, { text: string; at: number }>();
export function recordPrompt(sessionId: string, text: unknown, source: string, attachments?: number, at = Date.now(), ref?: string) {
  if (typeof text !== "string") return;
  const clean = text.replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
  if (!clean) return;
  const last = lastPrompt.get(sessionId);
  if (last && last.text === clean && at - last.at < 15000) return;
  lastPrompt.set(sessionId, { text: clean, at });
  recordEvent(sessionId, "prompt", { at, text: clean, source, attachments: attachments || undefined, ref });
}

/**
 * Tools and prompts read from an agent's own transcript (Claude Code and
 * Codex). Entry ids are stable, so each is written once however often the
 * transcript is read. The first read after a start only takes the turn in
 * progress: older history is not replayed, and a restart does not repeat it.
 */
const seenEntries = new Map<string, Set<string>>();
export interface TranscriptEntryLike { id?: string; role?: string; text?: string; toolName?: string; timestamp?: string; turn?: { status?: string } }
export function recordTranscript(sessionId: string, entries: TranscriptEntryLike[], now = Date.now()) {
  if (!SAFE_ID.test(sessionId) || deleted.has(sessionId) || !Array.isArray(entries)) return;
  let seen = seenEntries.get(sessionId);
  const first = !seen;
  if (!seen) {
    seen = new Set();
    seenEntries.set(sessionId, seen);
    // A turn cut short by quitting stays "in progress" in the transcript for
    // good. What was already written from it must not be written again.
    for (const event of readTail(fileFor(sessionId), MAX_FILE_BYTES + KEEP_BYTES)) if (event.ref) seen.add(event.ref);
  }
  for (const entry of entries) {
    if (!entry || typeof entry.id !== "string" || seen.has(entry.id)) continue;
    if (entry.role !== "tool" && entry.role !== "user") continue;
    seen.add(entry.id);
    if (first && entry.turn?.status !== "working") continue;
    const stamped = Date.parse(entry.timestamp || "");
    const at = Number.isFinite(stamped) && stamped <= now ? stamped : now;
    if (entry.role === "tool") {
      if (typeof entry.toolName === "string" && entry.toolName.trim()) recordEvent(sessionId, "tool", { at, tool: entry.toolName.trim().slice(0, 80), ref: entry.id });
      continue;
    }
    // The composer already wrote a message sent from Pane. A transcript copy
    // near the same moment is that message again, perhaps with file paths added.
    const last = lastPrompt.get(sessionId);
    if (last && Math.abs(at - last.at) < 20000) continue;
    recordPrompt(sessionId, entry.text, "transcript", undefined, at, entry.id);
  }
  // A transcript window moves on; forget ids that can no longer appear.
  if (seen.size > 4000) seenEntries.set(sessionId, new Set(entries.map(entry => entry?.id).filter((id): id is string => typeof id === "string")));
}

/** Forget a session and remove its file: a deleted chat leaves nothing behind. */
export function deleteRecording(sessionId: string) {
  lastStatus.delete(sessionId); turnStartedAt.delete(sessionId); lastTool.delete(sessionId); appends.delete(sessionId); lastPrompt.delete(sessionId); seenEntries.delete(sessionId);
  if (!SAFE_ID.test(sessionId)) return;
  deleted.add(sessionId);
  if (deleted.size > 2000) deleted.delete(deleted.values().next().value!);
  try { rmSync(fileFor(sessionId), { force: true }); } catch { /* Already gone. */ }
}

function readTail(file: string, maxBytes = TAIL_BYTES): RecordedEvent[] {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    const size = fstatSync(descriptor).size;
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, size - length);
    let text = buffer.toString("utf-8");
    // A tail that starts mid-line drops that partial line.
    if (length < size) text = text.slice(text.indexOf("\n") + 1);
    const events: RecordedEvent[] = [];
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        if (event && event.v === 1 && typeof event.at === "number" && typeof event.type === "string" && typeof event.sessionId === "string") events.push(event);
      } catch { /* A torn last line after a crash is skipped. */ }
    }
    return events;
  } catch { return []; }
  finally { if (descriptor !== undefined) try { closeSync(descriptor); } catch { /* Closed. */ } }
}

export function readRecordings(options: { sessionId?: string; since?: number; limit?: number } = {}): RecordedEvent[] {
  const limit = Math.max(1, Math.min(1000, Math.floor(options.limit || 200)));
  const since = Number.isFinite(options.since) ? Number(options.since) : 0;
  let files: string[];
  if (options.sessionId) {
    if (!SAFE_ID.test(options.sessionId)) return [];
    files = [fileFor(options.sessionId)];
  } else {
    try { files = readdirSync(recordingsDir()).filter(name => name.endsWith(".jsonl") && SAFE_ID.test(name.slice(0, -6))).map(name => join(recordingsDir(), name)); }
    catch { return []; }
  }
  const events = files.flatMap(file => readTail(file)).filter(event => event.at > since);
  // Newest first; the id breaks ties so two reads return the same order.
  events.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : -1));
  return events.slice(0, limit);
}

/** At startup, drop recordings whose chat no longer exists (a delete that was
 *  interrupted by a crash, for example). Returns how many were removed. */
export function pruneRecordings(liveSessionIds: Iterable<string>): number {
  const live = new Set(liveSessionIds);
  let removed = 0;
  try {
    for (const name of readdirSync(recordingsDir())) {
      if (!name.endsWith(".jsonl")) continue;
      const id = name.slice(0, -6);
      if (!SAFE_ID.test(id) || live.has(id)) continue;
      try { rmSync(join(recordingsDir(), name), { force: true }); removed++; } catch { /* Try again next start. */ }
    }
  } catch { /* No recordings yet. */ }
  return removed;
}

/** Test hook: forget in-memory state without touching files. */
export function resetRecorderMemory() { deleted.clear(); seenEntries.clear(); lastStatus.clear(); turnStartedAt.clear(); lastTool.clear(); appends.clear(); lastPrompt.clear(); }
