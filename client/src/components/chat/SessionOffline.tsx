import { useState } from "react";
import { useStore } from "../../stores/useStore";

export function useAgentAction(sessionId: string, onRefresh?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const action = async (name: "stop" | "restart") => {
    if (busy) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/${name}`, { method: "POST" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Please try again.");
      if (name === "restart") {
        const store = useStore.getState();
        const entry = [...store.sessions.entries()].find(([, s]) => s.sessionId === sessionId);
        if (entry) store.updateSession(entry[0], { status: "running", isRestored: false });
      }
      onRefresh?.();
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return { busy, error, action };
}

/**
 * The one way a stopped session looks, in a chat and in a console alike:
 * what happened, what is kept, and the single button that brings it back.
 */
export function SessionOffline({ sessionId, agentId, title = "Session offline", detail, onRefresh }: {
  sessionId: string; agentId: string; title?: string; detail?: string; onRefresh?: () => void;
}) {
  const { busy, error, action } = useAgentAction(sessionId, onRefresh);
  // Claude and Codex reopen the same conversation. Other agents start over.
  const resumes = /claude|codex/i.test(agentId);
  return <div className="pane-offline">
    <div className="pane-offline-card" role="status">
      <span className="pane-offline-dot" aria-hidden="true" />
      <span className="pane-offline-copy"><strong>{title}</strong><small>{detail || (resumes ? "Your chat is saved. Resume to keep going." : "This agent stopped. Start it again to keep going.")}</small></span>
      <button type="button" disabled={busy} onClick={() => void action("restart")}>{busy ? "Starting…" : resumes ? "Resume chat" : "Start again"}</button>
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
