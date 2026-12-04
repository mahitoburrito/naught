import { useId, useRef, useState, useMemo } from "react";
import { Codicon } from "../Codicon";
import { extractWebUrls } from "../../utils/webLinks";
import { formatToolValue, friendlyToolName, type ChatMessage } from "./chatModel";

export function ToolCallCard({ message, onOpenLink, onInspect, live = true }: { message: ChatMessage; onOpenLink: (url: string) => void; onInspect?: () => void;
  /** False once the turn is over: a step left "running" in the transcript was cut short, not still going. */
  live?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [selectedTab, setSelectedTab] = useState<"input" | "output" | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const id = useId();
  const inputTab = useRef<HTMLButtonElement>(null);
  const outputTab = useRef<HTMLButtonElement>(null);
  const tab = selectedTab ?? (message.toolOutput !== undefined ? "output" : "input");
  const recorded = message.toolStatus ?? "complete";
  const status = recorded === "running" && !live ? "interrupted" : recorded;
  const label = status === "interrupted" ? "Stopped" : status === "error" ? "Failed" : status === "running" ? "Running" : "Done";
  const value = useMemo(() => expanded ? formatToolValue(tab === "input" ? message.toolInput : message.toolOutput) : "", [expanded, tab, message.toolInput, message.toolOutput]);
  const links = useMemo(() => expanded && tab === "output" ? extractWebUrls(message.toolOutput || "") : [], [expanded, tab, message.toolOutput]);
  const changeTab = (next: "input" | "output") => { setSelectedTab(next); setCopyStatus(""); };

  return (
    <div className="chat-tool-card" data-status={status}>
      <button type="button" className="chat-tool-trigger" onClick={() => { onInspect?.(); setExpanded((open) => !open); }} aria-expanded={expanded} aria-controls={`${id}-details`}>
        <Codicon name={toolIcon(message.toolName)} size={16} />
        <span className="chat-tool-label">
          <strong title={message.toolName}>{friendlyToolName(message.toolName)}</strong>
          {message.toolSummary && <span title={message.toolSummary}>{message.toolSummary}</span>}
        </span>
        <span className="chat-tool-status"><Codicon name={status === "interrupted" ? "debug-stop" : status === "error" ? "error" : status === "running" ? "loading" : "check"} size={12} className={status === "running" ? "codicon-modifier-spin" : ""} />{label}</span>
        <Codicon name={expanded ? "chevron-up" : "chevron-down"} size={13} />
      </button>
      {expanded && (
        <section id={`${id}-details`} className="chat-tool-details" aria-label={`${friendlyToolName(message.toolName)} details`}>
          <div className="chat-tool-toolbar">
            <div role="tablist" aria-label="Tool details" onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
              event.preventDefault();
              const next = event.key === "Home" ? "input" : event.key === "End" ? "output" : tab === "input" ? "output" : "input";
              changeTab(next);
              (next === "input" ? inputTab : outputTab).current?.focus();
            }}>
              {(["input", "output"] as const).map((name) => <button key={name} ref={name === "input" ? inputTab : outputTab} type="button" role="tab" id={`${id}-${name}`} aria-selected={tab === name} aria-controls={`${id}-panel`} tabIndex={tab === name ? 0 : -1} onClick={() => changeTab(name)}>{name === "input" ? "Input" : "Output"}</button>)}
            </div>
            <button type="button" className="chat-copy-button" disabled={!value} aria-label={`Copy tool ${tab}`} onClick={async () => {
              try { await navigator.clipboard.writeText(value); setCopyStatus("Copied"); }
              catch { setCopyStatus("Could not copy. Select the text to copy it."); }
            }}><Codicon name="copy" size={13} />Copy</button>
          </div>
          <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`} tabIndex={0}>
            {value ? <pre className="chat-tool-code">{value}</pre> : <p className="chat-tool-empty">{tab === "output" && status === "running" ? "Waiting for the result…" : tab === "output" ? "No output was recorded." : "No input was recorded."}</p>}
            {links.length > 0 && <div className="chat-tool-links">{links.map((url) => <button type="button" key={url} onClick={() => onOpenLink(url)} title={url}><Codicon name="link-external" size={12} />{url}</button>)}</div>}
          </div>
          {copyStatus && <p className="chat-copy-status" role="status">{copyStatus}</p>}
        </section>
      )}
    </div>
  );
}

function toolIcon(name = "") {
  const normalized = name.toLowerCase();
  if (/bash|exec|command|shell/.test(normalized)) return "terminal";
  if (/read|file/.test(normalized)) return "file-code";
  if (/edit|patch|write/.test(normalized)) return "edit";
  if (/grep|search/.test(normalized)) return "search";
  if (/web|browse/.test(normalized)) return "globe";
  return "tools";
}
