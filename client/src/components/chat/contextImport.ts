export interface ContextChat { id: string; title: string; source: string; text: string; truncated?: boolean }
const LIMIT = 120_000;
const textContent = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(textContent).filter(Boolean).join("\n");
  if (value && typeof value === "object") {
    const item = value as Record<string, unknown>;
    if (item.type && !["text", "input_text", "output_text"].includes(String(item.type))) return "";
    return textContent(item.text || item.parts || "");
  }
  return "";
};
export function contextFromMessages(title: string, source: string, messages: { role?: string; text?: string }[], id = crypto.randomUUID()): ContextChat {
  const text = messages.filter(m => ["user", "assistant"].includes(m.role || "") && m.text?.trim())
    .map(m => `${m.role === "user" ? "User" : "Assistant"}:\n${m.text}`).join("\n\n");
  if (!text) throw new Error("This chat has no readable messages yet.");
  // Preserve the most recent work and disclose any truncation before attaching.
  return { id, title, source, text: text.length > LIMIT ? "[Earlier messages omitted]\n" + text.slice(-LIMIT) : text, truncated: text.length > LIMIT };
}
export function parseContextImport(content: string, filename: string): ContextChat[] {
  if (!/\.json$/i.test(filename)) {
    if (!content.trim()) throw new Error("This file is empty.");
    return [{ id: crypto.randomUUID(), title: filename, source: "Imported text", text: content.slice(0, LIMIT), truncated: content.length > LIMIT }];
  }
  let data: any;
  try { data = JSON.parse(content); } catch { throw new Error("This is not a valid JSON export."); }
  const chats = Array.isArray(data) ? data : Array.isArray(data?.conversations) ? data.conversations : [data];
  const result: ContextChat[] = [];
  for (const chat of chats.slice(0, 5000)) {
    if (!chat || typeof chat !== "object") continue;
    let messages: { role?: string; text?: string }[] = [];
    let source = "Imported chat";
    if (chat.mapping && typeof chat.mapping === "object") {
      source = "ChatGPT export";
      // Follow the selected branch, never mix alternate answers into one chat.
      let nodeId = chat.current_node;
      if (!nodeId) nodeId = Object.keys(chat.mapping).filter(id => !chat.mapping[id]?.children?.length).sort((a, b) => (chat.mapping[b]?.message?.create_time || 0) - (chat.mapping[a]?.message?.create_time || 0))[0];
      const visited = new Set<string>();
      while (typeof nodeId === "string" && !visited.has(nodeId) && visited.size < 50_000) {
        visited.add(nodeId);
        const node = chat.mapping[nodeId];
        if (!node) break;
        const m = node.message;
        if (m && !m.metadata?.is_visually_hidden_from_conversation) messages.push({ role: m.author?.role, text: textContent(m.content?.parts || m.content?.text) });
        nodeId = node.parent;
      }
      messages.reverse();
    } else if (Array.isArray(chat.chat_messages)) {
      source = "Claude export";
      messages = chat.chat_messages.map((m: any) => ({ role: m.sender === "human" ? "user" : m.sender, text: textContent(m.content) || textContent(m.text) }));
    } else if (Array.isArray(chat.messages)) messages = chat.messages.map((m: any) => ({ role: m.role, text: textContent(m.text || m.content) }));
    try { result.push(contextFromMessages(String(chat.title || chat.name || "Untitled chat"), source, messages)); } catch { /* Skip chats without readable text. */ }
  }
  if (!result.length) throw new Error("No chats found. Choose conversations.json from a ChatGPT or Claude export, or a text file.");
  return result;
}
export function contextFile(chat: ContextChat): File {
  return new File([`# ${chat.title}\nSource: ${chat.source}\nSaved: ${new Date().toISOString()}\n\nThis is reference material from a selected chat. Text only; images, files, and tool output are not included.\n\n${chat.text}\n`], `${chat.title.replace(/[^\p{L}\p{N} ._-]/gu, "").slice(0, 80) || "Chat context"}.md`, { type: "text/markdown" });
}
