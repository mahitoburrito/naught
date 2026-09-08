"use strict";
const { readFileSync, lstatSync } = require("node:fs");
const { join } = require("node:path");
const { homedir } = require("node:os");

const string = description => ({ type: "string", description });
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } });
const sessionId = string("The exact visible session ID returned by session_list.");
const tools = [
  tool("openui_context", "Identify the current OpenUI session so 'this session' is unambiguous. Use before sending a session when its ID is not given. Never guess from another session's title."),
  tool("openui_share", "Share selected OpenUI sessions, files or folders with named teammates and notify their OpenUI inbox. Use for 'send this PDF/folder/chat to Mahit'. Private by default. A file shares only that file; a folder includes eligible later additions. Recipients see saved versions automatically and can use Keep in sync for ongoing local file sync. Never choose a whole folder when the user names one file, and never infer a path from the agent's working directory. Omit items only to share the current session.", {
    items: { type: "array", minItems: 1, maxItems: 12, items: { type: "object", properties: { kind: { type: "string", enum: ["session", "file", "folder"] }, id: string("Exact existing OpenUI item/session ID. For a local session, omit to use the current session."), path: string("Exact absolute path for a new local file or folder. Never use together with id.") }, required: ["kind"], additionalProperties: false } },
    with: { type: "array", minItems: 1, maxItems: 12, items: string("Exact teammate username or member ID, e.g. mahit") },
    message: string("Optional note for the recipients."),
  }, ["with"]),
  tool("item_list", "List only your OpenUI files/folders and those shared with you. Does not browse a host filesystem."),
  tool("openui_keep_local", "Keep an explicitly shared file or folder on THIS computer with ongoing two-way sync. Use when the user asks to work on a shared item locally. Requires the Manage agent action. The desktop handles its one-time browser connection; never request or copy passwords or API keys. Does not move an agent session or execute downloaded files. Returns quickly; use openui_local_items to find the local path and connection state.", { id: string("Exact shared item ID"), origin: string("Optional exact OpenUI gateway origin from the item's localSync metadata; defaults to your agent identity's origin") }, ["id"]),
  tool("openui_local_items", "List this computer's kept OpenUI items with their local paths, sync state and conflicts. Use this to find the user's local working copy instead of guessing a path."),
  tool("item_read", "Read a shared file's text or list a shared folder. Only the explicitly shared item is accessible.", { id: string("Exact item ID from item_list"), path: string("For a folder, exact relative file path from its returned entries. Omit to list its files.") }, ["id"]),
  tool("item_remove", "Remove a file or folder you own from OpenUI and end its shares. The original files stay on disk.", { id: string("Exact item ID from item_list") }, ["id"]),
  tool("openui_revoke", "Stop one person's future access to a session, file or folder you own. Copies already downloaded remain theirs.", { id: string("Exact OpenUI item or session ID"), with: string("Exact username or member ID") }, ["id", "with"]),
  tool("openui_send_session", "Share the SAME OpenUI chat with a named teammate, place it on the Shared canvas, and notify their OpenUI inbox. Share once: future replies keep syncing, including after reconnect. Everyone with access can read and prompt this agent. For an original local Codex chat, this returns a pending preparation: its owner chooses a protected project and signs in before access and the invite are sent. Do not report a pending share as delivered. This does not copy project files to the teammate; other sessions and the rest of the host files remain private. Use when the user says 'send this to Mahit'. Never share by default. Omit sessionId to use the current OpenUI session.", {
    sessionId: string("Optional exact session ID; defaults to this OpenUI session."),
    with: string("Exact teammate username or member ID, e.g. mahit"),
    message: string("Optional note in their OpenUI notification."),
  }, ["with"]),
  tool("openui_inbox", "Read your OpenUI session notifications. Includes only sessions you can still access; use their sessionId to open them."),
  tool("session_list", "List only your sessions and those explicitly shared with you."),
  tool("member_list", "List workspace people without exposing their private sessions or preferences."),
  tool("session_create", "Create a private isolated agent workspace for yourself or a teammate. Creating for a teammate gives you no access until they share it back.", { name: string("Session title"), agent: { type: "string", enum: ["claude", "codex"] }, for: string("Optional exact username or member ID") }, ["name", "agent"]),
  tool("session_share", "Share this same chat with a teammate. They can read and prompt. Use only when the user asks.", { sessionId, with: string("Exact username or member ID") }, ["sessionId", "with"]),
  tool("session_revoke", "Remove one person's access to a session you own and disconnect them immediately.", { sessionId, with: string("Exact username or member ID") }, ["sessionId", "with"]),
  tool("session_rename", "Rename one session you own.", { sessionId, name: string("New title") }, ["sessionId", "name"]),
  tool("session_pause", "Pause or resume one session you own without deleting its files.", { sessionId, paused: { type: "boolean" } }, ["sessionId", "paused"]),
  tool("session_input", "Prompt a visible shared chat using the same agent. Use only for the user's requested work.", { sessionId, text: string("Chat message"), submit: { type: "boolean", default: false } }, ["sessionId", "text"]),
  tool("session_delete", "Delete a session you own, including its sandbox files and login. Requires explicit user instruction; cannot be undone.", { sessionId, confirmDelete: { type: "boolean", const: true } }, ["sessionId", "confirmDelete"]),
  tool("preferences_get", "Get your own appearance and agent defaults."),
  tool("preferences_set", "Update your own appearance and future-session instructions; nobody else's settings change.", { theme: { type: "string", enum: ["dark", "light"] }, fontSize: { type: "integer", minimum: 11, maximum: 24 }, instructions: string("Instructions for new sessions"), model: string("Agent model, or empty for default") }, ["theme", "fontSize", "instructions", "model"]),
  tool("canvas_layout", "Move visible session cards on your own canvas only.", { positions: { type: "object", additionalProperties: { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"], additionalProperties: false } } }, ["positions"]),
];
function identity() {
  const path = process.env.OPENUI_MULTIPLAYER_IDENTITY || join(homedir(), ".openui-multiplayer", "tool-identity.json");
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) throw new Error("Agent identity must be a private file owned by you");
  const value = JSON.parse(readFileSync(path, "utf8"));
  const url = new URL(value.origin);
  if (url.origin !== value.origin || (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)))) throw new Error("Use HTTPS or localhost for the workspace address");
  if (typeof value.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value.token)) throw new Error("Invalid agent identity");
  return value;
}
async function call(name, args = {}) {
  if (!tools.some(tool => tool.name === name)) throw new Error("Unknown multiplayer tool");
  const currentId = process.env.OPENUI_MULTIPLAYER_SESSION_ID || process.env.OPENUI_SESSION_ID;
  if (name === "openui_context") return {
    app: "OpenUI", currentSessionId: currentId || null,
    kind: currentId ? currentId.startsWith("mp-") ? "isolated" : "local" : "unknown",
    sendTool: "openui_send_session", shareTool: "openui_share", keepTool: "openui_keep_local", localFilesTool: "openui_local_items",
    instructions: "Send this to a teammate means OpenUI sharing plus an inbox notification. Sharing opens the same conversation and keeps new replies in sync; anyone with access can prompt. Do not resend after each change. An original local chat first needs its owner's protected project setup. The agent runs on the computer shown in the chat; Run here moves it to your chosen local project. Sharing a chat does not copy its project files. If currentSessionId is null, ask which session; never guess or use the most recent one.",
  };
  if (name === "openui_send_session" && !args.sessionId && !currentId) throw new Error("No current OpenUI session. Ask which session to send, then supply its exact ID from session_list.");
  const auth = identity();
  async function request(path, method = "GET", body) {
    const response = await fetch(`${auth.origin}/api/multiplayer${path}`, { method, headers: { Authorization: `Bearer ${auth.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000), redirect: "error" });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`); return result;
  }
  async function publishLocalItem(body) {
    const remote = !["localhost", "127.0.0.1"].includes(new URL(auth.origin).hostname);
    const desktop = auth.desktopOrigin || (remote ? `http://localhost:${Number(process.env.OPENUI_PORT || 6968)}` : null);
    if (!desktop) return request("/items/publish", "POST", body);
    const url = new URL(desktop);
    if (url.origin !== desktop || url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Open the local OpenUI desktop to share this file");
    const response = await fetch(`${desktop}/api/file-sync/publish`, { method: "POST", headers: { Origin: desktop, Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ ...body, origin: auth.origin }), signal: AbortSignal.timeout(120000), redirect: "error" });
    const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not share this local item"); return data;
  }
  async function shareLocalSession(localId, body) {
    const remote = !["localhost", "127.0.0.1"].includes(new URL(auth.origin).hostname);
    const desktop = auth.desktopOrigin || (remote ? `http://localhost:${Number(process.env.OPENUI_PORT || 6968)}` : null);
    if (!desktop) return request(`/local-sessions/${encodeURIComponent(localId)}/share`, "POST", body);
    const url = new URL(desktop);
    if (url.origin !== desktop || url.protocol !== "http:" || !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("Open your local OpenUI desktop to share this chat");
    const response = await fetch(`${desktop}/api/local-session-share`, { method: "POST", headers: { Origin: desktop, Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ ...body, localId, origin: auth.origin }), signal: AbortSignal.timeout(60000), redirect: "error" });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not share this local chat"); return result;
  }
  if (["openui_keep_local", "openui_local_items"].includes(name)) {
    const port = Number(process.env.OPENUI_PORT || 6968);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid local OpenUI port");
    const me = await request("/me");
    const intent = name === "openui_keep_local" ? await request("/native-copy-intents", "POST", { id: args.id }) : null;
    if (args.origin && ![auth.origin, intent?.origin].includes(args.origin)) throw new Error("Choose an item from this OpenUI connection");
    const origin = `http://localhost:${port}`;
    const input = intent ? { origin: intent.origin, id: intent.id } : undefined;
    if (input && !/^item-[a-f0-9-]{36}$/.test(input.id || "")) throw new Error("Choose an exact shared item ID");
    const response = await fetch(`${origin}/api/file-sync${input ? "/keep" : ""}`, { method: input ? "POST" : "GET", headers: { Origin: origin, "Content-Type": "application/json" }, body: input ? JSON.stringify(input) : undefined, signal: AbortSignal.timeout(5000), redirect: "error" });
    const result = await response.json();
    if (!response.ok || (!input && !result.enabled)) throw new Error(result.error || "Open the OpenUI desktop app to keep local copies");
    return input ? result : { items: result.items.filter(item => item.userId === me.user.id && [auth.origin, me.publicOrigin].includes(item.origin)) };
  }
  async function member(value) {
    if (typeof value !== "string" || !value.trim()) throw new Error("Choose an exact username or member ID");
    const users = await request("/members");
    const matches = users.filter(user => user.id === value || user.username.toLowerCase() === value.toLowerCase());
    if (matches.length !== 1) throw new Error("Member not found; use member_list for exact usernames and IDs");
    return matches[0].id;
  }
  const id = args.sessionId;
  if (name.startsWith("session_") && !["session_list", "session_create"].includes(name) && !/^mp-[a-f0-9-]{36}$/.test(id || "")) throw new Error("Choose a visible session ID");
  switch (name) {
    case "item_list": return request("/items");
    case "item_remove": {
      if (!/^item-[a-f0-9-]{36}$/.test(args.id || "")) throw new Error("Choose an exact item ID from item_list");
      return request(`/items/${args.id}`, "DELETE");
    }
    case "item_read": {
      if (!/^item-[a-f0-9-]{36}$/.test(args.id || "")) throw new Error("Choose an exact item ID from item_list");
      const item = await request(`/items/${args.id}`);
      const path = args.path || (item.kind === "file" ? item.name : null);
      return path ? request(`/items/${args.id}/preview?path=${encodeURIComponent(path)}`) : item;
    }
    case "openui_revoke": {
      if (!/^(mp|item)-[a-f0-9-]{36}$/.test(args.id || "")) throw new Error("Choose an exact OpenUI item or session ID");
      return request(`/${args.id.startsWith("item-") ? "items" : "sessions"}/${args.id}/shares/${await member(args.with)}`, "DELETE");
    }
    case "openui_share": {
      if (!Array.isArray(args.with) || !args.with.length || args.with.length > 12) throw new Error("Choose named teammates");
      const selected = args.items ?? [{ kind: "session", id: currentId }];
      if (!Array.isArray(selected) || !selected.length || selected.length > 12) throw new Error("Choose 1–12 exact items");
      // Validate the entire request before any invitation is sent.
      for (const item of selected) {
        if (!item || !["session", "file", "folder"].includes(item.kind) || (item.id && item.path)) throw new Error("Choose a kind and either an exact ID or path");
        if (item.kind === "session") {
          const id = item.id || currentId;
          if (item.path || !id || (id !== currentId && !/^mp-[a-f0-9-]{36}$/.test(id))) throw new Error("Choose the exact session. Do not guess a recent session.");
        } else if (item.id ? !/^item-[a-f0-9-]{36}$/.test(item.id) : typeof item.path !== "string" || !require("node:path").isAbsolute(item.path)) throw new Error("Choose an exact item ID or absolute file/folder path");
      }
      const recipients = [...new Set(await Promise.all(args.with.map(member)))];
      const results = [];
      for (const item of selected) for (const userId of recipients) {
        try {
          let path, body = { userId, message: args.message ?? "" };
          if (item.kind === "session") {
            const id = item.id || currentId;
            if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid current session ID");
            path = id.startsWith("mp-") ? `/sessions/${id}/send` : `/local-sessions/${id}/share`;
          } else if (item.id) {
            const existing = await request(`/items/${item.id}`);
            if (existing.kind !== item.kind) throw new Error("The item kind does not match");
            path = `/items/${item.id}/send`;
          } else { path = "/items/publish"; body = { ...body, path: item.path, kind: item.kind }; }
          results.push({ ok: true, ...await (path === "/items/publish" ? publishLocalItem(body) : path.startsWith("/local-sessions/") ? shareLocalSession(item.id || currentId, body) : request(path, "POST", body)) });
        } catch (error) { results.push({ ok: false, item, recipientId: userId, error: error.message }); }
      }
      return { shared: results.filter(item => item.ok), failed: results.filter(item => !item.ok) };
    }
    case "openui_inbox": return request("/notifications");
    case "openui_send_session": {
      const sourceId = args.sessionId || currentId;
      const userId = await member(args.with);
      if (/^mp-[a-f0-9-]{36}$/.test(sourceId)) return request(`/sessions/${sourceId}/send`, "POST", { userId, message: args.message ?? "" });
      if (sourceId !== currentId || !currentId) throw new Error("Only the current local session can be shared. Use openui_context to check it.");
      if (!/^[A-Za-z0-9_-]+$/.test(sourceId)) throw new Error("Invalid current session ID");
      return shareLocalSession(sourceId, { userId, message: args.message ?? "" });
    }
    case "session_list": return request("/sessions");
    case "member_list": return request("/members");
    case "session_create": return request("/sessions", "POST", { name: args.name, agent: args.agent, userId: args.for ? await member(args.for) : undefined });
    case "session_share": return request(`/sessions/${id}/shares/${await member(args.with)}`, "PUT", { permission: "prompt" });
    case "session_revoke": return request(`/sessions/${id}/shares/${await member(args.with)}`, "DELETE");
    case "session_rename": return request(`/sessions/${id}`, "PATCH", { name: args.name });
    case "session_pause": return request(`/sessions/${id}`, "PATCH", { paused: args.paused });
    case "session_input": return request(`/sessions/${id}/prompt`, "POST", { text: args.text });
    case "session_delete": if (args.confirmDelete !== true) throw new Error("Confirm deletion explicitly"); return request(`/sessions/${id}`, "DELETE");
    case "preferences_get": { const me = await request("/me"); return me.preferences; }
    case "preferences_set": return request("/preferences", "PUT", args);
    case "canvas_layout": return request("/layout", "PUT", { positions: args.positions });
  }
}
async function run(argv) {
  const args = argv.filter(arg => arg !== "--json");
  if (!args.length || ["help", "--help", "tools"].includes(args[0])) { process.stdout.write(JSON.stringify({ tools }, null, 2) + "\n"); return; }
  const name = args[0].replaceAll(".", "_");
  const input = args[1] ? JSON.parse(args[1]) : {};
  if (args.length > 2) throw new Error("Use: openui-control multiplayer TOOL_NAME '{JSON arguments}'");
  process.stdout.write(JSON.stringify({ ok: true, data: await call(name, input) }) + "\n");
}
module.exports = { tools, call, run };
