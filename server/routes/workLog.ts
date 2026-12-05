import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { sessions } from "../services/sessionManager";
import { addNote, readArchivedChat, recentNotes, removeFromLog, searchLog } from "../services/workLog";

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

workLogRoutes.get("/notes", c => c.json({ notes: recentNotes(Number(c.req.query("limit")) || 50) }));

workLogRoutes.get("/search", c => c.json({ hits: searchLog(c.req.query("q"), Number(c.req.query("limit")) || 20) }));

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
