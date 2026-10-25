import { useEffect, useRef, useState } from "react";
import { useStore } from "../../stores/useStore";
import { contextFile, contextFromMessages, parseContextImport, type ContextChat } from "./contextImport";

export function ChatContextPicker({ sessionId, onAttach, onClose }: { sessionId: string; onAttach: (file: File) => void; onClose: () => void }) {
  const sessions = useStore(state => state.sessions);
  const [imports, setImports] = useState<ContextChat[]>([]);
  const [selected, setSelected] = useState<ContextChat | null>(null);
  const [query, setQuery] = useState("");
  const [paste, setPaste] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef(0);
  useEffect(() => { dialog.current?.showModal(); return () => { request.current++; }; }, []);
  const local = [...sessions.values()].filter(s => s.sessionId !== sessionId && /claude|codex/.test(s.agentId) && `${s.customName || s.agentName} ${s.cwd}`.toLowerCase().includes(query.toLowerCase()));
  const loadLocal = async (id: string, title: string) => {
    const version = ++request.current;
    setBusy(true); setError(""); setSelected(null);
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(id)}/messages`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not read this chat.");
      if (version === request.current) setSelected(contextFromMessages(title, "Pane chat", data.messages || []));
    } catch (error) { if (version === request.current) setError((error as Error).message); }
    finally { if (version === request.current) setBusy(false); }
  };
  return <dialog ref={dialog} className="pane-context-dialog" aria-label="Use a chat as context" onCancel={event => { event.preventDefault(); onClose(); }}>
    <header><strong>Use a chat as context</strong><button type="button" onClick={onClose} aria-label="Close context picker">✕</button></header>
    <p>Pick a Pane chat, import a chat export, or paste text. Only what you attach is sent with your next message.</p>
    <div className="pane-context-actions"><button type="button" onClick={() => input.current?.click()}>Import chats</button><span>ChatGPT or Claude: unzip the export, then choose conversations.json. Text only.</span></div>
    <input type="file" ref={input} hidden accept=".json,.md,.txt" aria-label="Import chat export" onChange={async event => {
      const file = event.target.files?.[0]; event.target.value = "";
      if (!file) return;
      setError("");
      if (file.size > 50 * 1024 * 1024) { setError("Choose an export under 50 MB."); return; }
      try { setImports(parseContextImport(await file.text(), file.name)); setSelected(null); } catch (error) { setError((error as Error).message); }
    }} />
    <input value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a chat…" aria-label="Find a context chat" />
    <div className="pane-context-list">
      {imports.filter(chat => `${chat.title} ${chat.source}`.toLowerCase().includes(query.toLowerCase())).slice(0, 200).map(chat => <button type="button" key={chat.id} aria-pressed={selected?.id === chat.id} onClick={() => { request.current++; setBusy(false); setSelected(chat); }}>{chat.title}<small>{chat.source}</small></button>)}
      {local.map(s => <button type="button" key={s.sessionId} onClick={() => void loadLocal(s.sessionId, s.customName || s.agentName)}>{s.customName || s.agentName}<small>Pane · {s.cwd}</small></button>)}
      {!local.length && !imports.length && <p>No other chats yet. Import or paste one below.</p>}
    </div>
    <details><summary>Paste chat text</summary><textarea aria-label="Paste chat context" value={paste} onChange={event => setPaste(event.target.value)} placeholder="Paste the part you want the agent to use…" maxLength={120_000} /><button type="button" disabled={!paste.trim()} onClick={() => { request.current++; setBusy(false); setSelected({ id: crypto.randomUUID(), title: "Pasted chat", source: "Pasted text", text: paste }); }}>Preview pasted text</button></details>
    {busy && <p role="status">Loading chat…</p>}
    {selected && <section className="pane-context-preview"><strong>{selected.title}</strong><small>{selected.source} · {selected.text.length.toLocaleString()} characters{selected.truncated ? " · shortened" : ""}</small><pre>{selected.text}</pre></section>}
    {error && <p role="alert">{error}</p>}
    <footer><span>Example: attach a plan, then ask “Build this.”</span><button type="button" disabled={!selected || busy} onClick={() => { if (selected) { onAttach(contextFile(selected)); onClose(); } }}>Attach selected chat</button></footer>
  </dialog>;
}
