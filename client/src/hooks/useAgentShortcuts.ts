import { useEffect } from "react";
import { useStore } from "../stores/useStore";
import { isLaunchAgent, isMac, lastAgentId, launchAgentChat, openNewAgentDialog } from "../utils/agentLauncher";

export function agentShortcut(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">, mac = isMac()) {
  if (event.isComposing || event.altKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return null;
  if (!event.shiftKey && event.key.toLowerCase() === "n") return "choose";
  if (event.shiftKey && event.key.toLowerCase() === "n") return "again";
  // code is stable when Shift changes 1/2 into !/@ on the keyboard.
  if (event.shiftKey && (event.code === "Digit1" || event.key === "1")) return "claude";
  if (event.shiftKey && (event.code === "Digit2" || event.key === "2")) return "codex";
  if (event.shiftKey && (event.code === "Digit3" || event.key === "3")) return "gemini";
  // Open: pick a chat to add to Focus, or start a new one from the same list.
  if (!event.shiftKey && event.key.toLowerCase() === "o") return "focus";
  // Close the chat pane in front. The chat itself keeps running.
  if (!event.shiftKey && event.key.toLowerCase() === "w") return "close-pane";
  // Shift keeps this apart from ⌘⌫, which clears a line of text while typing.
  if (event.shiftKey && event.key === "Backspace") return "delete-chat";
  return null;
}

export function useAgentShortcuts() {
  useEffect(() => {
    const runAction = (action: unknown) => {
      if (action !== "choose" && action !== "again" && action !== "focus" && action !== "close-pane" && action !== "delete-chat" && !isLaunchAgent(action)) return;
      const state = useStore.getState();
      if (action === "delete-chat") {
        // Always asks first; the dialog names the chat and offers undo.
        if (state.deleteSelection.length || document.querySelector("dialog[open]") || !state.selectedNodeId || !state.sessions.has(state.selectedNodeId)) return;
        state.requestDeleteSessions([state.selectedNodeId]);
        return;
      }
      if (action === "close-pane") {
        // Only Focus has panes to close. Elsewhere the key does nothing, so it
        // can never quit the app and stop every agent by accident.
        if (state.viewMode !== "focus" || document.querySelector("dialog[open]")) return;
        const pane = state.selectedNodeId && state.focusedSessionIds.includes(state.selectedNodeId) ? state.selectedNodeId : state.focusedSessionIds.at(-1);
        if (!pane) return;
        const rest = state.focusedSessionIds.filter(id => id !== pane);
        state.removeFocusedSession(pane);
        if (rest.length) state.setSelectedNodeId(rest.at(-1)!); else state.setViewMode("canvas");
        return;
      }
      if (state.addAgentModalOpen || state.newSessionModalOpen || state.commandPaletteOpen || state.deleteSelection.length || document.querySelector("dialog[open]")) return;
      if (action === "focus") state.setFocusPickerOpen(!state.focusPickerOpen);
      else if (state.focusPickerOpen) return;
      else if (action === "choose") openNewAgentDialog();
      else void launchAgentChat(action === "again" ? lastAgentId() : action);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const action = agentShortcut(event);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      runAction(action);
    };
    // Handle app shortcuts before the terminal can send them to the shell.
    window.addEventListener("keydown", onKeyDown, true);
    window.electronAPI?.on("pane:new-agent", runAction);
    window.electronAPI?.on("pane:shortcut", runAction);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.electronAPI?.removeAllListeners("pane:new-agent");
      window.electronAPI?.removeAllListeners("pane:shortcut");
    };
  }, []);
}
