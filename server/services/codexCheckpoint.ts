import { createHash } from "crypto";

export const CODEX_CHECKPOINT_MAX_BYTES = 32 * 1024 * 1024;
export const CODEX_CHECKPOINT_VERSION = "0.153.4";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const RECORDS = new Set(["session_meta", "response_item", "event_msg", "turn_context", "compacted", "world_state", "token_usage_record"]);

export interface CodexCheckpoint {
  format: "openui-codex-checkpoint/1";
  nativeId: string;
  cliVersion: string;
  sourceCwd: string;
  historyMode: "legacy" | "paginated";
  fileName: string;
  bytes: number;
  sha256: string;
  rollout: string;
}

/** Keep native bytes, including tool output and compaction records. Never use
 * the shortened UI transcript, rewrite past messages, or pack an agent home.
 * The source runner must be stopped/frozen by the caller before reading. */
export function captureCodexCheckpoint(raw: Buffer, nativeId: string): CodexCheckpoint {
  if (!UUID.test(nativeId)) throw new Error("Invalid native Codex session");
  if (!raw.length || raw.length > CODEX_CHECKPOINT_MAX_BYTES) throw new Error("This saved session is empty or exceeds the 32 MB handoff limit");
  const text = raw.toString("utf8");
  if (!Buffer.from(text).equals(raw) || !text.endsWith("\n")) throw new Error("The saved session is incomplete. Let the agent finish before moving it.");
  let metadata: any, active = false, ordinal = -1;
  const lines = text.slice(0, -1).split("\n");
  for (let index = 0; index < lines.length; index++) {
    let record: any;
    try { record = JSON.parse(lines[index]); } catch { throw new Error("The saved session contains an incomplete record"); }
    if (!record || !RECORDS.has(record.type) || !record.payload || typeof record.payload !== "object" || Array.isArray(record.payload)) throw new Error("This Codex record format is not supported for handoff yet");
    if (index === 0) {
      if (record.type !== "session_meta") throw new Error("The saved session is missing its native identity");
      metadata = record.payload;
    } else if (record.type === "session_meta") throw new Error("A handoff must contain exactly one native session");
    if (metadata.history_mode === "paginated") {
      if (!Number.isSafeInteger(record.ordinal) || record.ordinal <= ordinal) throw new Error("The saved session has unordered history records");
      ordinal = record.ordinal;
    }
    if (record.type === "event_msg") {
      if (record.payload.type === "task_started") active = true;
      if (["task_complete", "turn_aborted"].includes(record.payload.type)) active = false;
    }
  }
  if (metadata.id !== nativeId || (metadata.session_id && metadata.session_id !== nativeId)) throw new Error("Choose the original Codex thread; a different thread or child session cannot be substituted");
  if (metadata.cli_version !== CODEX_CHECKPOINT_VERSION) throw new Error(`Native handoff currently requires Codex ${CODEX_CHECKPOINT_VERSION} on both computers`);
  if (metadata.history_mode && !["legacy", "paginated"].includes(metadata.history_mode)) throw new Error("This Codex history format is not supported for handoff yet");
  if (typeof metadata.cwd !== "string" || !metadata.cwd || metadata.cwd.length > 8192 || /[\x00-\x1f]/.test(metadata.cwd)) throw new Error("The saved session has an invalid project path");
  if (typeof metadata.timestamp !== "string" || !Number.isFinite(Date.parse(metadata.timestamp))) throw new Error("The saved session has an invalid timestamp");
  if (active) throw new Error("Let the current agent turn finish before moving this session");
  // Codex paginated history requires its canonical rollout filename, even when
  // thread/resume receives an explicit path. A generic checkpoint.jsonl fails.
  const stamp = new Date(metadata.timestamp).toISOString().slice(0, 19).replace(/:/g, "-");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/.test(stamp)) throw new Error("The saved session timestamp cannot form a native filename");
  return { format: "openui-codex-checkpoint/1", nativeId, cliVersion: metadata.cli_version, sourceCwd: metadata.cwd,
    historyMode: metadata.history_mode || "legacy", fileName: `rollout-${stamp}-${nativeId}.jsonl`,
    bytes: raw.length, sha256: createHash("sha256").update(raw).digest("hex"), rollout: raw.toString("base64") };
}

/** Validate again at the receiving boundary. No manifest path or command is
 * trusted: every derived value must agree with the native file itself. */
export function readCodexCheckpoint(value: unknown): { checkpoint: CodexCheckpoint; raw: Buffer } {
  const input = value as Partial<CodexCheckpoint> | null;
  if (!input || input.format !== "openui-codex-checkpoint/1" || typeof input.nativeId !== "string" || typeof input.rollout !== "string" || input.rollout.length > Math.ceil(CODEX_CHECKPOINT_MAX_BYTES / 3) * 4) throw new Error("Invalid native Codex checkpoint");
  const raw = Buffer.from(input.rollout, "base64");
  if (raw.toString("base64") !== input.rollout) throw new Error("Invalid native checkpoint encoding");
  const checkpoint = captureCodexCheckpoint(raw, input.nativeId);
  for (const field of ["format", "nativeId", "cliVersion", "sourceCwd", "historyMode", "fileName", "bytes", "sha256"] as const) {
    if (input[field] !== checkpoint[field]) throw new Error("The native checkpoint changed during transfer");
  }
  return { checkpoint, raw };
}

/** docker cp emits tar. Read its one regular file in memory; never unpack paths
 * or links on the host. The subprocess output is also capped by the caller. */
export function readCodexRolloutArchive(archive: Buffer): Buffer {
  if (archive.length > CODEX_CHECKPOINT_MAX_BYTES + 131072) throw new Error("The native checkpoint exceeds the handoff limit");
  let file: Buffer | undefined;
  for (let offset = 0; offset + 512 <= archive.length;) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every(byte => byte === 0)) {
      if (!file || !archive.subarray(offset).every(byte => byte === 0)) throw new Error("Invalid native checkpoint archive");
      return file;
    }
    const sizeField = header.subarray(124, 136).toString("ascii").replace(/\0/g, "").trim();
    if (!/^[0-7]+$/.test(sizeField)) throw new Error("Invalid native checkpoint archive size");
    const size = Number.parseInt(sizeField, 8), type = header[156];
    const checksum = Number.parseInt(header.subarray(148, 156).toString("ascii").replace(/\0/g, "").trim(), 8);
    const actual = header.reduce((total, byte, index) => total + (index >= 148 && index < 156 ? 32 : byte), 0);
    if (checksum !== actual || size > CODEX_CHECKPOINT_MAX_BYTES || offset + 512 + size > archive.length) throw new Error("Invalid native checkpoint archive");
    if (type === 0 || type === 48) {
      if (file) throw new Error("A native checkpoint must contain one file");
      file = archive.subarray(offset + 512, offset + 512 + size);
    } else if (![120, 103].includes(type) || size > 65536) throw new Error("Links, folders and special files cannot be native checkpoints");
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("The native checkpoint archive is incomplete");
}
