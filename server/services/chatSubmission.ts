import { sessions, isAgentInputPromptReady, scheduleSessionTitleGeneration } from "./sessionManager";
import { resolveChatImages, withImagePaths } from "./chatAttachments";
import { assertLocalChatWritable } from "./localChatFence";

// The local composer and shared composer use the same submission path. Keep
// paste + Return together so two people cannot interleave their messages.
const queues = new Map<string, { tail: Promise<void>; count: number }>();
export function submitSessionChat(sessionId: string, input: unknown, attachments?: unknown): Promise<void> {
  const text = typeof input === "string" ? input.replace(/\r\n?/g, "\n").replace(/\0/g, "").trim() : "";
  if (!text || text.length > 12000) return Promise.reject(new Error("Use a message of 1–12,000 characters"));
  const queue = queues.get(sessionId) || { tail: Promise.resolve(), count: 0 };
  if (queue.count >= 8) return Promise.reject(new Error("Messages are still sending. Try again shortly."));
  queue.count++; queues.set(sessionId, queue);
  const result = queue.tail.catch(() => {}).then(async () => {
    assertLocalChatWritable(sessionId);
    const session = sessions.get(sessionId);
    if (!session?.pty || session.isRestored || session.pendingDelete) throw new Error("Session is unavailable");
    const ready = session.agentId.includes("codex") ? !!session.codexSessionId : session.agentId.includes("claude") ? !!session.claudeSessionId : true;
    if (!ready && !isAgentInputPromptReady(session)) throw new Error("Agent is still starting");
    const target = session.pty;
    const prompt = withImagePaths(text, resolveChatImages(sessionId, attachments));
    target.write(`\x1b[200~${prompt.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")}\x1b[201~`);
    session.lastInputTime = Date.now();
    await new Promise(resolve => setTimeout(resolve, 80));
    // The handoff drains this queue before capture. Finish an already-started
    // paste, otherwise cancellation leaves half a prompt in the old terminal.
    if (session.pty !== target || session.pendingDelete) throw new Error("Session ended before submission");
    target.write("\r"); scheduleSessionTitleGeneration(sessionId, text);
  });
  queue.tail = result;
  void result.finally(() => { if (!--queue.count) queues.delete(sessionId); }).catch(() => {});
  return result;
}

/** Block new submissions first; finish any accepted paste + Return before capture. */
export async function drainSessionChat(sessionId: string) { await queues.get(sessionId)?.tail.catch(() => {}); }
