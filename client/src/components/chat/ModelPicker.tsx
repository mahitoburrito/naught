import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Codicon } from "../Codicon";
import { AgentIcon } from "../AgentIcon";
import { useStore } from "../../stores/useStore";
import { launchAgentChat, type ChatAgentId } from "../../utils/agentLauncher";

interface Model { id: string; label: string; description: string }
type Catalog = Record<ChatAgentId, Model[]>;
export function ModelPicker({ sessionId, agentId, currentModel, draft, canChangeCurrent, onRefresh, onClose, onNativeSettings, anchor }: {
  anchor?: RefObject<HTMLButtonElement | null>; sessionId: string; agentId: string; currentModel?: string; draft: string; canChangeCurrent: boolean;
  onRefresh: () => void; onClose: () => void; onNativeSettings: () => void;
}) {
  const currentAgent: ChatAgentId = agentId.includes("claude") ? "claude" : "codex";
  const [provider, setProvider] = useState<ChatAgentId>(currentAgent);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestInFlight = useRef(false);
  const root = useRef<HTMLElement>(null);
  const [position, setPosition] = useState({ top: 16, left: 16, width: 420, maxHeight: 540 });
  useLayoutEffect(() => {
    const place = () => {
      const rect = anchor?.current?.getBoundingClientRect();
      const width = Math.min(420, window.innerWidth - 32);
      const maxHeight = Math.min(540, window.innerHeight - 32);
      setPosition({ width, maxHeight, left: Math.max(16, Math.min((rect?.right || window.innerWidth / 2 + width / 2) - width, window.innerWidth - width - 16)), top: Math.max(16, Math.min((rect?.top || window.innerHeight / 2 + maxHeight / 2) - maxHeight - 10, window.innerHeight - maxHeight - 16)) });
    };
    place(); window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/agent-models").then(async response => {
      if (!response.ok) throw new Error("Could not load models. Close this menu and try again.");
      const value = await response.json();
      if (!Array.isArray(value.claude) || !Array.isArray(value.codex)) throw new Error("Could not load models. Close this menu and try again.");
      if (!cancelled) setCatalog(value);
    }).catch(error => { if (!cancelled) setError(error.message); });
    root.current?.querySelector("input")?.focus();
    const outside = (event: PointerEvent) => { if (root.current && !root.current.contains(event.target as Node)) onClose(); };
    document.addEventListener("pointerdown", outside);
    return () => { cancelled = true; document.removeEventListener("pointerdown", outside); };
  }, []);
  const newChat = provider !== currentAgent || !canChangeCurrent;
  const choose = async (model: string) => {
    if (requestInFlight.current) return;
    requestInFlight.current = true; setBusy(true); setError("");
    try {
      if (newChat) {
        const source = [...useStore.getState().sessions.entries()].find(([, session]) => session.sessionId === sessionId);
        const id = await launchAgentChat(provider, { model, draft, cwd: source?.[1].cwd, replaceNodeId: source?.[0] });
        if (!id) throw new Error(useStore.getState().agentLaunchError || "The chat could not start. Try again.");
      } else {
        const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/model`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model }) });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "The model could not change.");
        useStore.getState().rememberAgentSetup(provider, {model});
        onRefresh();
      }
      onClose();
    } catch (error) { setError((error as Error).message); onRefresh(); }
    finally { requestInFlight.current = false; setBusy(false); }
  };
  const models = catalog?.[provider].filter(model => `${model.label} ${model.id} ${model.description}`.toLowerCase().includes(query.toLowerCase())) || [];
  const custom = provider === "claude" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[1m\])?$/.test(query) && query.length <= 160 && !models.some(model => model.id === query);
  return createPortal(<section ref={root} style={position} className="chat-native-menu chat-model-picker" aria-label="Claude and Codex models" aria-busy={busy}>
    <header><strong>Choose a model</strong><button type="button" aria-label="Close model picker" onClick={onClose}><Codicon name="close" size={15} /></button></header>
    <div className="chat-provider-tabs" role="tablist" aria-label="Agent provider">{(["claude", "codex"] as const).map(id => <button type="button" key={id} role="tab" aria-selected={provider === id} disabled={busy} onClick={() => { setProvider(id); setQuery(""); setError(""); }}><AgentIcon agentId={id} />{id === "claude" ? "Claude" : "Codex"}</button>)}</div>
    <input className="chat-model-search" aria-label="Find a model" placeholder="Find a model…" value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); } }} />
    <p className="chat-menu-feedback">{newChat ? "Picking a model starts a new chat. Your old chat and files stay saved; draft text comes along." : "Change the model for this chat."}</p>
    <div className="chat-native-options" role="tabpanel" aria-label={`${provider === "claude" ? "Claude" : "Codex"} models`}>
      {!catalog && !error && <p className="chat-menu-feedback">Loading models…</p>}
      {models.map(model => <button type="button" key={model.id} disabled={busy} aria-label={`${model.label} — ${newChat ? "new chat" : "this chat"}`} onClick={() => void choose(model.id)}><span><strong>{model.label}</strong><small>{model.description}</small></span>{provider === currentAgent && currentModel?.toLowerCase() === model.id.toLowerCase() && <Codicon name="check" size={15} />}</button>)}
      {catalog && !models.length && !custom && <p className="chat-menu-feedback">{query ? "No matching models." : "No saved model list yet. Start Codex once to load your account’s models."}</p>}
      {custom && <button type="button" disabled={busy} onClick={() => void choose(query)}><span><strong>Use {query}</strong><small>Exact model ID · account access applies</small></span></button>}
    </div>
    {!newChat && <button type="button" className="chat-model-effort" disabled={busy} onClick={onNativeSettings}>Reasoning effort<Codicon name="chevron-right" size={14} /></button>}
    {provider === "claude" && <small className="chat-model-note">Aliases use your installed Claude version. Account limits and model restrictions still apply.</small>}
    {busy && <p role="status" className="chat-menu-feedback">{newChat ? "Starting chat…" : "Changing model…"}</p>}
    {error && <p role="alert" className="chat-menu-feedback">{error}</p>}
  </section>, document.body);
}
