import { readCodexCheckpoint, CODEX_CHECKPOINT_MAX_BYTES } from "./codexCheckpoint";
import { IMAGE_MAX_BYTES, IMAGE_MAX_COUNT, imageType } from "./chatAttachments";
import { MultiplayerError } from "./multiplayerStore";
import { RUNNER_UUID } from "./runnerDevices";
import type { RunnerBinding, SessionRunnerHost } from "./sessionRunnerCoordinator";

// Native JSONL grows by 4/3 in base64. This separate, authenticated socket does
// not change the public chat socket's 128 KB limit. Compression stays disabled.
export const RUNNER_WIRE_MAX = Math.ceil(CODEX_CHECKPOINT_MAX_BYTES / 3) * 4 + 128 * 1024;
export const RUNNER_SMALL_MAX = 128 * 1024;
const IMAGE_ID = /^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/;
const SESSION = /^mp-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const HOST = /^[a-z0-9][a-z0-9_-]{0,79}$/;
export type RunnerMethod = Exclude<keyof SessionRunnerHost, "id" | "name" | "userId" | "available">;
export type RunnerCall = { type: "call"; id: string; method: RunnerMethod; args: any[] };
export function exact(value: any, keys: string[]) { return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
const bad = () => new MultiplayerError("Invalid session connection message", 400);
const generation = (value: any) => Number.isSafeInteger(value) && value > 0;
export function runnerCall(value: any, hostId: string): RunnerCall {
  if (!exact(value, ["type", "id", "method", "args"]) || value.type !== "call" || !RUNNER_UUID.test(value.id) || !Array.isArray(value.args)) throw bad();
  const [binding, a, b, c] = value.args;
  const validBinding = exact(binding, ["hostId", "runnerId"]) || (exact(binding, ["hostId", "runnerId", "sessionId"]) && SESSION.test(binding.sessionId));
  if (!validBinding || !HOST.test(binding.hostId) || binding.hostId !== hostId || !SESSION.test(binding.runnerId)) throw bad();
  let valid = false;
  switch (value.method) {
    case "checkpoint": case "retire": case "restore": case "discard": valid = value.args.length === 2 && RUNNER_UUID.test(a); break;
    case "stage": case "activate": {
      valid = value.method === "stage" ? value.args.length === 3 && RUNNER_UUID.test(b) : value.args.length === 4 && generation(b) && b >= 2 && RUNNER_UUID.test(c);
      if (valid) readCodexCheckpoint(a);
      break;
    }
    case "state": valid = value.args.length === 2 && generation(a); break;
    case "messages": valid = value.args.length === 1; break;
    case "prompt": valid = (value.args.length === 4 || value.args.length === 5 && RUNNER_UUID.test(value.args[4])) && typeof a === "string" && a.length > 0 && Buffer.byteLength(a) <= 60 * 1024 && Array.isArray(b) && b.length <= IMAGE_MAX_COUNT && b.every(id => typeof id === "string" && IMAGE_ID.test(id)) && generation(c); break;
    case "pause": valid = value.args.length === 3 && typeof a === "boolean" && generation(b); break;
    case "image": valid = value.args.length === 2 && typeof a === "string" && IMAGE_ID.test(a); break;
    case "upload": valid = value.args.length === 2; if (valid) unpackImage(a, true); break;
  }
  if (!valid) throw bad();
  if (!["stage", "activate", "upload"].includes(value.method) && Buffer.byteLength(JSON.stringify(value)) > RUNNER_SMALL_MAX) throw bad();
  return value;
}
export function unpackImage(value: any, named = false) {
  if (!exact(value, named ? ["type", "bytes", "name"] : ["type", "bytes"]) || typeof value.bytes !== "string" || value.bytes.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4 || (named && (typeof value.name !== "string" || value.name.length > 255))) throw bad();
  const bytes = Buffer.from(value.bytes, "base64");
  if (!bytes.length || bytes.length > IMAGE_MAX_BYTES || bytes.toString("base64") !== value.bytes || imageType(bytes) !== value.type) throw bad();
  return bytes;
}
export async function packUpload(form: FormData) {
  if ([...form.keys()].some(key => key !== "image") || form.getAll("image").length !== 1) throw bad();
  const file = form.get("image");
  if (!file || typeof file === "string" || !file.size || file.size > IMAGE_MAX_BYTES) throw bad();
  const value = { type: file.type, bytes: Buffer.from(await file.arrayBuffer()).toString("base64"), name: file.name };
  unpackImage(value, true); return value;
}
export function runnerResult(method: RunnerMethod, value: any) {
  if (method === "checkpoint") return readCodexCheckpoint(value).checkpoint;
  if (method === "state") { if (!["active", "staged", "stopped", "unknown"].includes(value)) throw bad(); return value; }
  if (method === "image") { unpackImage(value); return value; }
  if (method === "messages") {
    if (!value || typeof value !== "object" || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value)) > 8 * 1024 * 1024) throw bad();
    return value;
  }
  if (method === "upload") {
    if (!value || !value.attachment || !IMAGE_ID.test(value.attachment.id) || Buffer.byteLength(JSON.stringify(value)) > RUNNER_SMALL_MAX) throw bad();
    return value;
  }
  if (value !== null) throw bad();
  return null;
}
export async function invokeRunner(host: SessionRunnerHost, call: RunnerCall) {
  const [binding, a, b, c] = runnerCall(call, host.id).args as [RunnerBinding, any, any, any];
  let result: any;
  switch (call.method) {
    case "checkpoint": result = await host.checkpoint(binding, a); break;
    case "stage": await host.stage(binding, a, b); break;
    case "activate": await host.activate(binding, a, b, c); break;
    case "retire": await host.retire(binding, a); break;
    case "restore": await host.restore(binding, a); break;
    case "discard": await host.discard(binding, a); break;
    case "state": result = await host.state(binding, a); break;
    case "messages": result = await host.messages(binding); break;
    case "prompt": await host.prompt(binding, a, b, c, call.args[4]); break;
    case "pause": await host.pause(binding, a, b); break;
    case "image": {
      const response = await host.image(binding, a);
      if (!response.ok) throw new MultiplayerError("Image unavailable", 404);
      // Bound the stream before buffering a potentially untrusted adapter reply.
      const reader = response.body?.getReader(), parts: Uint8Array[] = []; let size = 0;
      if (!reader) throw bad();
      try { for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > IMAGE_MAX_BYTES) throw bad(); parts.push(value); } }
      finally { await reader.cancel(); }
      result = { type: response.headers.get("content-type"), bytes: Buffer.concat(parts).toString("base64") }; break;
    }
    case "upload": {
      const form = new FormData(); form.set("image", new Blob([new Uint8Array(unpackImage(a, true))], { type: a.type }), a.name);
      result = await host.upload(binding, form); break;
    }
  }
  return runnerResult(call.method, result ?? null);
}
