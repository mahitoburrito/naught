import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Terminal } from "../Terminal";
import { CommandResult } from "./CommandResult";
import { Codicon } from "../Codicon";
import { useStore } from "../../stores/useStore";
import type { ChatResponse } from "./chatModel";

type View = {
  version: string; control: NonNullable<ChatResponse["control"]>; text: string;
  question?: string; options?: { id: string; label: string; selected: boolean }[];
  commands: { name: string; description: string }[]; browsing: boolean; query: string;
  navigation: boolean; canReply: boolean; canBack: boolean;
};

/** Commands use the same live agent as chat. The console is an optional detail. */
export function CommandDialog({ sessionId, command, agentName, color, cwd, onClose }: {
  sessionId: string; command: string; agentName: string; color: string; cwd: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState<View>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [replyOpen, setReplyOpen] = useState(false);
  const [reply, setReply] = useState("");
  const [search, setSearch] = useState("");
  const [activeCommand, setActiveCommand] = useState(command);
  const locked = useRef(false);
  const generation = useRef(0);
  const alive = useRef(true);
  const initializedSearch = useRef(false);
  const nodeId = useStore(state => [...state.sessions.entries()].find(([, session]) => session.sessionId === sessionId)?.[0] || sessionId);
  const base = `/api/sessions/${encodeURIComponent(sessionId)}`;
  const refresh = async (name = activeCommand) => {
    const ticket = ++generation.current;
    const response = await fetch(`${base}/command-view?command=${encodeURIComponent(name)}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok || !data.control || !Array.isArray(data.commands)) throw new Error(data.error || "Could not load this command.");
    if (alive.current && ticket === generation.current) {
      if (!initializedSearch.current && data.browsing) { setSearch(data.query === "/" ? "" : data.query || ""); initializedSearch.current = true; }
      setView(data);
    }
  };
  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => { alive.current = false; generation.current++; if (previous?.isConnected) previous.focus(); };
  }, []);
  useEffect(() => {
    if (advanced) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try { if (!locked.current) await refresh(); }
      catch (error) { if (!cancelled) setError((error as Error).message); }
      if (!cancelled) timer = setTimeout(poll, 700);
    };
    void poll();
    return () => { cancelled = true; clearTimeout(timer); generation.current++; };
  }, [sessionId, advanced, activeCommand]);
  const act = async (body: Record<string, string>, menu = false) => {
    if (!view || locked.current) return;
    locked.current = true; generation.current++; setBusy(true); setError("");
    try {
      const response = await fetch(`${base}/${menu ? "menu" : "command-action"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: menu ? view.control.menu?.version : view.version, ...(!menu ? { command: activeCommand } : {}), ...body }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Please try again.");
      if (body.action === "reply") { setReply(""); setReplyOpen(false); }
      const next = body.action === "command" ? body.text : activeCommand;
      if (body.action === "command") { setActiveCommand(next); setSearch(""); }
      await new Promise(resolve => setTimeout(resolve, 150));
      await refresh(next);
    } catch (error) { if (alive.current) setError((error as Error).message); }
    finally { locked.current = false; if (alive.current) setBusy(false); }
  };
  const key = (name: string) => void act({ action: "key", key: name });
  useEffect(() => {
    const query = "/" + search.replace(/^\//, "");
    if (advanced || busy || !view?.browsing || view.query === query || !/^\/[\w.:-]*$/.test(query)) return;
    const timer = setTimeout(() => void act({ action: "search", text: query }), 300);
    return () => clearTimeout(timer);
  }, [search, view?.query, view?.browsing, busy, advanced]);
  const menu = view?.control.menu;
  const results = view?.commands || [];
  const title = menu?.title || (view?.browsing ? "Commands" : activeCommand === "Command" ? "Continue" : activeCommand.split(/\s/)[0]);
  return createPortal(<dialog ref={dialog} className="chat-command-dialog" aria-label={`${agentName} commands`} onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => event.stopPropagation()}>
    <header><span><strong>{title}</strong><small>{agentName}</small></span><button type="button" aria-label="Back to chat" onClick={onClose}><Codicon name="close" size={18} /></button></header>
    {advanced ? <div className="chat-command-terminal"><Terminal sessionId={sessionId} nodeId={nodeId} color={color} cwd={cwd} autoFocus restoreOnUnmount /></div> : <div className="chat-command-content" aria-busy={busy}>
      {!view && !error && <p role="status">Loading…</p>}
      {menu ? <>
        {menu.detail && <p className="chat-command-question">{menu.detail}</p>}
        {menu.kind === "update" ? <p>You can update later and keep working.</p> : <div className="chat-command-choices">{menu.options.map(option => <button type="button" key={option.id} disabled={busy} onClick={() => void act({ optionId: option.id }, true)}><span><strong>{option.label}</strong>{option.description && <small>{option.description.trim()}</small>}</span>{/\((?:current|session)\)/.test(option.label) && <Codicon name="check" size={16} />}</button>)}</div>}
        <button type="button" className="chat-command-secondary" disabled={busy} onClick={() => void act({ action: "cancel" }, true)}>{menu.kind === "update" ? "Continue without updating" : "Back"}</button>
      </> : view?.browsing ? <>
        <form className="chat-command-search" onSubmit={event => { event.preventDefault(); if (/^\/[a-z][\w.:-]*(?: .*)?$/i.test(search)) void act({ action: "command", text: search }); }}>
          <Codicon name="search" size={16} /><input aria-label="Find a command" placeholder="Find a command, or type /your-command" value={search} onChange={event => setSearch(event.target.value)} autoFocus />
          {search.startsWith("/") && <button type="submit" disabled={busy}>Run</button>}
        </form>
        <div className="chat-command-choices">{results.map(item => <button type="button" key={item.name} disabled={busy} onClick={() => void act({ action: "command", text: item.name })}><span><strong>{item.name}</strong><small>{item.description}</small></span><Codicon name="chevron-right" size={14} /></button>)}</div>
        {!results.length && <p className="chat-command-note">Type the full command above, or browse more below.</p>}
        <div className="chat-command-navigation"><button type="button" disabled={busy} onClick={() => key("up")}>↑ Previous</button><button type="button" disabled={busy} onClick={() => key("down")}>↓ More</button></div>
      </> : view && <>
        <CommandResult command={activeCommand} text={(view.options?.length ? view.question : view.text) || (view.control.phase === "working" ? "Working… You can return to chat." : "Done. You can return to chat.")} />
        {!!view.options?.length && <div className="chat-command-choices">{view.options.map(option => <button type="button" key={option.id} disabled={busy} onClick={() => void act({ action: "option", optionId: option.id })}><strong>{option.label}</strong></button>)}</div>}
        {view.navigation && !view.options?.length && <div className="chat-command-navigation" aria-label="Choose an option">
          <button type="button" disabled={busy} onClick={() => key("up")} aria-label="Previous option">↑</button><button type="button" disabled={busy} onClick={() => key("down")} aria-label="Next option">↓</button>
          <button type="button" disabled={busy} onClick={() => key("tab")}>Next field</button><button type="button" disabled={busy} onClick={() => key("enter")}>Choose highlighted option</button>
        </div>}
        {view.canReply && (replyOpen ? <form className="chat-command-reply" onSubmit={event => { event.preventDefault(); void act({ action: "reply", text: reply }); }}>
          <input aria-label="Reply to the agent" type={/password|secret/i.test(view.text) ? "password" : "text"} autoComplete="off" placeholder="Type your reply" value={reply} onChange={event => setReply(event.target.value)} />
          <button type="submit" disabled={busy || !reply.trim()}>Send reply</button>
        </form> : <button type="button" className="chat-command-secondary" onClick={() => setReplyOpen(true)}>Type a reply</button>)}
        {view.canBack && <button type="button" className="chat-command-secondary" disabled={busy} onClick={() => key("escape")}>Back</button>}
      </>}
    </div>}
    {error && <p className="chat-command-error" role="alert">{error} <button type="button" onClick={() => { setError(""); void refresh().catch(error => setError(error.message)); }}>Retry</button></p>}
    <footer><button type="button" className="chat-command-advanced" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? "Simple view" : "Show console"}</button><button type="button" onClick={onClose}>Back to chat</button></footer>
  </dialog>, document.body);
}
