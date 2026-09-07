import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../stores/useStore";
import { deleteSessions } from "../utils/deleteSessions";

export function DeleteSessionsDialog() {
  const ids = useStore((s) => s.deleteSelection);
  const sessions = useStore((s) => s.sessions);
  const toast = useStore((s) => s.deleteToast);
  const requestDelete = useStore((s) => s.requestDeleteSessions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const working = ids.filter((id) => ["running", "tool_calling", "waiting_input", "creating"].includes(sessions.get(id)?.status || "")).length;
  useEffect(() => {
    if (ids.length) { dialog.current?.showModal(); }
    else { setError(""); dialog.current?.close(); }
  }, [ids]);
  const confirm = async () => {
    if (busy || toast) return;
    setBusy(true); setError("");
    try {
      const failed = await deleteSessions(ids);
      requestDelete(failed);
      if (failed.length) setError(`${failed.length} could not be deleted. They are still here.`);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not delete. Try again."); }
    finally { setBusy(false); }
  };
  return createPortal(<dialog ref={dialog} className="delete-dialog" aria-labelledby="delete-title" onCancel={(event) => { event.preventDefault(); if (!busy) requestDelete([]); }}>
    <h2 id="delete-title">Delete {ids.length} {ids.length === 1 ? "chat" : "chats"}?</h2>
    <p>{working ? `${working} still working or waiting. Deleting will stop them. ` : ""}You can undo for 10 seconds.</p>
    <ul>{ids.map((id) => <li key={id}>{sessions.get(id)?.customName || sessions.get(id)?.agentName || "Chat"}</li>)}</ul>
    {toast && <p role="status">Undo or dismiss your last delete first.</p>}
    {error && <p role="alert" className="chat-send-error">{error}</p>}
    <div className="delete-dialog-actions"><button type="button" autoFocus disabled={busy} onClick={() => requestDelete([])}>Keep chats</button><button type="button" className="delete-confirm" disabled={busy || !!toast || !ids.length} onClick={() => void confirm()}>{busy ? "Deleting…" : `Delete ${ids.length}`}</button></div>
  </dialog>, document.body);
}
