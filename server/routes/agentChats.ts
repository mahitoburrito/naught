import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { randomUUID } from "crypto";
import { apiRoutes } from "./api";
import { sessions } from "../services/sessionManager";
import { saveState } from "../services/persistence";
import { submitSessionChat } from "../services/chatSubmission";
import { answerSpawnRequest, askToStartChats, chatsLeft, returnChatSlot, spawnRequest, takeChatSlot } from "../services/agentChats";

/**
 * What `pane chats …` talks to. An agent asks how many chats it may start,
 * the user answers in the app, and each chat it then starts is tied to the
 * chat that asked, so it can be told apart and tucked out of view.
 */
export const agentChatRoutes = new Hono();

const AGENTS: Record<string, { name: string; command: string }> = {
  claude: { name: "Claude Code", command: "claude" },
  codex: { name: "Codex", command: "codex" },
  gemini: { name: "Gemini", command: "gemini" },
};
const json = async (c: { req: { json: () => Promise<unknown> } }) => (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
const text = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";

function parentOf(sessionId: unknown) {
  const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
  return session && !session.pendingDelete ? session : undefined;
}
/** A chat this agent started, and no other. */
function childOf(parentId: unknown, id: string) {
  const child = sessions.get(id);
  return child && !child.pendingDelete && typeof parentId === "string" && child.parentSessionId === parentId ? child : undefined;
}

// The agent asks: "I need this many chats, because…".
agentChatRoutes.post("/requests", async c => {
  const body = await json(c);
  if (!parentOf(body.sessionId)) return c.json({ error: "Run this from a chat inside Pane." }, 404);
  try {
    const request = askToStartChats(body.sessionId as string, body.count, body.reason);
    return c.json({ id: request.id, status: request.status, count: request.count });
  } catch (error) { return c.json({ error: (error as Error).message }, 400); }
});

agentChatRoutes.get("/requests/:id", c => {
  const request = spawnRequest(c.req.param("id"));
  if (!request) return c.json({ error: "No such question." }, 404);
  return c.json({ id: request.id, status: request.status, count: request.count, remaining: request.remaining });
});

// The user answers, in the app. A page always says where it is from; a
// command typed in a shell does not, so an agent cannot say yes to itself by
// accident.
agentChatRoutes.post("/requests/:id/answer", async c => {
  if (!c.req.header("origin")) return c.json({ error: "Only the person using Pane can answer this." }, 403);
  const body = await json(c);
  try {
    const request = answerSpawnRequest(c.req.param("id"), body.allow === true);
    return c.json({ id: request.id, status: request.status, remaining: request.remaining });
  } catch (error) { return c.json({ error: (error as Error).message }, 409); }
});

// Start one chat, using one of the allowed ones.
agentChatRoutes.post("/", bodyLimit({ maxSize: 65536 }), async c => {
  const body = await json(c);
  const parent = parentOf(body.sessionId);
  if (!parent) return c.json({ error: "Run this from a chat inside Pane." }, 404);
  const agent = AGENTS[String(body.agent)];
  if (!agent) return c.json({ error: "Choose claude, codex or gemini." }, 400);
  const prompt = text(body.prompt, 12000);
  if (!prompt) return c.json({ error: "Give the new chat its first message." }, 400);
  const parentId = body.sessionId as string;
  if (!takeChatSlot(parentId)) return c.json({ error: "Ask first. Run: pane chats request <how many> <why>" }, 403);
  try {
    const response = await apiRoutes.request("/sessions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        agentId: String(body.agent), agentName: agent.name, command: agent.command, cwd: parent.cwd, nodeId: `node-${randomUUID()}`, reuseSetup: true,
        ...(typeof body.model === "string" && body.model ? { model: body.model } : {}),
        ...(text(body.name, 80) ? { customName: text(body.name, 80) } : {}),
        initialPrompt: prompt,
      }),
    });
    const created = await response.json() as { sessionId?: string; error?: string };
    const child = created.sessionId ? sessions.get(created.sessionId) : undefined;
    if (!response.ok || !child) { returnChatSlot(parentId); return c.json({ error: created.error || "The chat could not start." }, 400); }
    child.parentSessionId = parentId;
    saveState(sessions);
    return c.json({ id: created.sessionId, agent: body.agent, left: chatsLeft(parentId) });
  } catch (error) { returnChatSlot(parentId); return c.json({ error: (error as Error).message }, 500); }
});

// The chats this agent started.
agentChatRoutes.get("/", c => {
  const parentId = c.req.query("parent");
  if (!parentOf(parentId)) return c.json({ error: "Run this from a chat inside Pane." }, 404);
  const chats = [...sessions.entries()].filter(([, session]) => !session.pendingDelete && session.parentSessionId === parentId)
    .map(([id, session]) => ({ id, agent: session.agentId, name: session.customName || session.agentName, status: session.pty ? session.status : "stopped" }));
  return c.json({ chats, left: chatsLeft(parentId as string) });
});

// A message just sent takes a moment to show up in the conversation. Until it
// does, the answer on record belongs to the message before it.
const awaitedMessages = new Map<string, number>();
async function readChat(id: string) {
  const response = await apiRoutes.request(`/sessions/${encodeURIComponent(id)}/messages`);
  if (!response.ok) return null;
  const data = await response.json() as { messages?: { role?: string; text?: string }[]; working?: boolean | null; control?: { phase?: string; title?: string } };
  const messages = data.messages || [];
  return { ...data, messages, users: messages.filter(message => message.role === "user").length };
}

agentChatRoutes.post("/:id/send", bodyLimit({ maxSize: 65536 }), async c => {
  const body = await json(c), id = c.req.param("id");
  const child = childOf(body.sessionId, id);
  if (!child) return c.json({ error: "That is not a chat you started. See: pane chats list" }, 404);
  try {
    const before = /claude|codex/i.test(child.agentId) ? await readChat(id) : null;
    await submitSessionChat(id, body.text);
    if (before) awaitedMessages.set(id, before.users + 1);
    return c.json({ success: true });
  } catch (error) { return c.json({ error: (error as Error).message }, 409); }
});

// What the started chat last said, and whether it is still working.
agentChatRoutes.get("/:id", async c => {
  const id = c.req.param("id");
  const child = childOf(c.req.query("parent"), id);
  if (!child) return c.json({ error: "That is not a chat you started. See: pane chats list" }, 404);
  if (!/claude|codex/i.test(child.agentId)) return c.json({ id, state: child.pty ? child.status : "stopped", reply: null, note: "Pane cannot read this agent's replies yet. Only Claude and Codex chats can be read." });
  const data = await readChat(id);
  if (!data) return c.json({ id, state: "starting", reply: null });
  const messages = data.messages;
  const phase = data.control?.phase || "starting";
  const awaited = awaitedMessages.get(id);
  if (awaited && data.users < awaited && phase !== "offline" && phase !== "attention") return c.json({ id, state: "working", reply: null });
  awaitedMessages.delete(id);
  const lastUser = messages.map(message => message.role).lastIndexOf("user");
  const reply = messages.slice(lastUser + 1).filter(message => message.role === "assistant" && message.text).map(message => message.text).join("\n\n") || null;
  // Done means: it answered the last message and is taking new ones again.
  const state = phase === "offline" ? "stopped" : phase === "attention" ? "needs the user" : phase === "starting" || lastUser < 0 ? "starting"
    : data.working === true || phase === "working" || !reply ? "working" : "done";
  return c.json({ id, state, reply, ...(phase === "attention" ? { note: data.control?.title } : {}) });
});
