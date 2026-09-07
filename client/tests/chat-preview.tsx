// Local visual fixture. This page never sends prompts to a real agent.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionChat } from "../src/components/SessionChat";
import { useApplyColorScheme } from "../src/theme/useColorScheme";
import { useStore } from "../src/stores/useStore";
import type { ChatMessage } from "../src/components/chat/chatModel";
import "../src/index.css";
import "@vscode/codicons/dist/codicon.css";
let messages: ChatMessage[] = [
  { id: "user1", role: "user", text: "Check the chat layout and make sure light mode works everywhere." },
  { id: "assistant1", role: "assistant", text: "I’ll check the chat, tool cards, and code blocks, then run the tests." },
  { id: "read1", role: "tool", toolName: "Read", toolSummary: "client/src/components/SessionChat.tsx", toolInput: '{"file_path":"client/src/components/SessionChat.tsx"}', toolOutput: "export function SessionChat(props) {\n  return <Conversation {...props} />;\n}", toolStatus: "complete" },
  { id: "test1", role: "tool", toolName: "exec_command", toolSummary: "Run chat checks", toolInput: '{"cmd":"npm run test:chat"}', toolOutput: "15 checks passed.\nNo failed tests.", toolStatus: "complete" },
  { id: "error1", role: "tool", toolName: "Read", toolSummary: "An example missing file", toolInput: '{"file_path":"missing.txt"}', toolOutput: "Error: File not found. Please check the path.", toolStatus: "error" },
  { id: "assistant2", role: "assistant", text: "The chat now follows your appearance setting.\n\n```typescript\nconst theme = appearance === 'light' ? 'light' : 'dark';\n```\n\n| Area | Result |\n| --- | --- |\n| Chat and tools | Light |\n| Code blocks | Light |\n\nYou can open each tool to see its **input and output**." },
];
const originalFetch = window.fetch;
window.fetch = async (input, init) => String(input).includes("/messages") ? new Response(JSON.stringify({ state: "ready", messages, working: false }), { headers: { "Content-Type": "application/json" } }) : originalFetch(input, init);
class PreviewSocket {
  static OPEN = 1; static CLOSED = 3;
  readyState = 0;
  onopen?: () => void; onclose?: () => void; onmessage?: (event: { data: string }) => void;
  constructor() { setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 30); }
  close() { this.readyState = 3; this.onclose?.(); }
  send(raw: string) {
    const payload = JSON.parse(raw);
    if (payload.type !== "chat-input") return;
    messages = [...messages, { id: crypto.randomUUID(), role: "user", text: payload.data }];
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: "chat-input-accepted", requestId: payload.requestId }) }));
  }
}
window.WebSocket = PreviewSocket as unknown as typeof WebSocket;
useStore.setState({ appearanceMode: "light" });
function Preview() {
  useApplyColorScheme();
  const [narrow, setNarrow] = useState(false);
  return <div style={{ height: "100vh", background: "var(--workspace-bg)", display: "flex", flexDirection: "column" }}>
    <nav style={{ height: 48, display: "flex", alignItems: "center", gap: 16, padding: "0 20px", borderBottom: "1px solid var(--line-soft)", fontSize: 12 }}><strong>OpenUI · Sample chat</strong><button onClick={() => useStore.setState({ appearanceMode: "light" })}>Light</button><button onClick={() => useStore.setState({ appearanceMode: "dark" })}>Dark</button><button onClick={() => setNarrow(!narrow)}>Toggle narrow view</button></nav>
    <div style={{ flex: 1, minHeight: 0, width: narrow ? 390 : "100%", maxWidth: "100%", margin: "0 auto" }}><SessionChat sessionId="visual-fixture" agentId="codex" agentName="Codex" agentColor="#596fc2" statusLabel="Idle" statusColor="#747780" directory="/projects/openui-desktop" showHeader={false} /></div>
  </div>;
}
createRoot(document.getElementById("root")!).render(<Preview />);
