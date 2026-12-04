import { open, stat } from "node:fs/promises";
import { createClaudeParser, createCodexParser } from "./chatTranscript";

// Agents append to one JSONL file per chat, and a long chat reaches hundreds
// of megabytes. Each refresh reads only the bytes added since the last one.
// The first read of a very large file starts near its end.
const INITIAL_BYTES = 48_000_000;
const PREFIX_BYTES = 128_000;
const CHUNK_BYTES = 4_000_000;
const MAX_LINE_BYTES = 24_000_000;
const MAX_OPEN = 32;
const NEWLINE = 0x0a;

type Parser<T> = { push(line: string): void; snapshot(): T };
type Kind = "claude" | "codex";

interface State {
  identity: string;
  offset: number;
  carry: Buffer[];
  carryBytes: number;
  skipLine: boolean;
  parser: Parser<unknown>;
  usedAt: number;
}

const states = new Map<string, State>();

// Claude also journals request bodies and bookkeeping here. They are most of
// the file and none of the conversation, so skip them before decoding.
const CLAUDE_TYPES = new Set(["user", "assistant", "system", "attachment", "permission-mode"]);
function wanted(kind: Kind, line: Buffer): boolean {
  if (kind !== "claude") return true;
  const head = line.toString("latin1", 0, Math.min(line.length, 48));
  const match = /^\{"type":"([^"]*)"/.exec(head);
  return !match || CLAUDE_TYPES.has(match[1]);
}

function feed(state: State, kind: Kind, chunk: Buffer) {
  let start = 0;
  while (start < chunk.length) {
    const end = chunk.indexOf(NEWLINE, start);
    if (end < 0) {
      // No line ending yet: keep the tail until the writer finishes the line.
      if (!state.skipLine) {
        const rest = chunk.subarray(start);
        state.carryBytes += rest.length;
        if (state.carryBytes > MAX_LINE_BYTES) { state.carry = []; state.carryBytes = 0; state.skipLine = true; }
        else state.carry.push(Buffer.from(rest));
      }
      return;
    }
    if (state.skipLine) { state.skipLine = false; state.carry = []; state.carryBytes = 0; }
    else {
      const piece = chunk.subarray(start, end);
      const line = state.carry.length ? Buffer.concat([...state.carry, piece]) : piece;
      state.carry = []; state.carryBytes = 0;
      if (line.length && wanted(kind, line)) state.parser.push(line.toString("utf8"));
    }
    start = end + 1;
  }
}

async function advance(state: State, kind: Kind, file: string, size: number) {
  if (size <= state.offset) return;
  const handle = await open(file, "r");
  try {
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, size - state.offset));
    while (state.offset < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - state.offset), state.offset);
      if (!bytesRead) break;
      state.offset += bytesRead;
      feed(state, kind, buffer.subarray(0, bytesRead));
    }
  } finally { await handle.close(); }
}

async function start(kind: Kind, file: string, identity: string, size: number): Promise<State> {
  const state: State = {
    identity, offset: 0, carry: [], carryBytes: 0, skipLine: false,
    parser: kind === "claude" ? createClaudeParser() : createCodexParser(),
    usedAt: Date.now(),
  };
  if (size > INITIAL_BYTES + PREFIX_BYTES) {
    // The first lines name the session, folder and model. Then jump ahead; the
    // line we land inside is dropped rather than parsed as a broken record.
    await advance(state, kind, file, PREFIX_BYTES);
    state.carry = []; state.carryBytes = 0;
    state.offset = size - INITIAL_BYTES;
    state.skipLine = true;
  }
  return state;
}

const queues = new Map<string, Promise<unknown>>();

async function read<T>(kind: Kind, file: string): Promise<{ value: T; size: number; mtimeMs: number }> {
  const key = `${kind}:${file}`;
  const run = async () => {
    const info = await stat(file);
    const identity = `${info.dev}:${info.ino}`;
    let state = states.get(key);
    // A replaced or truncated file is a different conversation history.
    if (!state || state.identity !== identity || info.size < state.offset) {
      state = await start(kind, file, identity, info.size);
      states.set(key, state);
      if (states.size > MAX_OPEN) {
        const oldest = [...states.entries()].filter(([other]) => other !== key).sort((x, y) => x[1].usedAt - y[1].usedAt)[0];
        if (oldest) states.delete(oldest[0]);
      }
    }
    await advance(state, kind, file, info.size);
    state.usedAt = Date.now();
    return { value: state.parser.snapshot() as T, size: info.size, mtimeMs: info.mtimeMs };
  };
  // One reader per file at a time; a second refresh waits and reuses its work.
  const result = (queues.get(key) || Promise.resolve()).then(run, run);
  const tail = result.catch(() => {});
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return result;
}

export function readClaudeTranscript(file: string) {
  return read<ReturnType<ReturnType<typeof createClaudeParser>["snapshot"]>>("claude", file);
}
export function readCodexTranscript(file: string) {
  return read<ReturnType<ReturnType<typeof createCodexParser>["snapshot"]>>("codex", file);
}
/** Tests and a deleted chat start from an empty cache. */
export function forgetTranscript(file?: string) {
  if (!file) { states.clear(); queues.clear(); return; }
  states.delete(`claude:${file}`); states.delete(`codex:${file}`);
}
