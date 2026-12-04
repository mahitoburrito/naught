import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import type { TranscriptEntryLike } from "./sessionRecorder";

/**
 * Gemini keeps each chat as JSON lines under ~/.gemini/tmp/<project>/chats.
 * Pane shows Gemini in its console only, so this reads just enough of that
 * file for the session recording: what was asked and which tools ran. Nothing
 * is written to Gemini's files, and tool arguments and results are not read.
 */
const MAX_BYTES = 4 * 1024 * 1024;
// Gemini's own bookkeeping, not work a person would recognise.
const INTERNAL_TOOLS = new Set(["update_topic"]);
const chatFiles = new Map<string, string>();

export interface GeminiSessionLike { cwd?: string; originalCwd?: string; createdAt?: string }

function readTailText(file: string): string {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    const size = fstatSync(descriptor).size;
    const length = Math.min(size, MAX_BYTES);
    const buffer = Buffer.alloc(length);
    readSync(descriptor, buffer, 0, length, size - length);
    const text = buffer.toString("utf-8");
    return length < size ? text.slice(text.indexOf("\n") + 1) : text;
  } catch { return ""; }
  finally { if (descriptor !== undefined) try { closeSync(descriptor); } catch { /* Closed. */ } }
}

function firstLine(file: string): any {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "r");
    const buffer = Buffer.alloc(2048);
    const read = readSync(descriptor, buffer, 0, buffer.length, 0);
    return JSON.parse(buffer.toString("utf-8", 0, read).split("\n")[0]);
  } catch { return null; }
  finally { if (descriptor !== undefined) try { closeSync(descriptor); } catch { /* Closed. */ } }
}

/** The chat file Gemini started for this Pane session: the first chat begun
 *  in the session's project folder at or after the session itself. */
export function findGeminiChatFile(sessionId: string, session: GeminiSessionLike, home = homedir()): string | null {
  const cached = chatFiles.get(sessionId);
  if (cached && existsSync(cached)) return cached;
  let projects: Record<string, unknown>;
  try { projects = JSON.parse(readFileSync(join(home, ".gemini", "projects.json"), "utf-8")).projects || {}; }
  catch { return null; }
  const name = [session.cwd, session.originalCwd].map(path => (path ? projects[path] : undefined)).find((value): value is string => typeof value === "string" && /^[\w.-]{1,120}$/.test(value));
  if (!name) return null;
  const directory = join(home, ".gemini", "tmp", name, "chats");
  const created = Date.parse(session.createdAt || "") || 0;
  let best: { file: string; started: number } | null = null;
  let names: string[];
  try { names = readdirSync(directory); } catch { return null; }
  for (const entry of names) {
    if (!/^session-[\w.-]+\.jsonl$/.test(entry)) continue;
    const file = join(directory, entry);
    const started = Date.parse(firstLine(file)?.startTime || "");
    // A little slack: the two clocks are read a moment apart.
    if (!Number.isFinite(started) || started < created - 10_000) continue;
    if (!best || started < best.started) best = { file, started };
  }
  if (!best) return null;
  chatFiles.set(sessionId, best.file);
  return best.file;
}

/** Prompts and tool calls of a Gemini chat, shaped for the session recorder. */
export function readGeminiEntries(sessionId: string, session: GeminiSessionLike, home = homedir()): TranscriptEntryLike[] {
  const file = findGeminiChatFile(sessionId, session, home);
  if (!file) return [];
  const entries = new Map<string, TranscriptEntryLike>();
  // Every entry belongs to this session's own chat, so all of it may be
  // recorded; the recorder's stored references keep a restart from repeating it.
  const turn = { status: "working" };
  for (const line of readTailText(file).split("\n")) {
    if (!line) continue;
    let value: any;
    try { value = JSON.parse(line); } catch { continue; }
    if (!value || typeof value.id !== "string") continue;
    if (value.type === "user") {
      const text = Array.isArray(value.content) ? value.content.map((part: any) => (typeof part?.text === "string" ? part.text : "")).join(" ") : typeof value.content === "string" ? value.content : "";
      if (text.trim()) entries.set(`gemini-user:${value.id}`, { id: `gemini-user:${value.id}`, role: "user", text, timestamp: value.timestamp, turn });
    } else if (value.type === "gemini" && Array.isArray(value.toolCalls)) {
      value.toolCalls.forEach((call: any, index: number) => {
        if (!call || typeof call.name !== "string" || INTERNAL_TOOLS.has(call.name)) return;
        const id = `gemini-tool:${typeof call.id === "string" ? call.id : `${value.id}:${index}`}`;
        // A message line is rewritten as its tools finish; the first sighting wins.
        if (!entries.has(id)) entries.set(id, { id, role: "tool", toolName: typeof call.displayName === "string" && call.displayName.trim() ? call.displayName : call.name, timestamp: call.timestamp || value.timestamp, turn });
      });
    }
  }
  return [...entries.values()];
}

/** Test hook. */
export function resetGeminiChatFiles() { chatFiles.clear(); }
