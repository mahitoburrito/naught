import { SquarePen } from "lucide-react";
import { useStore } from "../stores/useStore";
import { ProbeLogo } from "./ProbeLogo";
import { WorkspaceViewButton } from "./WorkspaceChrome";
import { newAgentShortcutLabel, openNewAgentDialog } from "../utils/agentLauncher";

export function Header({ isFullscreen = false }: { isFullscreen?: boolean }) {
  const { sessions, selectedNodeId, focusedSessionIds, pinnedSessionIds, viewMode, addFocusedSession, setSidebarOpen, setViewMode } = useStore();
  const selectedSession = selectedNodeId ? sessions.get(selectedNodeId) : null;
  const canOpenFocus = !!selectedSession || focusedSessionIds.length > 0 || pinnedSessionIds.some(id => sessions.has(id));
  const openFocus = () => {
    if (!canOpenFocus) return;
    if (selectedNodeId && selectedSession) addFocusedSession(selectedNodeId);
    setSidebarOpen(false);
    setViewMode("focus");
  };
  return <header className={`workspace-topbar titlebar-drag ${isFullscreen ? "workspace-topbar-fullscreen" : ""}`}>
    <div className="workspace-topbar-brand"><ProbeLogo /></div>
    <span className="workspace-topbar-title">{viewMode === "research" ? "Model training" : "Canvas"}</span>
    <div className="workspace-topbar-actions titlebar-no-drag">
      <WorkspaceViewButton view="focus" onClick={openFocus} disabled={!canOpenFocus} title={canOpenFocus ? "Open chats in Focus" : "Select a chat to open Focus"} />
      <button type="button" className="pane-new-chat" aria-label="New agent" title={`New chat (${newAgentShortcutLabel()})`} onClick={openNewAgentDialog}><SquarePen size={17} strokeWidth={1.6} /></button>
    </div>
  </header>;
}
