import { useEffect, useRef, useState, type FormEvent } from "react";
import { useStore } from "../stores/useStore";
import { Codicon } from "./Codicon";
import { useMultiplayerUI } from "./MultiplayerCanvas";
import { readTeamLog, sendToTeamLog } from "../utils/teamLog";

type Entry = { id?: string; kind: "decision" | "note" | "asked" | "answered"; sessionId: string; chat: string; agentId: string; at: number; text: string; author?: string };
const kindLabel: Record<Entry["kind"], string> = { decision: "Decision", note: "Note", asked: "Asked", answered: "Answered" };
const day = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/**
 * The work log: what was decided and what was worked on, across every chat,
 * including ones since deleted. Empty search shows the latest decisions and
 * notes; typing searches those and every kept conversation.
 *
 * Signed in to a team, decisions and notes are shared: yours go to the team
 * log and everyone's show here, by name. Conversations never leave.
 */
export function WorkLog() {
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [decision, setDecision] = useState("");
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState(0);
  const sessions = useStore(state => state.sessions);
  const selected = useStore(state => state.selectedNodeId ? state.sessions.get(state.selectedNodeId) : undefined);
  const latest = useRef(0);
  const teamName = useMultiplayerUI(state => state.name);

  useEffect(() => {
    const words = query.trim();
    const request = ++latest.current;
    const timer = setTimeout(async () => {
      try {
        // Mine go up first, so what comes back from the team already has them.
        await sendToTeamLog();
        const [response, team] = await Promise.all([fetch(words ? `/api/worklog/search?q=${encodeURIComponent(words)}&limit=40` : "/api/worklog/notes?limit=60"), readTeamLog(words)]);
        if (!response.ok) throw new Error();
        const data = await response.json();
        const mine: Entry[] = words ? data.hits : data.notes;
        // One list: the team's entries carry a name; my own are not shown twice.
        const shared = new Set((team || []).map(entry => entry.id));
        const merged = [...(team || []).map(entry => ({ id: entry.id, kind: entry.kind, sessionId: "", chat: entry.chat, agentId: entry.agentId, at: entry.at, text: entry.text, author: entry.author.name })),
          ...mine.filter(entry => !entry.id || !shared.has(entry.id))];
        const rank = (entry: Entry) => entry.kind === "decision" ? 0 : entry.kind === "note" ? 1 : 2;
        if (team) merged.sort((a, b) => words ? rank(a) - rank(b) || b.at - a.at : b.at - a.at);
        // The chat a shared entry came from is only on its author's computer; mine still open.
        const local = new Map(mine.filter(entry => entry.id).map(entry => [entry.id!, entry.sessionId]));
        for (const entry of merged) if (entry.id && local.has(entry.id)) entry.sessionId = local.get(entry.id)!;
        // A slow answer to an older search must not replace a newer one.
        if (request === latest.current) { setEntries(merged); setFailed(false); }
      } catch { if (request === latest.current) setFailed(true); }
    }, words ? 180 : 0);
    return () => clearTimeout(timer);
  }, [query, version, teamName]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const text = decision.trim();
    if (!text || !selected || saving) return;
    setSaving(true);
    try {
      const response = await fetch("/api/worklog/notes", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId: selected.sessionId, kind: "decision", text }) });
      if (!response.ok) throw new Error();
      setDecision(""); setQuery(""); setVersion(value => value + 1);
    } catch { setFailed(true); }
    finally { setSaving(false); }
  };
  const liveNode = (sessionId: string) => [...sessions.entries()].find(([, session]) => session.sessionId === sessionId)?.[0];

  return <div className="timeline worklog">
    <div className="timeline-bar">
      <label className="worklog-search"><Codicon name="search" size={13} /><input aria-label="Search the work log" placeholder="Search decisions and past chats" value={query} onChange={event => setQuery(event.target.value)} />{query && <button type="button" aria-label="Clear search" onClick={() => setQuery("")}><Codicon name="close" size={12} /></button>}</label>
    </div>
    <div className="timeline-scroll" aria-live="polite">
      {failed ? <p className="timeline-note" role="alert">The work log could not be read. Try again in a moment.</p>
        : !entries ? <p className="timeline-note">Loading…</p>
        : !entries.length ? <p className="timeline-note">{query.trim() ? "Nothing found. Try fewer or different words." : <>No decisions yet. Write one below, or have an agent run <code>pane log decision …</code></>}</p>
        : <ol aria-label={query.trim() ? "Search results" : "Latest decisions and notes"}>{entries.map((entry, index) => {
          const nodeId = liveNode(entry.sessionId);
          const content = <>
            <time dateTime={new Date(entry.at).toISOString()}>{day(entry.at)}</time>
            <span className="timeline-mark" data-tone={entry.kind === "decision" ? "done" : entry.kind === "asked" ? "you" : undefined}><Codicon name={entry.kind === "decision" ? "check" : entry.kind === "note" ? "note" : entry.kind === "asked" ? "comment" : "sparkle"} size={12} /></span>
            <span className="timeline-text"><span className="timeline-title"><strong>{kindLabel[entry.kind]}</strong><span className="worklog-chat">{entry.author && `${entry.author} · `}{entry.chat}{!nodeId && !entry.author && " · chat deleted"}</span></span><span className="worklog-text">{entry.text}</span></span>
          </>;
          return <li key={`${entry.sessionId}-${entry.at}-${index}`}>{nodeId
            ? <button type="button" className="timeline-row" title={`Open ${entry.chat}`} onClick={() => useStore.getState().openSessionInFocus(nodeId)}>{content}</button>
            : <div className="timeline-row" data-gone="true">{content}</div>}</li>;
        })}</ol>}
    </div>
    <p className="worklog-sharing">{teamName ? "Decisions and notes are shared with your team. Chats stay private." : "Only on this computer. Sign in under People to share decisions with your team."}</p>
    <form className="worklog-add" onSubmit={save}>
      <input aria-label="Write down a decision" placeholder={selected ? `A decision made in “${selected.customName || selected.agentName}”` : "Open a chat to write down a decision"} value={decision} maxLength={2000} disabled={!selected || saving} onChange={event => setDecision(event.target.value)} />
      <button type="submit" disabled={!selected || saving || !decision.trim()}>Save</button>
    </form>
  </div>;
}
