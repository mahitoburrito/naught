import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const IMAGE_MAX_COUNT = 8;
const imageTypes: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
const safeId = /^[a-f0-9-]{36}\.(png|jpg|gif|webp)$/;
const sessionDirectory = (sessionId: string) => join(tmpdir(), "openui-chat-images", Buffer.from(sessionId).toString("hex"));
export interface ChatAttachment { id: string; name: string; url: string; filePath: string }

export function imageType(bytes: Uint8Array): string | null {
  const data = Buffer.from(bytes);
  if (data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return "image/jpeg";
  if (/^GIF8[79]a$/.test(data.subarray(0, 6).toString())) return "image/gif";
  if (data.subarray(0, 4).toString() === "RIFF" && data.subarray(8, 12).toString() === "WEBP") return "image/webp";
  return null;
}
export async function saveChatImage(sessionId: string, file: File): Promise<ChatAttachment> {
  if (!file.size || file.size > IMAGE_MAX_BYTES) throw new Error("Choose an image under 20 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const type = imageType(bytes);
  if (!type || (file.type && file.type !== type)) throw new Error("Choose a PNG, JPG, GIF, or WebP image.");
  const id = `${randomUUID()}.${imageTypes[type]}`;
  const dir = sessionDirectory(sessionId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const filePath = join(dir, id);
  writeFileSync(filePath, bytes, { mode: 0o600, flag: "wx" });
  return { id, name: file.name || `Image.${imageTypes[type]}`, filePath, url: `/api/sessions/${encodeURIComponent(sessionId)}/images/${id}` };
}
export function readChatImage(sessionId: string, id: string) {
  if (!safeId.test(id)) throw new Error("Image not found");
  const bytes = readFileSync(join(sessionDirectory(sessionId), id));
  return { bytes, type: imageType(bytes) || "application/octet-stream" };
}
export function resolveChatImages(sessionId: string, ids: unknown): string[] {
  if (ids === undefined) return [];
  if (!Array.isArray(ids) || ids.length > IMAGE_MAX_COUNT || ids.some((id) => typeof id !== "string" || !safeId.test(id))) throw new Error("Invalid image attachments");
  return [...new Set(ids as string[])].map((id) => {
    const path = join(sessionDirectory(sessionId), id);
    if (!existsSync(path)) throw new Error("An image is no longer available. Remove it and attach it again.");
    return path;
  });
}
export const IMAGE_PROMPT_LABEL = "\n\nAttached images (local files):\n";
export function withImagePaths(text: string, paths: string[]): string {
  return paths.length ? `${text}${IMAGE_PROMPT_LABEL}${paths.join("\n")}` : text;
}
// Read only images uploaded for this session. Never turn arbitrary transcript
// paths into file-serving URLs. The path text remains available to the agent.
export function decorateChatImages<T extends { role: string; text?: string }>(sessionId: string, messages: T[]) {
  const prefix = `${sessionDirectory(sessionId)}/`;
  return messages.map((message) => {
    if (message.role !== "user" || !message.text?.includes(IMAGE_PROMPT_LABEL)) return message;
    const splitAt = message.text.lastIndexOf(IMAGE_PROMPT_LABEL);
    const text = message.text.slice(0, splitAt);
    const paths = message.text.slice(splitAt + IMAGE_PROMPT_LABEL.length);
    const attachments = paths.split("\n").filter((path) => path.startsWith(prefix) && safeId.test(path.slice(prefix.length))).map((path, i) => ({ id: path.slice(prefix.length), name: `Image ${i + 1}`, filePath: path, url: `/api/sessions/${encodeURIComponent(sessionId)}/images/${path.slice(prefix.length)}` }));
    if (!attachments.length) return message;
    return { ...message, text: text.replace(/\[Image #?\d+\]\s*/g, "").trim(), attachments };
  });
}
