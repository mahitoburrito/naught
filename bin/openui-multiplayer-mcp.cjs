#!/usr/bin/env node
"use strict";
const { createInterface } = require("node:readline");
const { tools, call } = require("./openui-multiplayer-tools.cjs");
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const respond = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
let pending = 0;
lines.on("line", async line => {
  let request;
  try {
    if (line.length > 32768) throw new Error("Request too large");
    request = JSON.parse(line);
    if (request.id === undefined) return;
    if (request.method === "initialize") { respond(request.id, { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "openui-multiplayer", version: "1.3.0" }, instructions: "You are connected to OpenUI. When the user says 'send this to Mahit', use openui_share for the exact sessions, files or folders they selected. An omitted target means the current session from openui_context. File paths must be explicit; never share the whole working folder by guessing. Saved file changes appear in OpenUI automatically. Use openui_keep_local when the user wants an ongoing local working copy, then openui_local_items for its path and sync state. A normal Download is a separate copy. Never guess a local path or transfer credentials. This means the OpenUI Shared canvas and the recipient's OpenUI inbox, not Slack or email. Never share by default. Only an owner may share. Sharing opens the exact same chat. Everyone with access can read and prompt it; there is no view-only mode. The agent retains its current access. Other sessions and host file browsing stay private. If current session context is missing, ask which session instead of guessing." }); return; }
    if (request.method === "ping") { respond(request.id, {}); return; }
    if (request.method === "tools/list") { respond(request.id, { tools }); return; }
    if (request.method !== "tools/call") throw new Error("Unknown method");
    if (pending >= 8) throw new Error("Too many pending tool calls");
    pending++;
    try { const data = await call(request.params.name, request.params.arguments || {}); respond(request.id, { content: [{ type: "text", text: JSON.stringify(data) }] }); }
    catch (error) { respond(request.id, { isError: true, content: [{ type: "text", text: error.message }] }); }
    finally { pending--; }
  } catch (error) { if (request?.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32600, message: error.message } }) + "\n"); }
});
