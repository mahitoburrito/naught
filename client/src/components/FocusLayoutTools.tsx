import { useEffect, useRef, useState } from "react";
import { Columns2, Grid2X2, LayoutPanelTop, Pin, Plus, Rows2 } from "lucide-react";
import { useStore } from "../stores/useStore";
import type { FocusLayout } from "../utils/focusLayout";

const layouts = [
  { value: "grid", label: "Tile chats", Icon: Grid2X2 },
  { value: "columns", label: "Chat columns", Icon: Columns2 },
  { value: "rows", label: "Chat rows", Icon: Rows2 },
] as const;

/** Small rail controls; the conversations never lose a row to a toolbar. */
export function FocusLayoutTools({ addChats }: { addChats: () => void }) {
  const { focusLayout, setFocusLayout, pinnedSessionIds, sessions, openSessionsInFocus } = useStore();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); }
    };
    document.addEventListener("pointerdown", outside);
    root.current?.addEventListener("keydown", escape);
    const element = root.current;
    return () => { document.removeEventListener("pointerdown", outside); element?.removeEventListener("keydown", escape); };
  }, [open]);
  const pinned = pinnedSessionIds.filter(id => sessions.has(id));
  const choose = (layout: FocusLayout) => { setFocusLayout(layout); setOpen(false); trigger.current?.focus(); };
  return <>
    <div ref={root} className="focus-layout-control">
      <button ref={trigger} type="button" aria-label="Arrange chats" title="Arrange chats" aria-expanded={open} aria-controls="focus-layout-options" data-active={open} onClick={() => setOpen(value => !value)}><LayoutPanelTop size={18} strokeWidth={1.6} /></button>
      {open && <div id="focus-layout-options" className="focus-layout-options" role="group" aria-label="Chat layout">
        <div className="focus-layout-choices">{layouts.map(({ value, label, Icon }) => <button key={value} type="button" aria-label={label} title={label} aria-pressed={focusLayout === value} onClick={() => choose(value)}><Icon size={23} strokeWidth={1.5} /></button>)}</div>
        <button type="button" className="focus-pinned-action" disabled={!pinned.length} onClick={() => { openSessionsInFocus(pinned); setFocusLayout("grid"); setOpen(false); }}><Pin size={14} />Open pinned chats</button>
        <button type="button" className="focus-pinned-action" onClick={() => { setOpen(false); addChats(); }}><Plus size={14} />Choose several chats</button>
      </div>}
    </div>
  </>;
}
