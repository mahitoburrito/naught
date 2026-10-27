import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ConversationTurn } from "./WorkTurn";

/** Small, real navigation targets for the conversation, independent of the chat list. */
export function ChatHistoryRail({ turns, scrollRef, contentRef, onNavigate }: {
  turns: ConversationTurn[];
  scrollRef: RefObject<HTMLDivElement>;
  contentRef: RefObject<HTMLElement>;
  onNavigate: () => void;
}) {
  const railRef = useRef<HTMLElement>(null);
  const [currentId, setCurrentId] = useState(turns[0]?.id);
  const turnIds = JSON.stringify(turns.map(turn => turn.id));

  useLayoutEffect(() => {
    const scroll = scrollRef.current, content = contentRef.current;
    if (!scroll || !content) return;
    const ids = new Set<string>(JSON.parse(turnIds));
    const targets = Array.from(content.querySelectorAll<HTMLElement>("[data-chat-turn]"))
      .filter(node => ids.has(node.dataset.chatTurn!));
    let positions: { id: string; top: number }[] = [];
    let frame = 0;
    const update = () => {
      const anchor = scroll.scrollTop + Math.min(96, scroll.clientHeight / 4);
      const atEnd = scroll.scrollHeight > scroll.clientHeight && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 8;
      const current = atEnd ? positions.at(-1) : [...positions].reverse().find(item => item.top <= anchor) || positions[0];
      if (current) setCurrentId(current.id);
    };
    const measure = () => {
      const top = scroll.getBoundingClientRect().top;
      positions = targets.map(node => ({ id: node.dataset.chatTurn!, top: node.getBoundingClientRect().top - top + scroll.scrollTop }));
      update();
    };
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(scroll); observer.observe(content);
    scroll.addEventListener("scroll", onScroll, { passive: true });
    measure();
    return () => { observer.disconnect(); scroll.removeEventListener("scroll", onScroll); cancelAnimationFrame(frame); };
  }, [turnIds, scrollRef, contentRef]);

  useLayoutEffect(() => {
    const rail = railRef.current;
    const button = rail?.querySelector<HTMLButtonElement>('[aria-current="location"]');
    if (rail && button && (button.offsetTop < rail.scrollTop || button.offsetTop + button.offsetHeight > rail.scrollTop + rail.clientHeight)) {
      rail.scrollTop = button.offsetTop - rail.clientHeight / 2;
    }
  }, [currentId]);

  if (turns.length < 2) return null;
  const jump = (index: number, focus = false) => {
    const scroll = scrollRef.current;
    const turn = turns[index];
    const target = Array.from(contentRef.current?.querySelectorAll<HTMLElement>("[data-chat-turn]") || [])
      .find(node => node.dataset.chatTurn === turn.id);
    if (!scroll || !target) return;
    onNavigate();
    scroll.scrollTop = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight,
      target.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 24));
    setCurrentId(turn.id);
    if (focus) railRef.current?.querySelectorAll<HTMLButtonElement>("button")[index]?.focus({ preventScroll: true });
  };
  return <nav ref={railRef} className="chat-history-rail" aria-label="Conversation timeline">
    {turns.map((turn, index) => {
      const text = turn.user?.text || turn.user?.attachments?.[0]?.name || turn.messages.find(message => message.text)?.text || "Agent update";
      const label = `Message ${index + 1}: ${text.replace(/\s+/g, " ").trim().slice(0, 140)}`;
      return <button key={turn.id} type="button" aria-label={`Go to message ${index + 1}: ${text.replace(/\s+/g, " ").trim().slice(0, 140)}`} title={label}
        aria-current={currentId === turn.id ? "location" : undefined} tabIndex={currentId === turn.id ? 0 : -1}
        onClick={() => jump(index)} onKeyDown={event => {
          const next = event.key === "ArrowDown" ? Math.min(turns.length - 1, index + 1)
            : event.key === "ArrowUp" ? Math.max(0, index - 1)
            : event.key === "Home" ? 0 : event.key === "End" ? turns.length - 1 : null;
          if (next !== null) { event.preventDefault(); event.stopPropagation(); jump(next, true); }
        }}><span /></button>;
    })}
  </nav>;
}
