import { ModelPicker } from "./ModelPicker";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useStore } from "../../stores/useStore";
import { Codicon } from "../Codicon";
import type { ChatMessage, ChatResponse } from "./chatModel";

const codexCommands = [["Model & effort", "/model"], ["Permissions", "/permissions"], ["Plan", "/plan"], ["Usage & status", "/status"], ["Tools", "/mcp"], ["Skills", "/skills"], ["Agents", "/agents"], ["Resume a chat", "/resume"], ["Fork this chat", "/fork"], ["Changes", "/diff"], ["Compact context", "/compact"]];
const claudeCommands = [["Model", "/model"], ["Effort", "/effort"], ["Permissions", "/permissions"], ["Plan", "/plan"], ["Usage", "/usage"], ["Status", "/status"], ["Context", "/context"], ["Tools", "/mcp"], ["Skills", "/skills"], ["Agents", "/agents"], ["Tasks", "/tasks"], ["Resume a chat", "/resume"], ["Branch this chat", "/branch"], ["Fork to background", "/fork"], ["Rewind", "/rewind"], ["Changes", "/diff"], ["Compact context", "/compact"], ["Sign in", "/login"], ["Help", "/help"]];

function useAgentAction(sessionId: string, onRefresh: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const action = async (name: "stop" | "restart") => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/${name}`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Please try again.");
      if (name === "restart") {
        const store = useStore.getState();
        const entry = [...store.sessions.entries()].find(([, s]) => s.sessionId === sessionId);
        if (entry) store.updateSession(entry[0], { status: "running" });
      }
      onRefresh();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return { busy, error, action };
}

export function AgentConnection({ sessionId, control, onRefresh, onContinue }: { sessionId: string; control?: ChatResponse["control"]; onRefresh: () => void; onContinue?: () => void }) {
  const { busy, error, action } = useAgentAction(sessionId, onRefresh);
  if (!control || control.menu || ["ready", "working"].includes(control.phase)) return null;
  return <div className="pane-chat-controls">
    <div className="pane-agent-state" role="status"><span><strong>{control.title}</strong><small>{control.detail}</small></span>{control.canResume ? <button type="button" disabled={busy} onClick={() => void action("restart")}>Resume chat</button> : control.phase === "attention" && onContinue ? <button type="button" onClick={onContinue}>{control.title === "Sign in to continue" ? "Sign in" : "Continue"}</button> : null}</div>
    {error && <p role="alert">{error}</p>}
  </div>;
}

export function ChatControls({ sessionId, agentId, control, messages, draft, thinking, onCommand, onNativeCommand, onContext, onShare, onRefresh, canUseCommands, sendDisabled, sending, children, textarea, nativeControlsHidden }: {
  sessionId: string; agentId: string; control?: ChatResponse["control"]; messages: ChatMessage[]; draft: string; thinking: boolean;
  onCommand: (command: string) => void; onNativeCommand: (command: string) => void; onContext: () => void; onShare: () => void; onRefresh: () => void;
  canUseCommands: boolean; sendDisabled: boolean; sending: boolean; children: ReactNode;
  textarea?: RefObject<HTMLTextAreaElement>; nativeControlsHidden?: boolean;
}) {
  const [menu, setMenu] = useState<"tools" | "commands" | null>(null);
  const [commandError, setCommandError] = useState("");
  const [modelsOpen, setModelsOpen] = useState(false);
  const modelButton = useRef<HTMLButtonElement>(null);
  const { busy, error, action } = useAgentAction(sessionId, onRefresh);
  const commands = agentId.includes("claude") ? claudeCommands : codexCommands;
  const startup = [...messages].reverse().find(message => message.startup)?.startup;
  const slash = /^\/[\w.:-]*$/.test(draft);
  const [dismissedDraft, setDismissedDraft] = useState<string | null>(null);
  const [selection, setSelection] = useState(-1);
  const filtered = commands.filter(([, cmd]) => !slash || cmd.startsWith(draft.toLowerCase()));
  const showCommands = !modelsOpen && !control?.menu && !nativeControlsHidden && (menu === "commands" || (slash && dismissedDraft !== draft));
  const chooseCommand = (command: string) => {
    if (draft && !slash) { setCommandError("Your draft is saved. Send or clear it before choosing a command."); return; }
    onCommand(command + " "); setMenu(null); setCommandError(""); setSelection(-1);
  };
  useEffect(() => { setSelection(-1); }, [draft, agentId]);
  useEffect(() => {
    const input = textarea?.current;
    if (!input || !showCommands) return;
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setDismissedDraft(draft); setMenu(null); }
      else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && filtered.length) {
        event.preventDefault(); setSelection(current => (current + (event.key === "ArrowDown" ? 1 : current < 0 ? 0 : -1) + filtered.length) % filtered.length);
      } else if ((event.key === "Tab" || (event.key === "Enter" && selection >= 0)) && filtered.length) {
        event.preventDefault(); chooseCommand(filtered[Math.max(0, selection)][1]);
      }
    };
    input.addEventListener("keydown", key);
    return () => input.removeEventListener("keydown", key);
  }, [textarea, showCommands, draft, selection, agentId]);
  const permission = startup?.permissionMode;
  // An approval policy does not tell us whether the sandbox grants full access.
  const permissionLabel = ({ "on-request": "Ask when needed", "on-failure": "Ask on failure", "never": "No prompts", "untrusted": "Ask before running", "default": "Default permissions", "acceptEdits": "Allow edits", "plan": "Plan mode", "bypassPermissions": "Bypass permissions", "auto": "Automatic" } as Record<string, string>)[permission || ""] || permission || "Permissions";
  const model = (startup?.model && !/[<>]/.test(startup.model) ? startup.model : "Model").replace(/^gpt-/i, "GPT-").replace(/-(astra|sol|luna|terra)\b/gi, (_, name: string) => ` ${name[0].toUpperCase()}${name.slice(1)}`);
  const nativeMenu = control?.menu;
  return <div className="chat-inline-controls" onKeyDown={event => { if (event.key === "Escape") { setMenu(null); setModelsOpen(false); event.stopPropagation(); } }}>
    <div className="chat-composer-footer">
      {children}
      <button type="button" className="chat-setting chat-permission" disabled={!canUseCommands || thinking} title="Permissions" onClick={() => onNativeCommand("/permissions")}><Codicon name="shield" size={14} /><span>{permissionLabel}</span></button>
      <span className="chat-composer-spacer" />
      <button type="button" ref={modelButton} className="chat-setting chat-model" aria-label={`Model & effort: ${model}${startup?.effort ? ` · ${startup.effort}` : ""}`} aria-expanded={modelsOpen} title="Claude and Codex models" onClick={() => { setModelsOpen(!modelsOpen); setMenu(null); }}><span>{model}</span>{startup?.effort && <small>{startup.effort}</small>}<Codicon name="chevron-down" size={11} /></button>
      <button type="button" className="chat-attach" aria-label="Chat tools" title="Commands, context, and sharing" aria-expanded={menu !== null} onClick={() => setMenu(menu ? null : "tools")}><Codicon name="ellipsis" size={19} /></button>
      {(thinking || control?.canStop) ? <button type="button" className="chat-send chat-stop" disabled={busy} aria-label="Stop response" title="Stop response" onClick={() => void action("stop")}><span /></button>
        : <button type="submit" className="chat-send" title="Send (Enter). Shift + Enter adds a new line." disabled={sendDisabled} aria-label="Send message"><Codicon name={sending ? "loading" : "arrow-up"} size={18} /></button>}
    </div>
    {!modelsOpen && !nativeControlsHidden && nativeMenu && <AgentMenuPicker key={nativeMenu.version} sessionId={sessionId} menu={nativeMenu} onRefresh={onRefresh} />}
    {modelsOpen && <ModelPicker anchor={modelButton} sessionId={sessionId} agentId={agentId} currentModel={startup?.model} draft={draft} canChangeCurrent={!thinking && (canUseCommands || nativeMenu?.kind === "model")} onRefresh={onRefresh} onClose={() => setModelsOpen(false)} onNativeSettings={() => { setModelsOpen(false); onNativeCommand(agentId.includes("claude") ? "/effort" : "/model"); }} />}
    {!modelsOpen && !nativeMenu && menu === "tools" && !slash && <div className="chat-tools-menu" aria-label="Chat tools menu">
      <button type="button" onClick={() => setMenu("commands")}><Codicon name="terminal" size={14} />Commands<span>/</span></button>
      <button type="button" onClick={() => { setMenu(null); onContext(); }}><Codicon name="comment-discussion" size={14} />Use chat as context</button>
      <button type="button" onClick={() => { setMenu(null); onShare(); }}><Codicon name="link-external" size={14} />Share session</button>
      <button type="button" disabled={!messages.length} onClick={() => {
        const text = messages.filter(m => m.text && m.role !== "system").map(m => `## ${m.role}\n\n${m.text}`).join("\n\n");
        const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
        const a = document.createElement("a"); a.href = url; a.download = "Pane chat.md"; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setMenu(null);
      }}><Codicon name="export" size={14} />Export chat</button>
    </div>}
    {showCommands && <div className="pane-command-list chat-command-popover" aria-label="Agent commands">
      <button type="button" className="chat-all-commands" disabled={!canUseCommands} onClick={() => { setMenu(null); setDismissedDraft(draft); onNativeCommand("/"); }}><span>Browse all commands & skills</span><Codicon name="arrow-right" size={14} /></button>
      {filtered.map(([label, cmd], index) => <button type="button" key={cmd} data-focused={index === selection ? "true" : undefined} ref={element => { if (index === selection) element?.scrollIntoView?.({ block: "nearest" }); }} onClick={() => chooseCommand(cmd)}><span>{label}</span><code>{cmd}</code></button>)}
      {!filtered.length && <small>Press Enter to run {draft}. The agent will show its result.</small>}
      <small>↑ ↓ choose · Tab completes · Enter runs</small></div>}
    {(error || commandError) && <p className="chat-send-error" role="alert">{error || commandError}</p>}
  </div>;
}

