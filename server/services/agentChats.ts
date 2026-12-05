import { randomUUID } from "crypto";
import { sessions } from "./sessionManager";

/**
 * An agent may start other chats, but only after it says how many it needs
 * and the person at the keyboard allows it. The allowance is a count: each
 * chat started uses one, and more needs a new ask.
 *
 * This is a leash the agent is asked to hold, not a wall. An agent runs as the
 * user and could start a CLI by hand; what this adds is that chats started the
 * proper way are counted, visible, and agreed to first.
 */
export interface SpawnRequest {
  id: string;
  sessionId: string;
  count: number;
  reason: string;
  status: "pending" | "approved" | "denied";
  remaining: number;
  askedAt: number;
}
export const MAX_CHATS_PER_ASK = 8;
const requests = new Map<string, SpawnRequest>();

export function askToStartChats(sessionId: string, count: unknown, reason: unknown): SpawnRequest {
  const session = sessions.get(sessionId);
  if (!session || session.pendingDelete) throw new Error("This chat is not known to Pane.");
  if (!Number.isInteger(count) || (count as number) < 1 || (count as number) > MAX_CHATS_PER_ASK) throw new Error(`Ask for 1 to ${MAX_CHATS_PER_ASK} chats.`);
  // One open question per chat: a new ask replaces the one still waiting.
  for (const [id, request] of requests) if (request.sessionId === sessionId && request.status === "pending") requests.delete(id);
  const request: SpawnRequest = {
    id: randomUUID(), sessionId, count: count as number, remaining: 0, status: "pending", askedAt: Date.now(),
    reason: typeof reason === "string" ? reason.replace(/\s+/g, " ").trim().slice(0, 300) : "",
  };
  requests.set(request.id, request);
  return request;
}

export function spawnRequest(id: string): SpawnRequest | undefined { return requests.get(id); }

export function pendingSpawnRequest(sessionId: string): SpawnRequest | undefined {
  for (const request of requests.values()) if (request.sessionId === sessionId && request.status === "pending") return request;
  return undefined;
}

export function answerSpawnRequest(id: string, allow: boolean): SpawnRequest {
  const request = requests.get(id);
  if (!request || request.status !== "pending") throw new Error("This question was already answered.");
  request.status = allow ? "approved" : "denied";
  request.remaining = allow ? request.count : 0;
  return request;
}

export function chatsLeft(sessionId: string): number {
  let left = 0;
  for (const request of requests.values()) if (request.sessionId === sessionId && request.status === "approved") left += request.remaining;
  return left;
}

/** Uses one allowed chat. False when nothing is left to use. */
export function takeChatSlot(sessionId: string): boolean {
  for (const request of requests.values()) {
    if (request.sessionId === sessionId && request.status === "approved" && request.remaining > 0) { request.remaining--; return true; }
  }
  return false;
}
/** A chat that failed to start gives its slot back. */
export function returnChatSlot(sessionId: string) {
  for (const request of requests.values()) {
    if (request.sessionId === sessionId && request.status === "approved" && request.remaining < request.count) { request.remaining++; return; }
  }
}

export function forgetSpawnRequests(sessionId: string) {
  for (const [id, request] of requests) if (request.sessionId === sessionId) requests.delete(id);
}
