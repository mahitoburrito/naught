import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { parseCodexConversation, parseClaudeConversation } = require("../dist/electron/server/services/chatTranscript.js");
const jsonl = (records) => records.map((record) => JSON.stringify(record)).join("\n");
const item = (payload, timestamp = "2026-09-06T00:00:00Z") => ({ type: "response_item", payload, timestamp });

test("Codex IDs survive rolling transcript windows", () => {
  const msg = item({ type: "message", role: "assistant", content: [{ type: "output_text", text: "Hello" }] });
  const prefix = { type: "event_msg", payload: { type: "task_started" } };
  assert.equal(parseCodexConversation(jsonl([msg])).messages[0].id, parseCodexConversation(jsonl([prefix, prefix, msg])).messages[0].id);
});
test("Codex tool input and output stay paired, including structured errors", () => {
  const parsed = parseCodexConversation(jsonl([
    item({ type: "function_call", call_id: "call-a", name: "exec_command", arguments: '{"cmd":"test"}' }),
    item({ type: "function_call", call_id: "call-b", name: "search", arguments: '{"q":"test"}' }),
    item({ type: "function_call_output", call_id: "call-b", output: '{"isError":true}' }),
    item({ type: "function_call_output", call_id: "call-a", output: '{"exit_code":0,"output":"ok"}' }),
  ]));
  assert.equal(parsed.messages[0].toolStatus, "complete");
  assert.match(parsed.messages[0].toolInput, /cmd/);
  assert.equal(parsed.messages[1].toolStatus, "error");
});
test("Aborted turns do not leave tool cards running forever", () => {
  const parsed = parseCodexConversation(jsonl([
    item({ type: "function_call", call_id: "a", name: "exec_command" }),
    { type: "event_msg", payload: { type: "turn_aborted" } },
  ]));
  assert.equal(parsed.working, false);
  assert.equal(parsed.messages[0].toolStatus, "interrupted");
});
test("partial JSON lines do not break earlier messages", () => {
  const parsed = parseCodexConversation(jsonl([item({ type: "message", role: "user", content: [{ type: "input_text", text: "hello" }] })]) + '\n{"type":');
  assert.equal(parsed.messages[0].text, "hello");
});
test("Claude tool errors preserve inputs and output", () => {
  const parsed = parseClaudeConversation(jsonl([
    { type: "assistant", uuid: "a", message: { content: [{ type: "tool_use", id: "t", name: "Read", input: { path: "missing" } }] } },
    { type: "user", uuid: "b", message: { content: [{ type: "tool_result", tool_use_id: "t", is_error: true, content: "Not found" }] } },
  ]));
  assert.equal(parsed[0].toolStatus, "error");
  assert.equal(parsed[0].toolOutput, "Not found");
});

test("Claude narration stays before the tool it introduces", () => {
  const parsed = parseClaudeConversation(jsonl([{ type: "assistant", uuid: "a", message: { content: [
    { type: "text", text: "I will read the file." },
    { type: "tool_use", id: "t", name: "Read", input: { path: "test.ts" } },
  ] } }]));
  assert.equal(parsed[0].text, "I will read the file.");
  assert.equal(parsed[1].toolName, "Read");
});
test("large outputs visibly report truncation", () => {
  const parsed = parseCodexConversation(jsonl([
    item({ type: "function_call", call_id: "a", name: "exec_command" }),
    item({ type: "function_call_output", call_id: "a", output: "x".repeat(50000) }),
  ]));
  assert.match(parsed.messages[0].toolOutput, /\[truncated\]$/);
});

