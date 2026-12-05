import { FocusLayoutTools } from "./FocusLayoutTools";
import { agentWorkingDirectory } from "../utils/agentLauncher";
import type { RefObject } from "react";
import { BookOpen, Code2, Globe, History, LayoutGrid, LineChart, PanelLeft, Users } from "lucide-react";
import { useStore } from "../stores/useStore";
import { useMultiplayerUI } from "./MultiplayerCanvas";
import { sidePanelShortcutLabel } from "./SidePanel";
import { ProbeLogo } from "./ProbeLogo";

/** The few places that are not a chat. Search, new chat and Add to Focus live
 *  in the chat list itself, so they are not repeated here. */
export function WorkspaceRail({ chatsOpen, toggleChats, addChats, triggerRef, tucked = false }: {
  /** Out of the way until the pointer reaches the left edge, or the keyboard enters it. */
  tucked?: boolean;
  chatsOpen: boolean;
  toggleChats: () => void;
  searchChats?: () => void;
  addChats: () => void;
  triggerRef: RefObject<HTMLButtonElement>;
}) {
  const store = useStore();
  const multiplayer = useMultiplayerUI();
  const sideOpen = store.canvasPanelOpen && store.viewMode === "focus";
  const canvasOn = sideOpen && store.sidePanelTab === "canvas";
  const timelineOn = sideOpen && store.sidePanelTab === "timeline";
  // The side panel floats over the workspace, so opening it from a full view
  // (diff, markdown, training) returns home first.
  const logOn = sideOpen && store.sidePanelTab === "log";
  const toggleSide = (tab: "canvas" | "timeline" | "log") => {
    if (sideOpen && store.sidePanelTab === tab) { store.setCanvasPanelOpen(false); return; }
    if (store.viewMode !== "focus") store.setViewMode("focus");
    store.openSidePanel(tab);
  };
  // Arranging only means something with two or more panes on screen.
  const canArrange = store.viewMode === "focus" && store.focusedSessionIds.filter(id => store.sessions.has(id)).length > 1;
  return <>
    {tucked && <span className="workspace-rail-edge" aria-hidden="true" />}
    <nav className="workspace-rail titlebar-no-drag" aria-label="Workspace navigation" data-tucked={tucked || undefined}>
    <button ref={triggerRef} type="button" aria-label={chatsOpen ? "Hide chats" : "Show chats"} title={`${chatsOpen ? "Hide" : "Show"} chats (⌘B)`} aria-expanded={chatsOpen} aria-controls="workspace-sessions" data-active={chatsOpen} onClick={toggleChats}><PanelLeft size={18} strokeWidth={1.6} /></button>
    {canArrange && <FocusLayoutTools addChats={addChats} />}
    <span className="workspace-rail-divider" />
    <button type="button" aria-label="Canvas" title={`Canvas (${sidePanelShortcutLabel()})`} aria-current={canvasOn ? "page" : undefined} aria-pressed={canvasOn} data-active={canvasOn} onClick={() => toggleSide("canvas")}><LayoutGrid size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Timeline" title="Timeline · everything your agents did" aria-pressed={timelineOn} data-active={timelineOn} onClick={() => toggleSide("timeline")}><History size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Work log" title="Work log · decisions and past chats" aria-pressed={logOn} data-active={logOn} onClick={() => toggleSide("log")}><BookOpen size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Web preview" title="Browser" data-active={store.browserPanelOpen} onClick={() => store.setBrowserPanelOpen(!store.browserPanelOpen)}><Globe size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Code editor" title="Code editor · /editor" data-active={store.editorOpen} onClick={() => store.editorOpen ? store.setEditorOpen(false) : store.openEditor(agentWorkingDirectory())}><Code2 size={18} strokeWidth={1.6} /></button>
    <div className="workspace-rail-bottom">
      <button type="button" aria-label="Model training" title="Model training" aria-current={store.viewMode === "research" ? "page" : undefined} onClick={() => { store.setSidebarOpen(false); store.setViewMode(store.viewMode === "research" ? "focus" : "research"); }}><LineChart size={18} strokeWidth={1.6} /></button>
      <button type="button" aria-label="People & shared sessions" title="People & shared sessions" onClick={multiplayer.show}><Users size={18} strokeWidth={1.6} />{multiplayer.unread > 0 && <span className="workspace-rail-dot" />}</button>
      <span className="workspace-rail-brand" aria-hidden="true"><ProbeLogo /></span>
    </div>
    </nav>
  </>;
}
