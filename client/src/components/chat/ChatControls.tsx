import { useState } from "react";
import { useStore } from "../../stores/useStore";
import type { ChatMessage, ChatResponse } from "./chatModel";

export function openNativeAgent(sessionId: string) {
  const store = useStore.getState();
  const entry = [...store.sessions.entries()].find(([, s]) => s.sessionId === sessionId);
  if (entry) { store.openSessionInFocus(entry[0]); store.setWorkspaceView(entry[0], "split"); }
}
const codexCommands = [["Model & effort", "/model"], ["Permissions", "/permissions"], ["Plan", "/plan"], ["Usage & status", "/status"], ["Tools", "/mcp"], ["Skills", "/skills"], ["Agents", "/agent"], ["Resume a chat", "/resume"], ["Fork this chat", "/fork"], ["Changes", "/diff"], ["Compact context", "/compact"], ["Help", "/help"]];
const claudeCommands = [["Model", "/model"], ["Effort", "/effort"], ["Permissions", "/permissions"], ["Plan", "/plan"], ["Usage", "/usage"], ["Context", "/context"], ["Tools", "/mcp"], ["Skills", "/skills"], ["Agents", "/agents"], ["Tasks", "/tasks"], ["Resume a chat", "/resume"], ["Fork this chat", "/fork"], ["Rewind", "/rewind"], ["Changes", "/diff"], ["Compact context", "/compact"], ["Sign in", "/login"], ["Help", "/help"]];

export function ChatControls({ sessionId, agentId, control, messages, draft, thinking, onCommand, onContext, onRefresh }: { sessionId: string; agentId: string; control?: ChatResponse["control"]; messages: ChatMessage[]; draft: string; thinking: boolean; onCommand: (command: string) => void; onContext: () => void; onRefresh: () => void }) {
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const commands = agentId.includes("claude") ? claudeCommands : codexCommands;
  const startup = [...messages].reverse().find(message => message.startup)?.startup;
  const slash = /^\/\w*$/.test(draft);
  const action = async (name: "stop" | "restart") => {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/${name}`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Please try again.");
      if (name === "restart") {
        const store = useStore.getState();
        const entry = [...store.sessions.entries()].find(([, s]) => s.sessionId === sessionId);
        if (entry) store.updateSession(entry[0], { status: "running" });
        openNativeAgent(sessionId);
      }
      onRefresh();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="pane-chat-controls">
    {control && !["ready", "working"].includes(control.phase) && <div className="pane-agent-state" role="status"><span><strong>{control.title}</strong><small>{control.detail}</small></span>{control.canResume ? <button type="button" disabled={busy} onClick={() => void action("restart")}>Resume chat</button> : <button type="button" onClick={() => openNativeAgent(sessionId)}>Open agent</button>}</div>}
    {startup?.model && <div className="pane-model-label">{startup.model}{startup.effort ? ` · ${startup.effort}` : ""}{startup.permissionMode ? ` · ${startup.permissionMode}` : ""}</div>}
    <div className="pane-chat-toolbar" aria-label="Chat tools">
      <button type="button" onClick={() => setMenu(!menu)} aria-expanded={menu}>Commands</button>
      <button type="button" onClick={onContext}>Use chat as context</button>
      <button type="button" title="Open all native agent controls beside chat" onClick={() => openNativeAgent(sessionId)}>Open agent</button>
      <button type="button" disabled={!messages.length} onClick={() => {
        const text = messages.filter(m => m.text && m.role !== "system").map(m => `## ${m.role}\n\n${m.text}`).join("\n\n");
        const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
        const a = document.createElement("a"); a.href = url; a.download = "Pane chat.md"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }}>Export</button>
      {(thinking || control?.canStop) && <button type="button" disabled={busy} className="pane-stop" onClick={() => void action("stop")}>■ Stop</button>}
    </div>
    {(menu || slash) && <div className="pane-command-list" aria-label="Agent commands">{commands.filter(([, cmd]) => !slash || cmd.startsWith(draft)).map(([label, cmd]) => <button type="button" key={cmd} onClick={() => { if (draft && !slash) { setError("Your draft is saved. Send or clear it before choosing a command."); return; } onCommand(cmd); setMenu(false); setError(""); }}><span>{label}</span><code>{cmd}</code></button>)}<small>Send a command to open its native controls. Available commands depend on your agent version.</small></div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