const { saveChatImage, resolveChatImages, readChatImage, withImagePaths, decorateChatImages } = require("../dist/electron/server/services/chatAttachments.js");
const { rmSync } = await import("node:fs");
const { dirname } = await import("node:path");
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
test("image upload validates bytes, scopes reads to the session, and survives transcript sync", async () => {
  const session = `image-test-${Date.now()}`;
  const image = await saveChatImage(session, new File([png], "test.png", { type: "image/png" }));
  try {
    assert.deepEqual(resolveChatImages(session, [image.id]), [image.filePath]);
    assert.equal(readChatImage(session, image.id).type, "image/png");
    assert.throws(() => resolveChatImages("other-session", [image.id]), /no longer available/);
    assert.throws(() => readChatImage(session, "../../state.json"), /not found/);
    const decorated = decorateChatImages(session, [{ role: "user", text: withImagePaths("Look here", [image.filePath]) }]);
    assert.equal(decorated[0].text, "Look here");
    assert.equal(decorated[0].attachments[0].id, image.id);
    assert.equal(decorateChatImages("other-session", [{ role: "user", text: withImagePaths("Hello", [image.filePath]) }])[0].attachments, undefined);
    await assert.rejects(saveChatImage(session, new File(["<script>"], "fake.png", { type: "image/png" })), /Choose a PNG/);
    await assert.rejects(saveChatImage(session, new File([png], "wrong.jpg", { type: "image/jpeg" })), /Choose a PNG/);
  } finally { rmSync(dirname(image.filePath), { recursive: true, force: true }); }
});

test("Codex separates public progress and final text, preserving measured turn time", () => {
  const parsed = parseCodexConversation(jsonl([
    { type: "event_msg", timestamp: "2026-10-25T10:00:00Z", payload: { type: "task_started", turn_id: "turn-a" } },
    item({ type: "message", role: "user", content: "Read the file" }),
    item({ type: "message", role: "assistant", phase: "commentary", content: "Reading it now" }),
    item({ type: "message", role: "assistant", channel: "analysis", content: "private reasoning" }),
    item({ type: "reasoning", summary: [{ text: "private reasoning" }] }),
    item({ type: "message", role: "assistant", phase: "final_answer", content: "Lavender" }),
    { type: "event_msg", timestamp: "2026-10-25T10:01:05Z", payload: { type: "task_complete", turn_id: "turn-a", duration_ms: 65000 } },
    { type: "event_msg", timestamp: "2026-10-25T10:05:00Z", payload: { type: "task_started", turn_id: "turn-b" } },
    item({ type: "message", role: "user", content: "Next task" }),
  ]));
  assert.deepEqual(parsed.messages.map(m => m.text), ["Read the file", "Reading it now", "Lavender", "Next task"]);
  assert.equal(parsed.messages[1].phase, "commentary");
  assert.equal(parsed.messages[2].phase, "final");
  assert.equal(parsed.messages[1].turn.durationMs, 65000);
  assert.equal(parsed.messages[2].turn.status, "complete");
  assert.equal(parsed.messages[3].turn.status, "working");
  assert.equal(parsed.messages[3].turn.durationMs, undefined);
  assert.equal(parsed.working, true);
});

test("Claude keeps tool results in their turn and excludes thinking blocks", () => {
  const parsed = parseClaudeConversation(jsonl([
    { type: "user", uuid: "u", timestamp: "2026-10-25T10:00:00Z", message: { content: "Read the file" } },
    { type: "assistant", uuid: "a", timestamp: "2026-10-25T10:00:01Z", message: { content: [
      { type: "thinking", thinking: "private reasoning" }, { type: "text", text: "Reading it now" },
      { type: "tool_use", id: "t", name: "Read", input: { path: "sample.txt" } },
    ] } },
    { type: "user", uuid: "result", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "Lavender" }] } },
    { type: "assistant", uuid: "final", timestamp: "2026-10-25T10:00:04Z", message: { stop_reason: "end_turn", content: [{ type: "text", text: "Lavender" }] } },
  ]));
  assert.equal(parsed.length, 4);
  assert.equal(parsed[1].phase, "commentary");
  assert.equal(parsed[2].toolOutput, "Lavender");
  assert.equal(parsed[3].phase, "final");
  assert.equal(parsed[3].turn.id, "u");
  assert.equal(parsed[3].turn.durationMs, 4000);
  assert.equal(JSON.stringify(parsed).includes("private reasoning"), false);
});

