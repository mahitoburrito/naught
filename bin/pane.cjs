#!/usr/bin/env node
// `pane chats …`: how an agent running inside Pane starts and steers other
// chats. It first says how many it needs; the person using Pane allows it or
// not. Pane puts this command on the PATH of every agent it starts.
"use strict";

const HELP = `pane chats: start and steer other agents from this chat.

Ask first. Say how many chats you need and why, and wait for the answer:

  pane chats request <how many> <why, in a few words>

Then, with what you were allowed:

  pane chats start <claude|codex|gemini> [--model <id>] [--name <title>] <first message>
      Starts one chat in this chat's folder and prints its id.
  pane chats wait <id> [--timeout <seconds>]
      Waits until that chat has answered, then prints the answer.
  pane chats read <id>
      Prints its state (starting, working, done, needs the user, stopped) and its last answer.
  pane chats send <id> <message>
      Sends it another message. Use wait or read for the answer.
  pane chats list
      The chats you started, and how many more you may start.

Each start uses one allowed chat. For more, ask again.
Pane can read answers from Claude and Codex chats. A Gemini chat can be started and sent messages, but not read.
`;

function fail(message, code = 1) { console.error(message); process.exit(code); }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const port = Number(process.env.OPENUI_PORT);
const sessionId = process.env.OPENUI_SESSION_ID;

