import { describe, it, expect } from "vitest";
import { contextFromMessages, parseContextImport } from "../src/components/chat/contextImport";
describe("selected chat context", () => {
  it("follows only the selected ChatGPT branch and omits hidden system text", () => {
    const message = (role: string, text: string) => ({ author: { role }, content: { parts: [text] } });
    const chats = parseContextImport(JSON.stringify([{ title: "A plan", current_node: "chosen", mapping: {
      root: { parent: null, message: message("system", "private instructions") },
      user: { parent: "root", message: message("user", "Build a timer") },
      rejected: { parent: "user", message: message("assistant", "Wrong answer") },
      chosen: { parent: "user", message: message("assistant", "Selected answer") },
    } }]), "conversations.json");
    expect(chats[0].text).toContain("Build a timer");
    expect(chats[0].text).toContain("Selected answer");
    expect(chats[0].text).not.toMatch(/Wrong answer|private instructions/);
  });
  it("imports Claude text blocks without thinking or tool calls", () => {
    const [chat] = parseContextImport(JSON.stringify([{ name: "Claude plan", chat_messages: [
      { sender: "human", text: "Plan it" },
      { sender: "assistant", text: "unsupported block", content: [{ type: "thinking", text: "hidden" }, { type: "tool_use", text: "execute" }, { type: "text", text: "The plan" }] }
    ] }]), "conversations.json");
    expect(chat.text).toContain("The plan");
    expect(chat.text).not.toMatch(/hidden|execute|unsupported/);
  });
  it("bounds large imports and labels shortened context", () => {
    expect(contextFromMessages("Large", "Pane", [{ role: "user", text: "x".repeat(130_000) }]).truncated).toBe(true);
    expect(() => parseContextImport("null", "conversations.json")).toThrow("No chats found");
    expect(() => parseContextImport("{", "conversations.json")).toThrow("valid JSON");
  });
});
