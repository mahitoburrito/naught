import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { BookOpen, History, Map as MapIcon, Maximize2, Minimize2, X } from "lucide-react";
import { MAX_CANVAS_PANEL_WIDTH, MIN_CANVAS_PANEL_WIDTH, useStore, type SidePanelTab } from "../stores/useStore";
import { SessionTimeline } from "./SessionTimeline";
import { WorkLog } from "./WorkLog";

const tabs: { id: SidePanelTab; label: string; Icon: typeof MapIcon }[] = [
  { id: "canvas", label: "Canvas", Icon: MapIcon },
  { id: "timeline", label: "Timeline", Icon: History },
  { id: "log", label: "Log", Icon: BookOpen },
];

export const sidePanelShortcutLabel = () => (/mac/i.test(navigator.platform) ? "⇧⌘M" : "Ctrl+Shift+M");

/** One side surface over the workspace: the canvas map, the recorded
 *  timeline and the work log. It never replaces the panes underneath, and Escape closes it. */
export function SidePanel({ children }: { children: ReactNode }) {
  const open = useStore(state => state.canvasPanelOpen);
  const tab = useStore(state => state.sidePanelTab);
  const width = useStore(state => state.canvasPanelWidth);
  const viewMode = useStore(state => state.viewMode);
  // The canvas is a map and wants room; the timeline is a list and stays a strip.
  const canvasWide = useStore(state => state.canvasPanelWide);
  const wide = tab === "canvas" && canvasWide;
  const setWide = (next: boolean | ((value: boolean) => boolean)) => useStore.getState().setCanvasPanelWide(typeof next === "function" ? next(useStore.getState().canvasPanelWide) : next);
  const [dragging, setDragging] = useState(false);
  const panel = useRef<HTMLElement>(null);

  const close = useCallback(() => useStore.getState().setCanvasPanelOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      // Escape while typing, or inside a menu or dialog, belongs to that control.
      if ((event.target as Element | null)?.closest?.("textarea, input, select, [contenteditable='true'], dialog, [role='menu'], .xterm")) return;
      if (!panel.current?.contains(document.activeElement) && document.activeElement !== document.body) return;
      event.preventDefault(); event.stopPropagation(); close();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, close]);

  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (wide) return;
    event.preventDefault();
    const right = panel.current?.getBoundingClientRect().right ?? window.innerWidth;
    setDragging(true);
    const move = (moveEvent: PointerEvent) => useStore.getState().setCanvasPanelWidth(right - moveEvent.clientX);
    const stop = () => {
      setDragging(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };
  const resizeWithKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    useStore.getState().setCanvasPanelWidth(width + (event.key === "ArrowLeft" ? 32 : -32));
  };

  // Full views (diff, markdown, research) own the whole window.
  if (!open || viewMode !== "focus") return null;

  return <aside ref={panel} className="side-panel" data-wide={wide} data-dragging={dragging} data-tab={tab} aria-label={tab === "canvas" ? "Canvas" : tab === "timeline" ? "Timeline" : "Work log"} style={wide ? undefined : { width }}>
    <div className="side-panel-resize" role="separator" aria-orientation="vertical" aria-label="Resize side panel" aria-valuemin={MIN_CANVAS_PANEL_WIDTH} aria-valuemax={MAX_CANVAS_PANEL_WIDTH} aria-valuenow={width} tabIndex={wide ? -1 : 0} onPointerDown={startResize} onKeyDown={resizeWithKeys} onDoubleClick={() => { if (tab === "canvas") setWide(value => !value); }} />
    <header className="side-panel-header">
      <div className="side-panel-tabs" role="tablist" aria-label="Side panel">
        {tabs.map(({ id, label, Icon }) => <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => useStore.getState().openSidePanel(id)}><Icon size={14} strokeWidth={1.7} />{label}</button>)}
      </div>
      <div className="side-panel-actions">
        {tab === "canvas" && <button type="button" aria-label={wide ? "Shrink to the side" : "Expand canvas"} title={wide ? "Shrink to the side" : "Expand"} aria-pressed={wide} onClick={() => setWide(value => !value)}>{wide ? <Minimize2 size={14} strokeWidth={1.7} /> : <Maximize2 size={14} strokeWidth={1.7} />}</button>}
        <button type="button" aria-label="Close side panel" title={`Close (${sidePanelShortcutLabel()})`} onClick={close}><X size={15} strokeWidth={1.7} /></button>
      </div>
    </header>
    <div className="side-panel-body" role="tabpanel">
      {tab === "canvas" ? children : tab === "timeline" ? <SessionTimeline /> : <WorkLog />}
    </div>
  </aside>;
}
