import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { join } from "path";
import { randomUUID } from "crypto";
import { getDataDir } from "./persistence";
import type { Session } from "../types";

/**
 * Pane's own record of the work, kept for reuse: a copy of every conversation
 * and the decisions made in them, in plain files under <data>/worklog.
 *
 *   chats/<sessionId>.json   what was asked and answered, and which tools ran
 *   notes.jsonl              decisions and notes, one per line
 *
 * It outlives the chat: deleting a chat does not remove its record, so old
 * work can still be found. Tool output is not kept, only the tool's name and
 * one line about it. Everything here is best-effort and never breaks a chat.
 */
export interface LogNote {
  v: 1; id: string; at: number; sessionId: string; chat: string; agentId: string; cwd: string;
  kind: "decision" | "note"; text: string; by: "agent" | "user";
}
export interface ArchivedMessage { id: string; role: "user" | "assistant" | "tool"; text: string; at?: number }
export interface ArchivedChat {
  v: 1; sessionId: string; chat: string; agentId: string; agentName: string; cwd: string;
  createdAt: string; updatedAt: number; messages: ArchivedMessage[];
}
export interface LogHit {
  /** Set for decisions and notes: the same id the entry has in the team log. */
  id?: string;
  kind: "decision" | "note" | "asked" | "answered";
  sessionId: string; chat: string; agentId: string; at: number; text: string;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MAX_MESSAGE_CHARS = 20_000, MAX_MESSAGES = 4000, MAX_NOTE_CHARS = 2000, MAX_NOTES_BYTES = 8 * 1024 * 1024;
const directory = () => join(getDataDir(), "worklog");
const chatsDirectory = () => join(directory(), "chats");
const notesFile = () => join(directory(), "notes.jsonl");
const chatFile = (sessionId: string) => join(chatsDirectory(), `${sessionId}.json`);
function ensure() { mkdirSync(chatsDirectory(), { recursive: true, mode: 0o700 }); }
const titleOf = (session: Pick<Session, "customName" | "agentName">) => session.customName?.trim() || `New ${session.agentName} chat`;
const millis = (value: unknown) => { const at = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN; return Number.isFinite(at) ? at : undefined; };

// One write per real change: a chat is read every second while it is open.
const written = new Map<string, string>();

/** Keeps Pane's own copy of a conversation up to date. */
export function archiveChat(sessionId: string, session: Session, entries: unknown[]) {
  try {
    if (!SAFE_ID.test(sessionId) || !Array.isArray(entries)) return;
    const messages: ArchivedMessage[] = [];
    for (const entry of entries as Record<string, unknown>[]) {
      if (!entry || typeof entry.id !== "string") continue;
      if ((entry.role === "user" || entry.role === "assistant") && typeof entry.text === "string" && entry.text.trim()) {
        messages.push({ id: entry.id, role: entry.role, text: entry.text.slice(0, MAX_MESSAGE_CHARS), at: millis(entry.timestamp) });
      } else if (entry.role === "tool" && typeof entry.toolName === "string") {
        const about = typeof entry.toolSummary === "string" ? entry.toolSummary.replace(/\s+/g, " ").trim().slice(0, 200) : "";
        messages.push({ id: entry.id, role: "tool", text: about ? `${entry.toolName}: ${about}` : entry.toolName, at: millis(entry.timestamp) });
      }
    }
    if (!messages.some(message => message.role === "user")) return;
    const kept = messages.slice(-MAX_MESSAGES);
    const chat = titleOf(session);
    const signature = `${kept.length}:${kept.at(-1)!.id}:${kept.at(-1)!.text.length}:${chat}`;
    if (written.get(sessionId) === signature) return;
    ensure();
    const record: ArchivedChat = { v: 1, sessionId, chat, agentId: session.agentId, agentName: session.agentName, cwd: session.cwd, createdAt: session.createdAt, updatedAt: Date.now(), messages: kept };
    const file = chatFile(sessionId);
    writeFileSync(`${file}.tmp`, JSON.stringify(record), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    written.set(sessionId, signature);
  } catch { /* The chat itself matters more than its copy. */ }
}

export function readArchivedChat(sessionId: string): ArchivedChat | null {
  if (!SAFE_ID.test(sessionId)) return null;
  try { return JSON.parse(readFileSync(chatFile(sessionId), "utf-8")) as ArchivedChat; } catch { return null; }
}

/** Writes down a decision or a note against the chat it was made in. */
export function addNote(sessionId: string, session: Session, kind: unknown, text: unknown, by: LogNote["by"] = "agent"): LogNote {
  if (!SAFE_ID.test(sessionId)) throw new Error("This chat is not known to Pane.");
  if (kind !== "decision" && kind !== "note") throw new Error("Say whether this is a decision or a note.");
  const clean = typeof text === "string" ? text.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, MAX_NOTE_CHARS) : "";
  if (!clean) throw new Error("Write what was decided.");
  const note: LogNote = { v: 1, id: randomUUID(), at: Date.now(), sessionId, chat: titleOf(session), agentId: session.agentId, cwd: session.cwd, kind, text: clean, by };
  ensure();
  appendFileSync(notesFile(), `${JSON.stringify(note)}\n`, { mode: 0o600 });
  return note;
}

function readNotes(): LogNote[] {
  try {
    const file = notesFile();
    if (!existsSync(file)) return [];
    const text = readFileSync(file, "utf-8").slice(-MAX_NOTES_BYTES);
    const notes: LogNote[] = [];
    for (const line of text.split("\n")) {
      if (!line.startsWith("{")) continue;
      try { const note = JSON.parse(line) as LogNote; if (note?.v === 1 && typeof note.text === "string") notes.push(note); } catch { /* A cut first line. */ }
    }
    return notes;
  } catch { return []; }
}

export function recentNotes(limit = 50): LogNote[] {
  return readNotes().sort((a, b) => b.at - a.at).slice(0, Math.max(1, Math.min(200, limit)));
}

/** Notes written after a moment, oldest first: what has not been sent to the team yet. */
export function notesSince(since: number, limit = 10): LogNote[] {
  const later = readNotes().filter(note => note.at > since).sort((a, b) => a.at - b.at);
  let end = Math.max(1, Math.min(50, limit));
  // Never split notes written in the same millisecond across two batches.
  while (end < later.length && later[end].at === later[end - 1].at) end++;
  return later.slice(0, end);
}

function archivedChats(): ArchivedChat[] {
  let files: { file: string; at: number }[] = [];
  try { files = readdirSync(chatsDirectory()).filter(name => name.endsWith(".json")).map(name => { const file = join(chatsDirectory(), name); return { file, at: statSync(file).mtimeMs }; }); } catch { return []; }
  const chats: ArchivedChat[] = [];
  for (const { file } of files.sort((a, b) => b.at - a.at).slice(0, 800)) {
    try { const chat = JSON.parse(readFileSync(file, "utf-8")) as ArchivedChat; if (chat?.v === 1 && Array.isArray(chat.messages)) chats.push(chat); } catch { /* Skip a broken file. */ }
  }
  return chats;
}

/** A short piece of the text around the first word that matched. */
function snippet(text: string, words: string[]): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const lower = flat.toLocaleLowerCase();
  const at = Math.max(0, Math.min(...words.map(word => lower.indexOf(word)).filter(index => index >= 0)));
  const start = Math.max(0, at - 80);
  return `${start > 0 ? "…" : ""}${flat.slice(start, start + 280)}${start + 280 < flat.length ? "…" : ""}`;
}

