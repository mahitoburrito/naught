import { useEffect } from "react";
import { useStore } from "../stores/useStore";
import { isMac, lastAgentId, launchAgentChat, openNewAgentDialog } from "../utils/agentLauncher";

export function agentShortcut(event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">, mac = isMac()) {
  if (event.isComposing || event.altKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return null;
  if (!event.shiftKey && event.key.toLowerCase() === "n") return "choose";
  if (event.shiftKey && event.key.toLowerCase() === "n") return "again";
  // code is stable when Shift changes 1/2 into !/@ on the keyboard.
  if (event.shiftKey && (event.code === "Digit1" || event.key === "1")) return "claude";
  if (event.shiftKey && (event.code === "Digit2" || event.key === "2")) return "codex";
  return null;
}

export function useAgentShortcuts() {
  useEffect(() => {
    const runAction = (action: unknown) => {
      if (action !== "choose" && action !== "claude" && action !== "codex" && action !== "again") return;
      const state = useStore.getState();
      if (state.addAgentModalOpen || state.newSessionModalOpen || state.commandPaletteOpen || state.deleteSelection.length || document.querySelector("dialog[open]")) return;
      if (action === "choose") openNewAgentDialog();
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
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.electronAPI?.removeAllListeners("pane:new-agent");
    };
  }, []);
}
