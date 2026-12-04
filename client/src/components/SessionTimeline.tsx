import { useEffect, useMemo, useState } from "react";
import { useStore } from "../stores/useStore";
import { AgentIcon, getAgentAccentColor } from "./AgentIcon";
import { Codicon } from "./Codicon";

export interface TimelineEvent {
  id: string; at: number; sessionId: string;
  type: "created" | "restored" | "status" | "prompt" | "tool" | "turn" | "exited" | "deleted";
  status?: string; previous?: string; text?: string; tool?: string; durationMs?: number;
  outcome?: "finished" | "needs_input" | "error" | "stopped";
  source?: string; agentId?: string; name?: string; live?: boolean; nodeId?: string;
}
export interface TimelineRow { key: string; at: number; sessionId: string; icon: string; tone: "plain" | "attention" | "error" | "done" | "you"; title: string; detail?: string; }

export function formatDuration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** Turn recorded events (newest first) into readable rows. Runs of tool calls
 *  from one chat fold into a single row, and routine status flips are dropped
 *  because the turn row already says how the work ended. */
export function timelineRows(events: TimelineEvent[]): TimelineRow[] {
  const rows: TimelineRow[] = [];
  let tools: { row: TimelineRow; names: string[]; count: number } | null = null;
  for (const event of events) {
    if (event.type === "tool") {
      const name = event.tool || "a tool";
      if (tools && tools.row.sessionId === event.sessionId) {
        tools.count++;
        if (!tools.names.includes(name)) tools.names.push(name);
        tools.row.title = `Used ${tools.count} tools`;
        tools.row.detail = tools.names.slice(0, 6).join(", ");
        continue;
      }
      const row: TimelineRow = { key: event.id, at: event.at, sessionId: event.sessionId, icon: "tools", tone: "plain", title: `Used ${name}` };
      tools = { row, names: [name], count: 1 };
      rows.push(row);
      continue;
    }
    // A status flip in the middle of work does not break a run of tools.
    if (event.type === "status" && tools?.row.sessionId === event.sessionId && (event.status === "running" || event.status === "tool_calling")) continue;
    tools = null;
    const base = { key: event.id, at: event.at, sessionId: event.sessionId };
    if (event.type === "created") rows.push({ ...base, icon: "play", tone: "plain", title: "Started" });
    else if (event.type === "restored") rows.push({ ...base, icon: "history", tone: "plain", title: "Restored" });
    else if (event.type === "prompt") rows.push({ ...base, icon: event.source === "command" ? "terminal" : "comment", tone: "you", title: event.source === "command" ? "Ran a command" : "Asked", detail: event.text });
    else if (event.type === "turn") {
      const time = formatDuration(event.durationMs || 0);
      if (event.outcome === "finished") rows.push({ ...base, icon: "check", tone: "done", title: `Finished in ${time}` });
      else if (event.outcome === "needs_input") rows.push({ ...base, icon: "bell", tone: "attention", title: `Needs you after ${time}` });
      else if (event.outcome === "error") rows.push({ ...base, icon: "error", tone: "error", title: `Hit an error after ${time}` });
      else rows.push({ ...base, icon: "debug-stop", tone: "plain", title: `Stopped after ${time}` });
    }
    else if (event.type === "status") {
      // A turn row follows any change out of work; only changes that happen
      // while idle are news by themselves.
      const fromWork = event.previous === "running" || event.previous === "tool_calling";
      if (fromWork) continue;
      if (event.status === "waiting_input") rows.push({ ...base, icon: "bell", tone: "attention", title: "Needs you" });
      else if (event.status === "error") rows.push({ ...base, icon: "error", tone: "error", title: "Error" });
    }
    else if (event.type === "exited") rows.push({ ...base, icon: "debug-disconnect", tone: "plain", title: "Ended" });
  }
  return rows;
}