async function api(path, method = "GET", body) {
  if (!sessionId || !Number.isInteger(port) || port < 1 || port > 65535) fail("pane only works inside a chat that Pane started.");
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/api${path}`, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30_000) });
  } catch { fail("Pane is not answering. Is it still open?"); }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) fail(data.error || `Pane refused (${response.status}).`);
  return data;
}
const call = (path, method, body) => api(`/agent-chats${path}`, method, body);
/** Pulls `--flag value` out of the arguments; the rest stay in order. */
function flag(args, name) {
  const at = args.indexOf(`--${name}`);
  if (at < 0) return undefined;
  const [, value] = args.splice(at, 2);
  if (value === undefined) fail(`--${name} needs a value.`);
  return value;
}
const parent = () => `?parent=${encodeURIComponent(sessionId)}`;
function show(chat) {
  console.log(`state: ${chat.state}${chat.note ? ` (${chat.note})` : ""}`);
  if (chat.reply) console.log(`\n${chat.reply}`);
}

async function chats(args) {
  const [action, ...rest] = args;
  if (action === "request") {
    const count = Number(rest[0]);
    if (!Number.isInteger(count)) fail("Say how many chats you need: pane chats request 2 compare two fixes");
    const asked = await call("/requests", "POST", { sessionId, count, reason: rest.slice(1).join(" ") });
    console.error(`Asked to start ${count} chat${count === 1 ? "" : "s"}. Waiting for the answer in Pane…`);
    for (const end = Date.now() + 15 * 60_000; Date.now() < end;) {
      const answer = await call(`/requests/${asked.id}`);
      if (answer.status === "approved") { console.log(`Allowed: you may start ${answer.remaining} chat${answer.remaining === 1 ? "" : "s"}.`); return; }
      if (answer.status === "denied") fail("Not allowed. Do the work in this chat instead, or ask the user what they would like.", 2);
      await sleep(1000);
    }
    fail("No answer yet. Tell the user you are waiting for them to allow it in Pane, then ask again.", 3);
  }
  if (action === "start") {
    const model = flag(rest, "model"), name = flag(rest, "name");
    const [agent, ...words] = rest;
    if (!["claude", "codex", "gemini"].includes(agent) || !words.length) fail("Use: pane chats start <claude|codex|gemini> [--model <id>] [--name <title>] <first message>");
    const started = await call("", "POST", { sessionId, agent, model, name, prompt: words.join(" ") });
    console.log(started.id);
    console.error(`Started. ${started.left} more allowed. Next: pane chats wait ${started.id}`);
    return;
  }
  if (action === "list") {
    const { chats: list, left } = await call(parent());
    for (const chat of list) console.log(`${chat.id}\t${chat.agent}\t${chat.status}\t${chat.name}`);
    console.error(`${list.length ? "" : "No chats started yet. "}You may start ${left} more.`);
    return;
  }
  if (action === "send") {
    const [id, ...words] = rest;
    if (!id || !words.length) fail("Use: pane chats send <id> <message>");
    await call(`/${encodeURIComponent(id)}/send`, "POST", { sessionId, text: words.join(" ") });
    console.error(`Sent. Next: pane chats wait ${id}`);
    return;
  }
  if (action === "read") {
    if (!rest[0]) fail("Use: pane chats read <id>");
    show(await call(`/${encodeURIComponent(rest[0])}${parent()}`));
    return;
  }
  if (action === "wait") {
    const seconds = Number(flag(rest, "timeout") || 600);
    if (!rest[0] || !(seconds > 0)) fail("Use: pane chats wait <id> [--timeout <seconds>]");
    let chat;
    for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
      chat = await call(`/${encodeURIComponent(rest[0])}${parent()}`);
      // Nothing more will come without a person: say so instead of waiting it out.
      if (chat.state === "done" || chat.state === "stopped" || chat.state === "needs the user" || chat.reply === null && chat.note) { show(chat); process.exit(chat.state === "done" ? 0 : 4); }
      await sleep(2000);
    }
    show(chat); fail(`Still ${chat.state} after ${seconds}s. Wait again, or read what it has so far.`, 3);
  }
  console.log(HELP);
  process.exit(action && action !== "help" && action !== "--help" ? 1 : 0);
}

const LOG_HELP = `pane log: the team's record of decisions and past work.

Write down what was decided, in one or two plain sentences with the reason:

  pane log decision <what was decided, and why>
  pane log note <anything worth finding again>

Look before you start, so old work is reused instead of redone:

  pane log search <words>
      Past decisions, notes and conversations that contain every word.
      Teammates' decisions and notes are included when the user has
      switched on agent tools under People; their chats never are.
  pane log recent [how many]
      The latest decisions and notes.
`;
const day = at => new Date(at).toISOString().slice(0, 10);
async function log(args) {
  const [action, ...rest] = args;
  if (action === "decision" || action === "note") {
    if (!rest.length) fail(`Use: pane log ${action} <text>`);
    await api("/worklog/notes", "POST", { sessionId, kind: action, text: rest.join(" ") });
    console.error(`Saved to the work log as a ${action}.`);
    return;
  }
  if (action === "search") {
    if (!rest.length) fail("Use: pane log search <words>");
    const { hits } = await api(`/worklog/search?team=1&q=${encodeURIComponent(rest.join(" "))}`);
    for (const hit of hits) console.log(`[${hit.kind}] ${day(hit.at)} · ${hit.author ? `${hit.author} · ` : ""}${hit.chat}\n${hit.text}\n`);
    console.error(hits.length ? `${hits.length} found.` : "Nothing found. Try fewer or different words.");
    return;
  }
  if (action === "recent") {
    const { notes } = await api(`/worklog/notes?limit=${Number(rest[0]) > 0 ? Number(rest[0]) : 20}`);
    for (const note of notes) console.log(`[${note.kind}] ${day(note.at)} · ${note.chat}\n${note.text}\n`);
    console.error(notes.length ? `${notes.length} shown.` : "No decisions or notes yet.");
    return;
  }
  console.log(LOG_HELP);
  process.exit(action && action !== "help" && action !== "--help" ? 1 : 0);
}

const [area, ...rest] = process.argv.slice(2);
if (area === "chats") chats(rest).catch(error => fail(error?.message || String(error)));
else if (area === "log") log(rest).catch(error => fail(error?.message || String(error)));
else { console.log(`${HELP}\n${LOG_HELP}`); process.exit(area && area !== "help" && area !== "--help" ? 1 : 0); }
