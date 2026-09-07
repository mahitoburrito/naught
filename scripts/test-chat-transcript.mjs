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