export const dayLabel = (at: number, now = Date.now()) => {
  const day = new Date(at), today = new Date(now);
  const start = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(today) - start(day)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
};
const clock = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** Everything the agents did, newest first, recorded on this computer. */
export function SessionTimeline() {
  const sessions = useStore(state => state.sessions);
  const selectedNodeId = useStore(state => state.selectedNodeId);
  const [events, setEvents] = useState<TimelineEvent[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [scope, setScope] = useState<"all" | "chat">("all");
  const selected = selectedNodeId ? sessions.get(selectedNodeId) : undefined;
  const scopedId = scope === "chat" ? selected?.sessionId : undefined;

  useEffect(() => {
    let disposed = false, inFlight = false;
    const load = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const query = new URLSearchParams({ limit: "400" });
        if (scopedId) query.set("sessionId", scopedId);
        const response = await fetch(`/api/recordings?${query}`, { signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error(String(response.status));
        const data = await response.json();
        if (!disposed) { setEvents(Array.isArray(data.events) ? data.events : []); setFailed(false); }
      } catch { if (!disposed) setFailed(true); }
      finally { inFlight = false; }
    };
    setEvents(null); setFailed(false);
    void load();
    const timer = setInterval(load, 3000);
    return () => { disposed = true; clearInterval(timer); };
  }, [scopedId]);

  const bySession = useMemo(() => new Map(Array.from(sessions, ([nodeId, session]) => [session.sessionId, { nodeId, session }])), [sessions]);
  const names = useMemo(() => {
    const result = new Map<string, { name: string; agentId?: string }>();
    // Events are newest first, so the first name seen for a chat is its latest.
    for (const event of events || []) if (event.name && !result.has(event.sessionId)) result.set(event.sessionId, { name: event.name, agentId: event.agentId });
    return result;
  }, [events]);
  const rows = useMemo(() => timelineRows(events || []), [events]);
  const groups = useMemo(() => {
    const result: { label: string; rows: TimelineRow[] }[] = [];
    for (const row of rows) {
      const label = dayLabel(row.at);
      if (result.at(-1)?.label !== label) result.push({ label, rows: [] });
      result.at(-1)!.rows.push(row);
    }
    return result;
  }, [rows]);

  return <div className="timeline">
    <div className="timeline-bar">
      <span className="timeline-recording" title="Starts, prompts, tools and turn times are saved on this computer. Deleting a chat deletes its recording."><i aria-hidden="true" />Recording every agent</span>
      <div className="timeline-scope" role="group" aria-label="Timeline scope">
        <button type="button" aria-pressed={scope === "all"} onClick={() => setScope("all")}>All chats</button>
        <button type="button" aria-pressed={scope === "chat"} disabled={!selected} title={selected ? undefined : "Select a chat first"} onClick={() => setScope("chat")}>This chat</button>
      </div>
    </div>
    <div className="timeline-scroll">
      {events === null && !failed && <p className="timeline-note">Loading the timeline…</p>}
      {failed && events === null && <p className="timeline-note" role="alert">The timeline could not be loaded. It will retry on its own.</p>}
      {events !== null && rows.length === 0 && <p className="timeline-note">{scope === "chat" ? "Nothing recorded for this chat yet." : "Nothing recorded yet. Start an agent and its work shows up here."}</p>}
      {groups.map(group => <section key={group.label} aria-label={group.label}>
        <h3>{group.label}</h3>
        <ol>
          {group.rows.map(row => {
            const live = bySession.get(row.sessionId);
            const known = names.get(row.sessionId);
            const name = live ? live.session.customName || live.session.agentName : known?.name || "Deleted chat";
            const agentId = live?.session.agentId || known?.agentId;
            const content = <>
              <time>{clock(row.at)}</time>
              <span className="timeline-mark" data-tone={row.tone} aria-hidden="true"><Codicon name={row.icon} size={12} /></span>
              <span className="timeline-text">
                <span className="timeline-title"><strong>{row.title}</strong><span className="timeline-chat">{agentId && <AgentIcon agentId={agentId} iconId={agentId} className="h-[11px] w-[11px]" style={{ color: getAgentAccentColor(agentId, live?.session.customColor || live?.session.color) }} />}<span>{name}</span></span></span>
                {row.detail && <span className="timeline-detail">{row.detail}</span>}
              </span>
            </>;
            return <li key={row.key}>
              {live
                ? <button type="button" className="timeline-row" title={`Open ${name}`} onClick={() => useStore.getState().openSessionInFocus(live.nodeId)}>{content}</button>
                : <div className="timeline-row" data-gone="true">{content}</div>}
            </li>;
          })}
        </ol>
      </section>)}
    </div>
  </div>;
}
