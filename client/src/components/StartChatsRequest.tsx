import { useState } from "react";
import { useStore } from "../stores/useStore";

/**
 * An agent asked to start other chats. It said how many and why, and waits.
 * The answer is the user's: nothing starts until they allow it.
 */
export function StartChatsRequest({ request, agentName }: { request: { id: string; count: number; reason: string }; agentName: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const answer = async (allow: boolean) => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/agent-chats/requests/${encodeURIComponent(request.id)}/answer`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ allow }) });
      // Already answered elsewhere is fine: the card only needs to go away.
      if (!response.ok && response.status !== 409) throw new Error((await response.json().catch(() => ({}))).error || "Please try again.");
      const store = useStore.getState();
      for (const [nodeId, session] of store.sessions) if (session.spawnRequest?.id === request.id) store.updateSession(nodeId, { spawnRequest: undefined });
    } catch (error) { setError((error as Error).message); setBusy(false); }
  };
  const chats = `${request.count} ${request.count === 1 ? "chat" : "chats"}`;
  return <div className="pane-offline pane-start-request">
    <div className="pane-offline-card" role="alertdialog" aria-label={`${agentName} wants to start ${chats}`}>
      <span className="pane-offline-dot" aria-hidden="true" />
      <span className="pane-offline-copy"><strong>{agentName} wants to start {chats}</strong><small title={request.reason}>{request.reason || "It did not say why."}</small></span>
      <button type="button" className="pane-start-deny" disabled={busy} onClick={() => void answer(false)}>Don’t allow</button>
      <button type="button" disabled={busy} onClick={() => void answer(true)}>Allow {chats}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