/**
 * Finds past work. Every word must appear. Decisions come first, then notes,
 * then what was asked and answered; newer before older within each.
 */
export function searchLog(query: unknown, limit = 20): LogHit[] {
  const words = typeof query === "string" ? query.toLocaleLowerCase().split(/\s+/).filter(Boolean).slice(0, 12) : [];
  if (!words.length) return [];
  const matches = (text: string) => { const lower = text.toLocaleLowerCase(); return words.every(word => lower.includes(word)); };
  const hits: LogHit[] = [];
  for (const note of readNotes()) {
    if (matches(`${note.text} ${note.chat}`)) hits.push({ id: note.id, kind: note.kind, sessionId: note.sessionId, chat: note.chat, agentId: note.agentId, at: note.at, text: snippet(note.text, words) });
  }
  for (const chat of archivedChats()) {
    let perChat = 0;
    // Newest first, a few per chat, so one long chat does not fill the page.
    for (let index = chat.messages.length - 1; index >= 0 && perChat < 3; index--) {
      const message = chat.messages[index];
      if (message.role === "tool" || !matches(message.text)) continue;
      perChat++;
      hits.push({ kind: message.role === "user" ? "asked" : "answered", sessionId: chat.sessionId, chat: chat.chat, agentId: chat.agentId, at: message.at || chat.updatedAt, text: snippet(message.text, words) });
    }
  }
  const rank = { decision: 0, note: 1, asked: 2, answered: 2 } as const;
  return hits.sort((a, b) => rank[a.kind] - rank[b.kind] || b.at - a.at).slice(0, Math.max(1, Math.min(100, limit)));
}

/** Removes one chat's record for good: its conversation copy and its notes. */
export function removeFromLog(sessionId: string): boolean {
  if (!SAFE_ID.test(sessionId)) return false;
  let removed = false;
  try { if (existsSync(chatFile(sessionId))) { rmSync(chatFile(sessionId)); removed = true; } } catch { /* Nothing to remove. */ }
  written.delete(sessionId);
  const notes = readNotes();
  const kept = notes.filter(note => note.sessionId !== sessionId);
  if (kept.length !== notes.length) {
    ensure();
    writeFileSync(`${notesFile()}.tmp`, kept.map(note => `${JSON.stringify(note)}\n`).join(""), { mode: 0o600 });
    renameSync(`${notesFile()}.tmp`, notesFile());
    removed = true;
  }
  return removed;
}
