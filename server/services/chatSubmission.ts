import { readAgentControl } from "./agentChatControl";
import { sessions, scheduleSessionTitleGeneration } from "./sessionManager";
import { resolveChatAttachments, withAttachmentPaths } from "./chatAttachments";
import { assertLocalChatWritable } from "./localChatFence";
import { recordPrompt } from "./sessionRecorder";

// The local composer and shared composer use the same submission path. Keep
// paste + Return together so two people cannot interleave their messages.
const queues = new Map<string, { tail: Promise<void>; count: number }>();
export function submitSessionChat(sessionId: string, input: unknown, attachments?: unknown): Promise<void> {
  const text = typeof input === "string" ? input.replace(/\r\n?/g, "\n").replace(/\0/g, "").trim() : "";
  if (!text || text.length > 12000) return Promise.reject(new Error("Use a message of 1–12,000 characters"));
  return enqueueSessionInput(sessionId, async () => {
    assertLocalChatWritable(sessionId);
    const session = sessions.get(sessionId);
    if (!session?.pty || session.isRestored || session.pendingDelete) throw new Error("Session is unavailable");
    const originalTerminal = session.pty;
    if (/codex|claude/i.test(session.agentId)) {
      const control = await readAgentControl(session);
      if (!control.canSend) throw new Error(`${control.title}. ${control.detail}`);
    }
    assertLocalChatWritable(sessionId);
    if (session.pty !== originalTerminal || session.pendingDelete || session.isRestored) throw new Error("Session changed. Try again.");
    const target = originalTerminal;
    const command = /^\/(?:[a-z][\w.:-]*(?:\s|$)|$)/i.test(text);
    const files = resolveChatAttachments(sessionId, attachments);
    if (command && (files.images.length || files.files.length)) throw new Error("Remove attachments before running a command. Your files are still in the draft.");
    const prompt = withAttachmentPaths(text, files);
    target.write(`\x1b[200~${prompt.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")}\x1b[201~`);
    session.lastInputTime = Date.now();
    session.firstInputBuffer = text === "/" ? "/" : "";
    await new Promise(resolve => setTimeout(resolve, 80));
    // The handoff drains this queue before capture. Finish an already-started
    // paste, otherwise cancellation leaves half a prompt in the old terminal.
    if (session.pty !== target || session.pendingDelete) throw new Error("Session ended before submission");
    // A bare slash opens the CLI's own catalogue, including installed skills.
    // Return would select its first entry before the user has chosen anything.
    if (text !== "/") {
      target.write("\r");
      recordPrompt(sessionId, text, command ? "command" : "chat", files.images.length + files.files.length);
    }
    if (!command) scheduleSessionTitleGeneration(sessionId, text);
  });
}

/** Settings and messages share one queue so their keystrokes cannot interleave. */
export function enqueueSessionInput<T>(sessionId: string, action: () => Promise<T>): Promise<T> {
  const queue = queues.get(sessionId) || { tail: Promise.resolve(), count: 0 };
  if (queue.count >= 8) return Promise.reject(new Error("Messages are still sending. Try again shortly."));
  queue.count++; queues.set(sessionId, queue);
  const result = queue.tail.catch(() => {}).then(action);
  queue.tail = result.then(() => {});
  // Observe both promises: queue.tail may reject before another call drains it.
  void queue.tail.catch(() => {});
  void result.finally(() => { if (!--queue.count) queues.delete(sessionId); }).catch(() => {});
  return result;
}

/** Block new submissions first; finish any accepted paste + Return before capture. */
export async function drainSessionChat(sessionId: string) { await queues.get(sessionId)?.tail.catch(() => {}); }
