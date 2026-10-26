import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Terminal } from "../Terminal";
import { Codicon } from "../Codicon";
import { useStore } from "../../stores/useStore";

/** The live command UI, including custom skills, prompts, and nested menus.
 * It borrows the existing terminal only while this sheet is open. Nothing is
 * auto-selected or auto-dismissed, and closing the sheet sends no keystrokes.
 */
export function CommandDialog({ sessionId, command, agentName, color, cwd, onClose }: {
  sessionId: string; command: string; agentName: string; color: string; cwd: string; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<(text: string) => void>();
  const nodeId = useStore(state => [...state.sessions.entries()].find(([, session]) => session.sessionId === sessionId)?.[0] || sessionId);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => { if (previous?.isConnected) previous.focus(); };
  }, []);
  return createPortal(<dialog ref={dialog} className="chat-command-dialog" aria-label={`${agentName} commands`} onCancel={event => event.preventDefault()} onKeyDown={event => event.stopPropagation()}>
    <header><span><strong>{command === "/" ? "All commands" : command.split(/\s/)[0] || "Command"}</strong><small>{agentName}</small></span><button type="button" aria-label="Back to chat" onClick={onClose}><Codicon name="close" size={18} /></button></header>
    <div className="chat-command-terminal"><Terminal sessionId={sessionId} nodeId={nodeId} color={color} cwd={cwd} autoFocus restoreOnUnmount onReady={send => { input.current = send; }} /></div>
    <footer><span>Type to search or reply. Use ↑ ↓ and Enter to choose.</span><button type="button" onClick={() => input.current?.("\x1b")}>Esc · Back</button><button type="button" onClick={onClose}>Back to chat</button></footer>
  </dialog>, document.body);
}