test("Claude native turn duration completes the work group when stop_reason is absent", () => {
  const parsed = parseClaudeConversation(jsonl([
    { type: "user", uuid: "u", message: { content: "Hi" } },
    { type: "assistant", uuid: "a", message: { content: [{ type: "text", text: "Hello" }] } },
    { type: "system", subtype: "turn_duration", durationMs: 4045, timestamp: "2026-10-25T10:00:04Z" },
  ]));
  assert.equal(parsed[1].turn.durationMs, 4045);
  assert.equal(parsed[1].turn.status, "complete");
  assert.equal(parsed[1].phase, "final");
});

test("Claude internal recaps and injected context do not become messages or reset the turn", () => {
  const parsed = parseClaudeConversation(jsonl([
    { type: "user", uuid: "u", message: { content: "Keep working on my project" } },
    { type: "assistant", uuid: "a", message: { content: [{ type: "text", text: "Reading the project" }] } },
    { type: "system", subtype: "compact_boundary" },
    { type: "user", uuid: "summary", isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { content: "Internal recap of the old context" } },
    { type: "user", uuid: "meta", isMeta: true, message: { content: [{ type: "text", text: "Internal setup" }] } },
    { type: "user", uuid: "notification", promptSource: "system", origin: { kind: "task-notification" }, message: { content: "<task-notification>Background work finished</task-notification>" } },
    { type: "assistant", uuid: "side", isSidechain: true, message: { content: [{ type: "text", text: "Separate helper task" }] } },
    { type: "assistant", uuid: "b", message: { stop_reason: "end_turn", content: [{ type: "text", text: "Project finished" }] } },
    { type: "user", uuid: "real-summary", message: { content: "This session is being continued from a previous conversation that ran out of context. My own pasted note." } },
  ]));
  assert.deepEqual(parsed.map(m => m.id), ["u", "a", "b", "real-summary"]);
  assert.equal(parsed[2].turn.id, "u");
  assert.equal(parsed[2].turn.status, "complete");
  assert.match(parsed[3].text, /My own pasted note/);
});

