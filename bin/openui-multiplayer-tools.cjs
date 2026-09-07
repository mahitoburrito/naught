"use strict";
const { readFileSync, lstatSync } = require("node:fs");
const { join } = require("node:path");
const { homedir } = require("node:os");
const { createHash } = require("node:crypto");

const string = description => ({ type: "string", description });
const tool = (name, description, properties = {}, required = []) => ({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } });
const sessionId = string("The exact visible session ID returned by session_list.");
const tools = [
  tool("openui_context", "Identify the current OpenUI session so 'this session' is unambiguous. Use before sending a session when its ID is not given. Never guess from another session's title."),
  tool("openui_send_session", "In OpenUI, 'send this to Mahit', 'share this session', or 'put this in our shared workspace' means THIS tool, not Slack or email. Shares only the chosen session with the named person, puts it in the Shared area on both canvases, and adds an OpenUI notification. Sessions remain private until the user asks. Omit sessionId to use the current OpenUI session. For a local laptop session, supply a short task note and name: only that note goes into a fresh isolated shared session; no laptop files, credentials, live terminal or full transcript are copied. Watch is the default; choose control only if the user asks to let them work in it.", {
    sessionId: string("Optional exact session ID; defaults to the current OpenUI session from openui_context."),
    with: string("Exact teammate username or member ID, e.g. mahit"),
    permission: { type: "string", enum: ["view", "control"], default: "view" },
    message: string("A short handoff note. Required for a local session. Include only task context the user wants to send; never credentials."),
    name: string("Title for the shared handoff; required for a local session."),
    agent: { type: "string", enum: ["claude", "codex"], default: "codex" },
  }, ["with"]),
  tool("openui_inbox", "Read your OpenUI session notifications. Includes only sessions you can still access; use their sessionId to open them."),
  tool("session_list", "List only your sessions and those explicitly shared with you."),
  tool("member_list", "List workspace people without exposing their private sessions or preferences."),
  tool("session_create", "Create a private isolated agent workspace for yourself or a teammate. Creating for a teammate gives you no access until they share it back.", { name: string("Session title"), agent: { type: "string", enum: ["claude", "codex"] }, for: string("Optional exact username or member ID") }, ["name", "agent"]),
  tool("session_share", "Share one session you own. Watch reveals its history; control also reveals files and credentials inside that sandbox. Never share without the user's instruction.", { sessionId, with: string("Exact username or member ID"), permission: { type: "string", enum: ["view", "control"] } }, ["sessionId", "with", "permission"]),
  tool("session_revoke", "Remove one person's access to a session you own and disconnect them immediately.", { sessionId, with: string("Exact username or member ID") }, ["sessionId", "with"]),
  tool("session_rename", "Rename one session you own.", { sessionId, name: string("New title") }, ["sessionId", "name"]),
  tool("session_pause", "Pause or resume one session you own without deleting its files.", { sessionId, paused: { type: "boolean" } }, ["sessionId", "paused"]),
  tool("session_input", "Send text to a session you own or may control. Fails while a person has control. Use only for the user's requested work.", { sessionId, text: string("Terminal text"), submit: { type: "boolean", default: false } }, ["sessionId", "text"]),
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
    sendTool: "openui_send_session",
    instructions: "Send this to a teammate means OpenUI sharing plus an inbox notification. Local sessions send only an explicit task note to a fresh sandbox. If currentSessionId is null, ask which session; never guess or use the most recent one.",
  };
  if (name === "openui_send_session" && !args.sessionId && !currentId) throw new Error("No current OpenUI session. Ask which session to send, then supply its exact ID from session_list.");
  const auth = identity();
  async function request(path, method = "GET", body) {
    const response = await fetch(`${auth.origin}/api/multiplayer${path}`, { method, headers: { Authorization: `Bearer ${auth.token}`, ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(60000), redirect: "error" });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`); return result;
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
    case "openui_inbox": return request("/notifications");
    case "openui_send_session": {
      const sourceId = args.sessionId || currentId;
      const userId = await member(args.with);
      const permission = args.permission ?? "view";
      if (/^mp-[a-f0-9-]{36}$/.test(sourceId)) return request(`/sessions/${sourceId}/send`, "POST", { userId, permission, message: args.message ?? "" });
      if (sourceId !== currentId || !currentId) throw new Error("Only the current local session can create a handoff. Use openui_context to check it.");
      if (!args.message?.trim() || !args.name?.trim()) throw new Error("Give the local session a short name and task note. Only that note will be copied; the laptop terminal stays private.");
      const handoffKey = createHash("sha256").update(JSON.stringify([sourceId, userId, args.name, args.message, args.agent ?? "codex", permission])).digest("hex");
      return request("/handoffs", "POST", { userId, permission, name: args.name, message: args.message, agent: args.agent ?? "codex", handoffKey });
    }
    case "session_list": return request("/sessions");
    case "member_list": return request("/members");
    case "session_create": return request("/sessions", "POST", { name: args.name, agent: args.agent, userId: args.for ? await member(args.for) : undefined });
    case "session_share": return request(`/sessions/${id}/shares/${await member(args.with)}`, "PUT", { permission: args.permission });
    case "session_revoke": return request(`/sessions/${id}/shares/${await member(args.with)}`, "DELETE");
    case "session_rename": return request(`/sessions/${id}`, "PATCH", { name: args.name });
    case "session_pause": return request(`/sessions/${id}`, "PATCH", { paused: args.paused });
    case "session_input": return request(`/sessions/${id}/input`, "POST", { text: args.text, submit: args.submit === true });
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
