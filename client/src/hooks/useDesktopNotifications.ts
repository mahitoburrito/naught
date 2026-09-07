import { useEffect, useRef } from "react";
import { useStore } from "../stores/useStore";

/** One quiet bell entry after a working turn settles. Startup and reconnects
 * do not count as finished work; tool/waiting transitions never ring. */
export function useDesktopNotifications() {
  const sessions = useStore((s) => s.sessions);
  const enabled = useStore((s) => s.completionNotifications);
  const mounted = useRef(true);
  const worked = useRef(new Set<string>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    for (const [id, timer] of timers.current) {
      if (!enabled || sessions.get(id)?.status !== "idle") {
        clearTimeout(timer); timers.current.delete(id);
      }
    }
    for (const [nodeId, session] of sessions) {
      if (!enabled) { worked.current.delete(nodeId); continue; }
      if (session.status === "running" || session.status === "tool_calling") worked.current.add(nodeId);
      if (session.status === "disconnected" || session.status === "error") worked.current.delete(nodeId);
      if (session.status !== "idle" || !worked.current.has(nodeId) || timers.current.has(nodeId)) continue;
      timers.current.set(nodeId, setTimeout(async () => {
        const state = useStore.getState();
        const current = state.sessions.get(nodeId);
        if (!state.completionNotifications || current?.status !== "idle" || !worked.current.has(nodeId)) { timers.current.delete(nodeId); return; }
        // A silent terminal can look idle while a tool is still running.
        // Require a finished transcript before calling Codex/Claude done.
        if (/codex|claude/i.test(current.agentId)) {
          try {
            const response = await fetch(`/api/sessions/${encodeURIComponent(current.sessionId)}/messages`, { signal: AbortSignal.timeout(8000) });
            const transcript = await response.json();
            const last = transcript.messages?.filter((message: { role: string }) => message.role !== "system").at(-1);
            if (!response.ok || transcript.state !== "ready" || transcript.working === true || last?.role !== "assistant") { timers.current.delete(nodeId); return; }
          } catch { timers.current.delete(nodeId); return; }
        }
        timers.current.delete(nodeId);
        if (!mounted.current || !useStore.getState().completionNotifications || useStore.getState().sessions.get(nodeId)?.status !== "idle" || !worked.current.has(nodeId)) return;
        worked.current.delete(nodeId);
        const name = current.customName || current.agentName || current.sessionId;
        state.addAgentActivityEvent({ nodeId, sessionId: current.sessionId, title: name,
          body: `${name} has finished`, status: "idle", color: "#86efac", repoPath: current.originalCwd || current.cwd });
      }, 1500));
    }
    for (const id of worked.current) if (!sessions.has(id)) worked.current.delete(id);
  }, [sessions, enabled]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; timers.current.forEach(clearTimeout); timers.current.clear(); }; }, []);
}
