import { AgentActivityCenter } from "../src/components/AgentActivityCenter";
import { FocusMode } from "../src/components/FocusMode";
import { SessionListPanel } from "../src/components/SessionListPanel";
import { DeleteSessionsDialog } from "../src/components/DeleteSessionsDialog";
import { UndoDeleteToast } from "../src/components/UndoDeleteToast";
import { BrowserView } from "../src/components/BrowserView";
// Local visual fixture. This page never sends prompts to a real agent.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionChat } from "../src/components/SessionChat";
import { useApplyColorScheme } from "../src/theme/useColorScheme";
import { useStore } from "../src/stores/useStore";
import type { ChatGoal, ChatMessage } from "../src/components/chat/chatModel";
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
const previewImages = new Map<string, any>();
let previewGoal: ChatGoal | null = new URLSearchParams(location.search).has("goal") ? { objective: "Make OpenUI chats show goal progress", status: "active", tokenBudget: 50000, tokensUsed: 12000, timeUsedSeconds: 125 } : null;
(window as any).setGoalPreview = (goal: ChatGoal | null) => { previewGoal = goal; };
const originalFetch = window.fetch;
window.fetch = async (input, init) => {
  const url = String(input);
  if (url.includes("/messages")) return new Response(JSON.stringify({ state: "ready", messages, working: previewGoal?.status === "active", goal: previewGoal, goalState: "live" }), { headers: { "Content-Type": "application/json" } });
  if (url.includes("/upload-image")) {
    const file = (init?.body as FormData).get("image") as File;
    const id = crypto.randomUUID();
    const attachment = { id, name: file.name, url: URL.createObjectURL(file), filePath: `/sample/${file.name}` };
    previewImages.set(id, attachment);
    return new Response(JSON.stringify({ attachment }));
  }
  if (url.includes("/soft-delete") || url.includes("/undo-delete")) return new Response(JSON.stringify({ success: true, expiresAt: Date.now() + 10_000 }));
  if (url.startsWith("/api/")) return new Response("{}", { status: 404 });
  return originalFetch(input, init);
};
class PreviewSocket {
  static OPEN = 1; static CLOSED = 3;
  readyState = 0;
  onopen?: () => void; onclose?: () => void; onmessage?: (event: { data: string }) => void;
  constructor() { setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 30); }
  close() { this.readyState = 3; this.onclose?.(); }
  send(raw: string) {
    const payload = JSON.parse(raw);
    if (payload.type !== "chat-input") return;
    messages = [...messages, { id: crypto.randomUUID(), role: "user", text: payload.data, attachments: (payload.attachments || []).map((id: string) => previewImages.get(id)) }];
    queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: "chat-input-accepted", requestId: payload.requestId }) }));
  }
}
window.WebSocket = PreviewSocket as unknown as typeof WebSocket;
const params = new URLSearchParams(location.search);
const workspace = params.has("workspace");
if (params.has("empty")) messages = [{ id: "startup", role: "system", startup: { agentName: "Codex", permissionMode: "Full Access", cwd: "/projects/openui", notices: [] } }];
const sampleSessions = ["Design", "Build", "Check"].map((name, index) => [name, { id: name, sessionId: name, agentId: "codex", agentName: "Codex", customName: `${name} the app`, command: "codex", color: "#86efac", status: index ? "idle" : "running", createdAt: "2026-09-06", cwd: "/projects/openui" }] as const);
useStore.setState({ appearanceMode: params.has("dark") ? "dark" : "light", sessions: new Map(sampleSessions) as any, nodes: sampleSessions.map(([id]) => ({ id, position: { x: 0, y: 0 }, data: {} })), viewMode: workspace ? "focus" : "canvas", focusedSessionIds: workspace ? params.has("single") ? ["Design"] : ["Design", "Build", "Check"] : [], workspaceViews: {}, selectedNodeId: "Design", browserPanelOpen: false, deleteToast: null, deleteSelection: [] });
function Preview() {
  useApplyColorScheme();
  const [narrow, setNarrow] = useState(false);
  if (workspace) return <><FocusMode /><SessionListPanel /><DeleteSessionsDialog /><UndoDeleteToast /><AgentActivityCenter /><BrowserView /></>;
  return <div style={{ height: "100vh", background: "var(--workspace-bg)", display: "flex", flexDirection: "column" }}>
    <nav style={{ height: 48, display: "flex", alignItems: "center", gap: 16, padding: "0 20px", borderBottom: "1px solid var(--line-soft)", fontSize: 12 }}><strong>OpenUI · Sample chat</strong><button onClick={() => useStore.setState({ appearanceMode: "light" })}>Light</button><button onClick={() => useStore.setState({ appearanceMode: "dark" })}>Dark</button><button onClick={() => setNarrow(!narrow)}>Toggle narrow view</button></nav>
    <div style={{ flex: 1, minHeight: 0, width: narrow ? 390 : "100%", maxWidth: "100%", margin: "0 auto" }}><SessionChat sessionId="visual-fixture" agentId="codex" agentName="Codex" agentColor="#596fc2" statusLabel="Ready" statusColor="var(--status-ready)" directory="/projects/openui-desktop" showHeader={false} /></div>
  </div>;
}
createRoot(document.getElementById("root")!).render(<Preview />);
