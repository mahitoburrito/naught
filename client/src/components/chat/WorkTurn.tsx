import { useEffect, useId, useState, type ReactNode } from "react";
import { Codicon } from "../Codicon";
import { HighlightedMarkdown } from "../HighlightedMarkdown";
import { ToolCallCard } from "./ToolCallCard";
import { friendlyToolName, type ChatMessage } from "./chatModel";

export interface ConversationTurn { id: string; user?: ChatMessage; messages: ChatMessage[] }

export function conversationTurns(messages: ChatMessage[]): ConversationTurn[] {
  const turns: ConversationTurn[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      turns.push({ id: message.id, user: message, messages: [] });
      continue;
    }
    let current = turns[turns.length - 1];
    const previousTurn = current?.messages[current.messages.length - 1]?.turn?.id || current?.user?.turn?.id;
    if (!current || (message.turn && previousTurn && message.turn.id !== previousTurn)) {
      current = { id: message.turn?.id || message.id, messages: [] };
      turns.push(current);
    }
    current.messages.push(message);
  }
  return turns;
}

export function workParts(messages: ChatMessage[], active: boolean) {
  const explicitFinal = messages.some(m => m.phase === "final");
  const lastTool = messages.map(m => m.role).lastIndexOf("tool");
  const work: ChatMessage[] = [], answers: ChatMessage[] = [];
  messages.forEach((message, index) => {
    const final = message.role === "system" || message.phase === "final" || (!explicitFinal && !active && index > lastTool
      && message.role === "assistant" && !message.phase);
    (final ? answers : work).push(message);
  });
  return { work, answers };
}

export function elapsedLabel(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
}

export function WorkTurn({ turn, active, showDate, onOpenLink, onInspect, renderMessage }: {
  turn: ConversationTurn; active: boolean; showDate?: boolean; onOpenLink: (url: string) => void;
  onInspect: () => void; renderMessage: (message: ChatMessage) => ReactNode;
}) {
  // An explicit completed turn wins over a lagging process status.
  const metadata = turn.messages.find(m => m.turn)?.turn || turn.user?.turn;
  const running = active && metadata?.status !== "complete" && metadata?.status !== "interrupted";
  const { work, answers } = workParts(turn.messages, running);
  // Until someone chooses, the steps show while the agent works and stay open
  // when something failed, so what is happening is never behind a click.
  const [choice, setChoice] = useState<boolean | null>(null);
  // A long turn shows its latest steps, plus anything that failed; the rest is one click away.
  const [showAll, setShowAll] = useState(false);
  const [now, setNow] = useState(Date.now);
  const detailsId = useId();
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const start = Date.parse(metadata?.startedAt || turn.user?.timestamp || "");
  const duration = running && Number.isFinite(start) ? Math.max(0, now - start) : metadata?.durationMs;
  const stopped = metadata?.status === "interrupted";
  const label = running ? `Working${duration !== undefined ? ` for ${elapsedLabel(duration)}` : "…"}`
    : stopped ? `Stopped${duration !== undefined ? ` after ${elapsedLabel(duration)}` : ""}`
    : duration !== undefined ? `Worked for ${elapsedLabel(duration)}` : "Work details";
  const failures = work.filter(m => m.toolStatus === "error").length;
  const expanded = work.length > 0 && (choice ?? (running || failures > 0));
  const latest = work[work.length - 1];
  const RECENT = 6;
  const shown = showAll || work.length <= RECENT + 2 ? work : work.filter((message, index) => index >= work.length - RECENT || message.toolStatus === "error");
  const hiddenCount = work.length - shown.length;
  const latestComment = [...work].reverse().find(m => m.role === "assistant" && m.text);
  const date = turn.user?.timestamp;
  return <div className="chat-turn" data-chat-turn={turn.id}>
    {showDate && date && Number.isFinite(Date.parse(date)) && <time className="chat-date" dateTime={date}>{new Date(date).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>}
    {turn.user && renderMessage(turn.user)}
    {(work.length > 0 || running || duration !== undefined || stopped) && <section className="chat-work" aria-label="Agent work">
      <button type="button" className="chat-work-trigger" disabled={!work.length} aria-expanded={expanded} aria-controls={detailsId}
        onClick={() => { onInspect(); setChoice(!expanded); }}>
        <span>{label}</span>
        {work.length > 0 && <Codicon name={expanded ? "chevron-down" : "chevron-right"} size={12} />}
        {failures > 0 && <span className="chat-activity-error">{failures} failed</span>}
      </button>
      <div id={detailsId} className="chat-work-details" hidden={!expanded}>
        {hiddenCount > 0 && <button type="button" className="chat-work-earlier" onClick={() => setShowAll(true)}>Show {hiddenCount} earlier step{hiddenCount === 1 ? "" : "s"}</button>}
        {shown.map(message => <div key={message.id} className="chat-work-step" data-kind={message.role === "tool" ? "tool" : "note"}>
          {message.role === "tool" ? <ToolCallCard message={message} live={running} onOpenLink={onOpenLink} onInspect={onInspect} />
            : <HighlightedMarkdown text={message.text || ""} className="chat-message-markdown" onOpenLink={onOpenLink} />}
        </div>)}
      </div>
      {running && <div className="chat-work-live" role="status" data-with-steps={expanded}>
        {!expanded && latestComment && <HighlightedMarkdown text={latestComment.text || ""} className="chat-message-markdown" onOpenLink={onOpenLink} />}
        <span className="chat-current-step">{latest?.role === "tool" ? latest.toolSummary || friendlyToolName(latest.toolName) : latestComment ? "Working…" : "Waiting for the agent…"}</span>
      </div>}
    </section>}
    {answers.map(message => <div className="chat-turn-answer" key={message.id}>{renderMessage(message)}</div>)}
  </div>;
}
