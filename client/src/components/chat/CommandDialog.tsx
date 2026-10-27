import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Terminal } from "../Terminal";
import { QuestionForm, type AnswerOption } from "./QuestionForm";
import { CommandResult } from "./CommandResult";
import { Codicon } from "../Codicon";
import { useStore } from "../../stores/useStore";
import type { ChatResponse } from "./chatModel";

type View = {
  version: string; control: NonNullable<ChatResponse["control"]>; text: string;
  question?: string; options?: (AnswerOption & { selected: boolean })[];
  multiSelect?: boolean; inputMode?: "inline" | "notes"; progress?: { current: number; total: number }; review?: boolean;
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
  const [submitted, setSubmitted] = useState("");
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
  const act = async (body: Record<string, unknown>, menu = false) => {
    if (!view || locked.current || (submitted === formKey && body.action !== "key" && body.action !== "cancel")) return;
    locked.current = true; generation.current++; setBusy(true); setError("");
    try {
      const response = await fetch(`${base}/${menu ? "menu" : "command-action"}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ version: menu ? view.control.menu?.version : view.version, ...(!menu ? { command: activeCommand } : {}), ...body }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Please try again.");
      if (["reply", "option", "answer", "review"].includes(String(body.action)) || body.optionId) setSubmitted(formKey);
      const next = body.action === "command" ? String(body.text) : activeCommand;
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
  const formKey = JSON.stringify([menu?.kind, menu?.title, menu?.detail, view?.question, view?.progress, view?.canReply, view?.review,
    (menu?.options || view?.options || []).map(({ selected: _selected, ...option }) => { const { checked: _checked, ...stable } = option as AnswerOption; return stable; })]);
  const waiting = busy || submitted === formKey;
  const hasQuestion = Boolean(menu || view?.options?.length || view?.canReply || view?.review);
  useEffect(() => {
    if (!submitted || !view || hasQuestion || view.browsing || !["ready", "working"].includes(view.control.phase)) return;
    onClose();
  }, [submitted, view?.control.phase, hasQuestion, view?.browsing]);
  const title = menu?.title || (view?.browsing ? "Commands" : hasQuestion ? "Your answer" : activeCommand === "Command" ? "Agent details" : activeCommand.split(/\s/)[0]);
  return createPortal(<dialog ref={dialog} className="chat-command-dialog" aria-label={`${agentName} ${hasQuestion ? "question" : "commands"}`} onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => event.stopPropagation()}>
    <header><span><strong>{title}</strong><small>{agentName}</small></span><button type="button" aria-label="Back to chat" onClick={onClose}><Codicon name="close" size={18} /></button></header>
    {advanced ? <div className="chat-command-terminal"><Terminal sessionId={sessionId} nodeId={nodeId} color={color} cwd={cwd} autoFocus restoreOnUnmount /></div> : <div className="chat-command-content" aria-busy={busy}>
      {!view && !error && <p role="status">Loading…</p>}
      {menu ? <>
        {menu.kind === "update" ? <p>You can update later and keep working.</p> : <QuestionForm key={formKey} question={menu.detail || menu.title} options={menu.options} busy={waiting} onSubmit={answer => void act(answer, true)} />}
        <button type="button" className="chat-command-secondary" disabled={busy} onClick={() => void act({ action: "cancel" }, true)}>{menu.kind === "update" ? "Continue without updating" : "Cancel"}</button>
      </> : view?.browsing ? <>
        <form className="chat-command-search" onSubmit={event => { event.preventDefault(); if (/^\/[a-z][\w.:-]*(?: .*)?$/i.test(search)) void act({ action: "command", text: search }); }}>
          <Codicon name="search" size={16} /><input aria-label="Find a command" placeholder="Find a command, or type /your-command" value={search} onChange={event => setSearch(event.target.value)} autoFocus />
          {search.startsWith("/") && <button type="submit" disabled={busy}>Run</button>}
        </form>
        <div className="chat-command-choices">{results.map(item => <button type="button" key={item.name} disabled={busy} onClick={() => void act({ action: "command", text: item.name })}><span><strong>{item.name}</strong><small>{item.description}</small></span><Codicon name="chevron-right" size={14} /></button>)}</div>
        {!results.length && <p className="chat-command-note">Type the full command above, or browse more below.</p>}
        <button type="button" className="chat-command-secondary" disabled={busy} onClick={() => key("down")}>More commands</button>
      </> : view && <>
        {!view.review && (!!view.options?.length || view.canReply) ? <QuestionForm key={formKey} question={view.question || view.text} options={view.options || []}
          canWrite={view.canReply || (!!view.inputMode)} multiple={view.multiSelect} secret={/password|secret|token/i.test(view.text)} busy={waiting} progress={view.progress}
          onSubmit={answer => void act({ action: answer.text ? view.options?.length ? "answer" : "reply" : "option", ...answer })} />
          : <CommandResult command={activeCommand} text={(view.review ? view.question : view.text) || (view.control.phase === "working" ? "Working… You can return to chat." : "Done. You can return to chat.")} />}
        {view.review && <div className="chat-question-submit"><button type="button" disabled={waiting} onClick={() => void act({ action: "option", optionId: view.options?.find(option => option.label === "Submit answers")?.id })}>Submit answers</button></div>}
        {submitted === formKey && <p className="chat-command-note" role="status">Answer sent. Waiting for the agent…</p>}
        {!hasQuestion && view.control.phase === "attention" && <p className="chat-command-note">This screen needs the agent’s full controls. <button type="button" onClick={() => setAdvanced(true)}>Open full controls</button></p>}
        {view.canBack && <button type="button" className="chat-command-secondary" disabled={busy} onClick={() => key("escape")}>Cancel</button>}
      </>}
    </div>}
    {error && <p className="chat-command-error" role="alert">{error} <button type="button" onClick={() => { setError(""); void refresh().catch(error => setError(error.message)); }}>Retry</button></p>}
    <footer><button type="button" className="chat-command-advanced" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>{advanced ? "Back to question" : "Advanced"}</button><button type="button" onClick={onClose}>Back to chat</button></footer>
  </dialog>, document.body);
}
