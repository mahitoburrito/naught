import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { homedir } from "os";
import { sessions } from "../services/sessionManager";
import { addNote, notesSince, readArchivedChat, recentNotes, removeFromLog, searchLog } from "../services/workLog";

/**
 * The work log: decisions, notes and past conversations, kept for reuse.
 * People read and search it in the app; agents with `pane log …`.
 */
export const workLogRoutes = new Hono();

// A decision or note, written from inside a chat.
workLogRoutes.post("/notes", bodyLimit({ maxSize: 65536 }), async c => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const session = typeof body.sessionId === "string" ? sessions.get(body.sessionId) : undefined;
  if (!session || session.pendingDelete) return c.json({ error: "Run this from a chat inside Pane." }, 404);
  try { return c.json(addNote(body.sessionId as string, session, body.kind, body.text, c.req.header("origin") ? "user" : "agent")); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});

// Newest first; with `since`, the notes written after that moment, oldest first.
workLogRoutes.get("/notes", c => {
  const since = c.req.query("since");
  return c.json({ notes: since !== undefined ? notesSince(Number(since) || 0, Number(c.req.query("limit")) || 10) : recentNotes(Number(c.req.query("limit")) || 50) });
});

/**
 * The team's decisions and notes, for an agent. It uses the agent key the
 * user switched on under People, never the user's own sign-in; without one
 * the agent sees this computer's log only.
 */
async function teamHits(query: string): Promise<{ id: string; kind: "decision" | "note"; sessionId: string; chat: string; agentId: string; at: number; text: string; author: string }[]> {
  try {
    const file = join(process.env.OPENUI_MULTIPLAYER_DIR || join(homedir(), ".openui-multiplayer"), "tool-identity.json");
    if (!existsSync(file)) return [];
    const identity = JSON.parse(readFileSync(file, "utf-8")) as { origin?: string; token?: string };
    const origin = new URL(String(identity.origin));
    if (!["http:", "https:"].includes(origin.protocol) || !/^[A-Za-z0-9_-]{20,}$/.test(String(identity.token))) return [];
    const response = await fetch(`${origin.origin}/api/multiplayer/log?limit=40&q=${encodeURIComponent(query)}`, { headers: { Authorization: `Bearer ${identity.token}`, Origin: origin.origin }, redirect: "error", signal: AbortSignal.timeout(4000) });
    if (!response.ok) return [];
    const { entries } = await response.json() as { entries: { id: string; kind: "decision" | "note"; text: string; chat: string; agentId: string; at: number; author: { name: string } }[] };
    return entries.map(entry => ({ id: entry.id, kind: entry.kind, sessionId: "", chat: entry.chat, agentId: entry.agentId, at: entry.at, text: entry.text, author: entry.author.name }));
  } catch { return []; }
}

// `team=1` (what `pane log search` sends) adds teammates' decisions and notes.
workLogRoutes.get("/search", async c => {
  const query = c.req.query("q") || "";
  const hits: (ReturnType<typeof searchLog>[number] & { author?: string })[] = searchLog(query, Number(c.req.query("limit")) || 20);
  if (c.req.query("team") === "1" && query.trim()) {
    const mine = new Set(hits.map(hit => hit.id).filter(Boolean));
    const others = (await teamHits(query)).filter(hit => !mine.has(hit.id));
    const rank = { decision: 0, note: 1, asked: 2, answered: 2 } as const;
    hits.push(...others);
    hits.sort((a, b) => rank[a.kind] - rank[b.kind] || b.at - a.at);
  }
  return c.json({ hits });
});

// The kept copy of one conversation, also after its chat was deleted.
workLogRoutes.get("/chats/:id", c => {
  const chat = readArchivedChat(c.req.param("id"));
  return chat ? c.json(chat) : c.json({ error: "Nothing is kept for this chat." }, 404);
});

// Removing a record is the user's call, made in the app.
workLogRoutes.delete("/chats/:id", c => {
  if (!c.req.header("origin")) return c.json({ error: "Only the person using Pane can remove a record." }, 403);
  return c.json({ removed: removeFromLog(c.req.param("id")) });
});
