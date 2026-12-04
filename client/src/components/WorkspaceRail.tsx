import { FocusLayoutTools } from "./FocusLayoutTools";
import { agentWorkingDirectory, focusPickerShortcutLabel } from "../utils/agentLauncher";
import type { RefObject } from "react";
import { Code2, Bell, Globe, History, LayoutGrid, LineChart, MessagesSquare, Plus, Search, Users } from "lucide-react";
import { sidePanelShortcutLabel } from "./SidePanel";
import { useStore } from "../stores/useStore";
import { useMultiplayerUI } from "./MultiplayerCanvas";

/** Stable destinations beside both the canvas and the conversation. */
export function WorkspaceRail({ chatsOpen, toggleChats, searchChats, addChats, triggerRef }: {
  chatsOpen: boolean;
  toggleChats: () => void;
  searchChats: () => void;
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
  const toggleSide = (tab: "canvas" | "timeline") => {
    if (sideOpen && store.sidePanelTab === tab) { store.setCanvasPanelOpen(false); return; }
    if (store.viewMode !== "focus") store.setViewMode("focus");
    store.openSidePanel(tab);
  };
  const unread = store.agentActivityEvents.some(event => event.createdAt > store.activityLastSeenAt);
  return <nav className="workspace-rail titlebar-no-drag" aria-label="Workspace navigation">
    <button ref={triggerRef} type="button" aria-label={chatsOpen ? "Hide chats" : "Show chats"} title={`Chats (⌘B)`} aria-expanded={chatsOpen} aria-controls="workspace-sessions" data-active={chatsOpen} onClick={toggleChats}><MessagesSquare size={19} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Find a chat" title="Search chats" onClick={searchChats}><Search size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Add to Focus" title={`Add a chat or agent to Focus (${focusPickerShortcutLabel()})`} data-active={store.focusPickerOpen} onClick={() => store.setFocusPickerOpen(true)}><Plus size={19} strokeWidth={1.6} /></button>
    {store.viewMode === "focus" && <FocusLayoutTools addChats={addChats} />}
    <span className="workspace-rail-divider" />
    <button type="button" aria-label="Canvas" title={`Canvas beside your chats (${sidePanelShortcutLabel()})`} aria-current={canvasOn ? "page" : undefined} aria-pressed={canvasOn} data-active={canvasOn} onClick={() => toggleSide("canvas")}><LayoutGrid size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Timeline" title="Timeline · everything your agents did" aria-pressed={timelineOn} data-active={timelineOn} onClick={() => toggleSide("timeline")}><History size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Web preview" title="Web preview" data-active={store.browserPanelOpen} onClick={() => store.setBrowserPanelOpen(!store.browserPanelOpen)}><Globe size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Code editor" title="Code editor · /editor" data-active={store.editorOpen} onClick={() => store.editorOpen ? store.setEditorOpen(false) : store.openEditor(agentWorkingDirectory())}><Code2 size={18} strokeWidth={1.6} /></button>
    <button type="button" aria-label="Agent activity" title="Agent activity" data-active={store.activityCenterOpen} onClick={() => store.setActivityCenterOpen(!store.activityCenterOpen)}><Bell size={18} strokeWidth={1.6} />{unread && <span className="workspace-rail-dot" />}</button>
    <div className="workspace-rail-bottom">
      <button type="button" aria-label="Model training" title="Model training" aria-current={store.viewMode === "research" ? "page" : undefined} onClick={() => { store.setSidebarOpen(false); store.setViewMode(store.viewMode === "research" ? "focus" : "research"); }}><LineChart size={18} strokeWidth={1.6} /></button>
      <button type="button" aria-label="People & shared sessions" title="People & shared sessions" onClick={multiplayer.show}><Users size={18} strokeWidth={1.6} />{multiplayer.unread > 0 && <span className="workspace-rail-dot" />}</button>
    </div>
  </nav>;
}
