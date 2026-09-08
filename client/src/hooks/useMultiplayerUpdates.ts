import { useEffect, useRef, useState } from "react";

export type MultiplayerSyncStatus = "connecting" | "live" | "reconnecting";

/** Pushes are hints; an authenticated snapshot always repairs missed updates. */
export function useMultiplayerUpdates(
  accountId: string | undefined,
  refresh: (signal: AbortSignal) => Promise<void>,
  onError: (error: any) => void,
) {
  const refreshRef = useRef(refresh), errorRef = useRef(onError);
  refreshRef.current = refresh; errorRef.current = onError;
  const [status, setStatus] = useState<MultiplayerSyncStatus>("connecting");
  useEffect(() => {
    setStatus("connecting");
    if (!accountId) return;
    let disposed = false, inFlight = false, queued = false, socketReady = false;
    let socket: WebSocket | undefined, controller: AbortController | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0, lastSignal = Date.now();

    const load = async () => {
      if (disposed) return;
      if (inFlight) { queued = true; return; }
      inFlight = true;
      const request = new AbortController(); controller = request;
      const timeout = setTimeout(() => request.abort(), 8000);
      try {
        await refreshRef.current(request.signal);
        if (!disposed && !request.signal.aborted) setStatus(socketReady ? "live" : "reconnecting");
      } catch (error) {
        if (!disposed) { setStatus("reconnecting"); errorRef.current(error); }
      } finally {
        clearTimeout(timeout); inFlight = false;
        if (queued && !disposed) { queued = false; void load(); }
      }
    };
    const connect = () => {
      if (disposed) return;
      clearTimeout(reconnect);
      socketReady = false;
      const current = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws?multiplayer=1&updates=1`);
      socket = current; lastSignal = Date.now();
      current.onmessage = event => {
        if (disposed || socket !== current) return;
        try {
          const message = JSON.parse(event.data);
          if (!["ready", "workspace-updated", "heartbeat"].includes(message.type)) return;
          lastSignal = Date.now();
          if (message.type === "ready") { socketReady = true; attempts = 0; void load(); }
          if (message.type === "workspace-updated") void load();
        } catch { /* The next snapshot recovers from an invalid hint. */ }
      };
      current.onerror = () => current.close();
      current.onclose = () => {
        if (disposed || socket !== current) return;
        socketReady = false; setStatus("reconnecting");
        reconnect = setTimeout(connect, Math.min(500 * 2 ** attempts++, 5000));
      };
    };
    const online = () => {
      if (!socket || socket.readyState === WebSocket.CLOSED || Date.now() - lastSignal > 25000) {
        const stale = socket; socket = undefined; stale?.close(); connect();
      }
      void load();
    };
    const offline = () => { socketReady = false; setStatus("reconnecting"); socket?.close(); };
    const visible = () => { if (!document.hidden) online(); };
    connect(); void load();
    // Fallback also repairs lost hints and changes in native agent state.
    const poll = setInterval(() => {
      if (Date.now() - lastSignal > 25000) online();
      else void load();
    }, 2500);
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", visible);
    return () => {
      disposed = true; controller?.abort(); clearTimeout(reconnect); clearInterval(poll); socket?.close();
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [accountId]);
  return status;
}
