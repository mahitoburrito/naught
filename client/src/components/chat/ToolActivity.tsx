import { useId, useState } from "react";
import { Codicon } from "../Codicon";
import { ToolCallCard } from "./ToolCallCard";
import type { ChatMessage } from "./chatModel";

export function groupMessages(messages: ChatMessage[]): ChatMessage[][] {
  const groups: ChatMessage[][] = [];
  for (const message of messages) {
    const last = groups[groups.length - 1];
    if (message.role === "tool" && last?.[0].role === "tool") last.push(message);
    else groups.push([message]);
  }
  return groups;
}

export function ToolActivity({ messages, onOpenLink, onInspect }: { messages: ChatMessage[]; onOpenLink: (url: string) => void; onInspect: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const running = messages.filter((message) => message.toolStatus === "running").length;
  const errors = messages.filter((message) => message.toolStatus === "error").length;
  return <div className="chat-tool-activity">
    <button type="button" className="chat-activity-trigger" aria-expanded={expanded} aria-controls={id} onClick={() => { onInspect(); setExpanded((open) => !open); }}>
      <Codicon name={running ? "loading" : "checklist"} size={14} className={running ? "codicon-modifier-spin" : ""} />
      <span>{running ? "Working with tools" : `Used ${messages.length} tool${messages.length === 1 ? "" : "s"}`}</span>
      {running > 0 && <span className="chat-activity-count">{running} running</span>}
      {errors > 0 && <span className="chat-activity-error">{errors} failed</span>}
      <Codicon name={expanded ? "chevron-up" : "chevron-down"} size={12} />
    </button>
    <div id={id} hidden={!expanded} className="chat-activity-cards">
      {messages.map((message) => <ToolCallCard key={message.id} message={message} onOpenLink={onOpenLink} onInspect={onInspect} />)}
    </div>
  </div>;
}