// ---- Whole-conversation window and the incremental reader ----
const { conversationWindow } = require("../dist/electron/server/services/chatTranscript.js");
const { readClaudeTranscript, forgetTranscript } = require("../dist/electron/server/services/transcriptReader.js");
const claudeUser = (uuid, text, extra = {}) => ({ type: "user", uuid, timestamp: "2026-11-30T20:00:00.000Z", message: { role: "user", content: text }, ...extra });
const claudeTool = (uuid, id) => ({ type: "assistant", uuid, timestamp: "2026-11-30T20:00:01.000Z", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }] } });
const claudeResult = (uuid, id, content = "ok") => ({ type: "user", uuid, timestamp: "2026-11-30T20:00:02.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] } });

test("a long working turn keeps the message that started it", () => {
  const records = [claudeUser("u0", "old question"), { type: "assistant", uuid: "a0", message: { content: [{ type: "text", text: "old answer" }], stop_reason: "end_turn" } }, claudeUser("u1", "build the whole thing")];
  for (let i = 0; i < 700; i++) records.push(claudeTool(`a${i + 1}`, `tool-${i}`), claudeResult(`r${i}`, `tool-${i}`, "x".repeat(5000)));
  const parsed = parseClaudeConversation(jsonl(records));
  assert.equal(parsed.filter(entry => entry.role === "user").at(-1).text, "build the whole thing");
  assert.equal(parsed.at(-1).id, "tool-699");
  assert.ok(parsed.length <= 401, `window stays bounded, got ${parsed.length}`);
  // Recent tool output is complete; older output is shortened and says so.
  assert.equal(parsed.at(-1).toolOutput.length, 5000);
  const old = parsed.find(entry => entry.role === "tool");
  assert.ok(old.toolOutput.length < 2100 && old.toolOutput.endsWith("[shortened in chat history]"));
});

test("whole old turns drop first, never the middle of the conversation", () => {
  const entries = [];
  for (let turn = 0; turn < 5; turn++) {
    entries.push({ id: `u${turn}`, role: "user", text: `q${turn}` });
    for (let step = 0; step < 30; step++) entries.push({ id: `t${turn}-${step}`, role: "tool" });
  }
  const window = conversationWindow(entries, 70);
  assert.deepEqual(window.filter(entry => entry.role === "user").map(entry => entry.id), ["u3", "u4"]);
  assert.equal(window[0].id, "u3");
});

test("Escape ends the turn; the marker is not shown as something the user said", () => {
  const parsed = parseClaudeConversation(jsonl([claudeUser("u1", "run the build"), claudeTool("a1", "tool-1"),
    { type: "user", uuid: "u2", timestamp: "2026-11-30T20:00:09.000Z", message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user for tool use]" }] } }]));
  assert.deepEqual(parsed.map(entry => entry.role), ["user", "tool"]);
  assert.equal(parsed[0].turn.status, "interrupted");
  assert.equal(parsed[1].toolStatus, "interrupted");
});

test("an image returned by a tool is named, not printed as bytes", () => {
  const parsed = parseClaudeConversation(jsonl([claudeUser("u1", "look"), claudeTool("a1", "tool-1"),
    claudeResult("r1", "tool-1", [{ type: "text", text: "screenshot.png" }, { type: "image", source: { type: "base64", data: "A".repeat(90000) } }])]));
  assert.equal(parsed[1].toolOutput, "screenshot.png\n[image]");
});

test("the reader shows every message of a chat far larger than the old 2 MB window, then only reads what is new", async () => {
  const { mkdtempSync, writeFileSync, appendFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "pane-transcript-"));
  const file = join(dir, "chat.jsonl");
  try {
    // Claude journals request bodies between messages; they dwarf the chat.
    const blob = JSON.stringify({ type: "api-request-blob", sessionId: "s", hash: "h", data: "z".repeat(900_000) });
    const lines = [JSON.stringify(claudeUser("u1", "the first thing I asked"))];
    for (let i = 0; i < 6; i++) lines.push(blob, JSON.stringify(claudeTool(`a${i}`, `tool-${i}`)), JSON.stringify(claudeResult(`r${i}`, `tool-${i}`)));
    writeFileSync(file, lines.join("\n") + "\n");
    forgetTranscript();
    const first = await readClaudeTranscript(file);
    assert.ok(first.size > 5_000_000);
    assert.equal(first.value.find(entry => entry.role === "user").text, "the first thing I asked");
    assert.equal(first.value.filter(entry => entry.role === "tool").length, 6);
    // A line still being written is held back until it is complete.
    const reply = JSON.stringify({ type: "assistant", uuid: "done", message: { content: [{ type: "text", text: "All done." }], stop_reason: "end_turn" } });
    appendFileSync(file, reply.slice(0, 40));
    assert.equal((await readClaudeTranscript(file)).value.at(-1).role, "tool");
    appendFileSync(file, reply.slice(40) + "\n");
    const next = await readClaudeTranscript(file);
    assert.equal(next.value.at(-1).text, "All done.");
    assert.equal(next.value.find(entry => entry.role === "user").turn.status, "complete");
    // A replaced file is read again from the start.
    writeFileSync(file, JSON.stringify(claudeUser("n1", "a new chat")) + "\n");
    const replaced = await readClaudeTranscript(file);
    assert.deepEqual(replaced.value.filter(entry => entry.role !== "system").map(entry => entry.text), ["a new chat"]);
  } finally { rmSync(dir, { recursive: true, force: true }); forgetTranscript(); }
});
