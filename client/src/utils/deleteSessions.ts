import { useStore, type DeletedSession } from "../stores/useStore";
import { destroyCachedTerminal } from "../components/Terminal";

// Keep successful deletes and failures separate. A failed request must never
// remove a row or hide a running terminal.
export async function deleteSessions(nodeIds: string[]): Promise<string[]> {
  const initial = useStore.getState();
  // A new delete settles the one before it: its undo offer ends now, so
  // clearing several chats in a row never waits on a ten-second timer.
  if (initial.deleteToast) initial.setDeleteToast(null);
  const queue = [...new Set(nodeIds)];
  const failed: string[] = [];
  const deleted: DeletedSession[] = [];
  let expiresAt = Infinity;
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (queue.length) {
      const nodeId = queue.shift()!;
      const session = initial.sessions.get(nodeId);
      if (!session) continue;
      try {
        const started = Date.now();
        const response = await fetch(`/api/sessions/${encodeURIComponent(session.sessionId)}/soft-delete`, { method: "POST", signal: AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error("Delete failed");
        const result = await response.json();
        expiresAt = Math.min(expiresAt, typeof result.expiresAt === "number" ? result.expiresAt : started + 5000);
        deleted.push({ nodeId, sessionId: session.sessionId, sessionName: session.customName || session.agentName, session, node: initial.nodes.find((node) => node.id === nodeId), focused: initial.focusedSessionIds.includes(nodeId) });
        const state = useStore.getState();
        destroyCachedTerminal(session.sessionId);
        state.removeFocusedSession(nodeId); state.removeSession(nodeId); state.removeNode(nodeId);
        if (state.selectedNodeId === nodeId) { state.setSelectedNodeId(null); state.setSidebarOpen(false); }
      } catch { failed.push(nodeId); }
    }
  }));
  if (deleted.length) {
    const timeout = setTimeout(() => useStore.getState().setDeleteToast(null), Math.max(0, expiresAt - Date.now()));
    useStore.getState().setDeleteToast({ ...deleted[0], items: deleted, expiresAt, timeout });
  }
  return failed;
}

export async function undoDeletedSessions(items: DeletedSession[]): Promise<DeletedSession[]> {
  const failed: DeletedSession[] = [];
  await Promise.all(items.map(async (item) => {
    try {
      const response = await fetch(`/api/sessions/${encodeURIComponent(item.sessionId)}/undo-delete`, { method: "POST", signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error("Could not restore");
      const state = useStore.getState();
      if (item.session) state.addSession(item.nodeId, item.session);
      if (item.node && !state.nodes.some((node) => node.id === item.nodeId)) state.addNode(item.node);
      if (item.focused) state.addFocusedSession(item.nodeId);
    } catch { failed.push(item); }
  }));
  return failed;
}