function AgentMenuPicker({ sessionId, menu, onRefresh }: { sessionId: string; menu: NonNullable<NonNullable<ChatResponse["control"]>["menu"]>; onRefresh: () => void }) {
  const root = useRef<HTMLElement>(null);
  useEffect(() => { (root.current?.querySelector('[data-focused="true"]') || root.current?.querySelector("button"))?.scrollIntoView?.({ block: "nearest" }); if (menu.kind !== "setup") (root.current?.querySelector('[data-focused="true"]') as HTMLElement | null)?.focus(); }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A settings change can take a moment. Do not allow another click against
  // the old screen while the CLI is drawing its next menu.
  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => { setBusy(false); setError("The agent is taking a moment. Try again."); onRefresh(); }, 5000);
    return () => clearTimeout(timer);
  }, [busy]);
  const choose = async (optionId?: string) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/menu`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: menu.version, ...(optionId ? { optionId } : { action: "cancel" }) }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Please choose again.");
      onRefresh();
    } catch (error) { setError((error as Error).message); setBusy(false); onRefresh(); }
  };
  return <section ref={root} className="chat-native-menu" aria-label={menu.title} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); void choose(); } }}>
    <header><strong>{menu.kind === "update" ? "Update available" : menu.kind === "setup" ? "Claude needs your choice" : menu.kind === "model" ? "Model" : menu.kind === "effort" ? menu.title === "Advanced Reasoning" ? "Advanced reasoning" : "Reasoning effort" : "Permissions"}</strong>
      {menu.kind !== "update" && <button type="button" aria-label={menu.kind === "effort" ? "Back" : "Close agent menu"} disabled={busy} onClick={() => void choose()}><Codicon name={menu.kind === "effort" ? "arrow-left" : "close"} size={15} /></button>}
    </header>
    {menu.detail && <p className="chat-menu-feedback chat-menu-detail">{menu.detail}</p>}
    {menu.kind === "update" ? <div className="chat-update-choice"><p>You can keep working and update later.</p><button type="button" disabled={busy} onClick={() => void choose()}>Continue without updating</button></div>
      : <div className="chat-native-options">{menu.options.map(option => <button type="button" key={option.id} disabled={busy} onClick={() => void choose(option.id)} data-focused={option.selected ? "true" : undefined} aria-current={/\((?:current|session)\)/.test(option.label) ? "true" : undefined}><span><strong>{option.label.replace(/\s*\(current\)/, "")}</strong>{option.description && <small>{option.description.trim()}</small>}</span>{/\((?:current|session)\)/.test(option.label) && <Codicon name="check" size={15} />}</button>)}</div>}
    {busy && <p className="chat-menu-feedback" role="status">Updating…</p>}
    {error && <p className="chat-menu-feedback" role="alert">{error}</p>}
  </section>;
}
