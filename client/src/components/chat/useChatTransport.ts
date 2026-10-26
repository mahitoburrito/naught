import { useCallback, useEffect, useRef, useState } from "react";
import { reconcilePending, isNativeMenuCommand, type ChatAttachment, type ChatMessage, type ChatResponse, type PendingMessage } from "./chatModel";

export function useChatTransport(sessionId: string, sharedAccount?: string) {
  const prefix = sharedAccount ? "/api/multiplayer/sessions" : "/api/sessions";
  const storageId = sharedAccount ? `${sharedAccount}:${sessionId}` : sessionId;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const pendingKey = `openui-chat-pending:${storageId}`;
  const [pending, setPending] = useState<PendingMessage[]>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(pendingKey) || "[]");
      return Array.isArray(saved) ? saved.filter((item) => item && !(item.delivery === "accepted" && isNativeMenuCommand(item.text || "")) && typeof item.id === "string" && typeof item.text === "string" && Array.isArray(item.existingUserIds)).map((item) => ({ ...item, delivery: item.delivery === "sending" ? "uncertain" : item.delivery })) : [];
    } catch { return []; }
  });
  useEffect(() => {
    try {
      if (pending.length) sessionStorage.setItem(pendingKey, JSON.stringify(pending));
      else sessionStorage.removeItem(pendingKey);
    } catch { /* Storage is optional. */ }
  }, [pending, pendingKey]);
  const [state, setState] = useState<ChatResponse["state"]>("connecting");
  const [connected, setConnected] = useState(false);
  const [working, setWorking] = useState<boolean | null>(null);
  const [goal, setGoal] = useState<ChatResponse["goal"]>(null);
  const [goalState, setGoalState] = useState<ChatResponse["goalState"]>("unavailable");
  const [startupPrompt, setStartupPrompt] = useState<ChatResponse["startupPrompt"]>(null);
  const [control, setControl] = useState<ChatResponse["control"]>();
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [accessEnded, setAccessEnded] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const messagesRef = useRef(messages);
  const refreshRef = useRef<() => void>(() => {});
  const awaitingRef = useRef<string | null>(null);
  const acceptedRef = useRef<(() => void) | undefined>();
  const ackTimer = useRef<ReturnType<typeof setTimeout>>();
  messagesRef.current = messages;

  useEffect(() => {
    let disposed = false;
    let denied = false;
    let lastSignal = Date.now();
    let inFlight = false;
    let queued = false;
    let controller: AbortController | undefined;
    let retryTimer: ReturnType<typeof setTimeout>;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    let etag = "";
    const load = async () => {
      if (disposed || denied) return;
      if (inFlight) { queued = true; return; }
      inFlight = true;
      controller = new AbortController();
      const timeout = setTimeout(() => controller?.abort(), 8000);
      try {
        const response = await fetch(`${prefix}/${encodeURIComponent(sessionId)}/messages`, { cache: "no-store", signal: controller.signal, headers: etag ? { "If-None-Match": etag } : {} });
        if (disposed || denied) return;
        if (response.status === 304) return;
        if (sharedAccount && [401, 403, 404].includes(response.status)) {
          denied = true; setAccessEnded(true); clearTimeout(retryTimer); clearTimeout(ackTimer.current);
          awaitingRef.current = null; setSending(false); setError("");
          setMessages([]); messagesRef.current = []; setPending([]); setConnected(false); socketRef.current?.close();
          setGoal(null); setGoalState("unavailable");
          throw new Error("Access ended");
        }
        if (!response.ok) throw new Error("Messages unavailable");
        const data = await response.json() as ChatResponse;
        if (disposed) return;
        if (!Array.isArray(data.messages) || !["ready", "connecting", "unavailable", "unsupported"].includes(data.state)) throw new Error("Invalid transcript");
        // An intermittent read failure must not erase the conversation.
        if (data.state === "ready") {
          etag = response.headers?.get("ETag") || "";
          setMessages(data.messages);
          messagesRef.current = data.messages;
          setPending((items) => reconcilePending(items, data.messages));
          // Keep the last snapshot through a read outage. An explicit no-goal
          // response clears it, including a goal removed without new messages.
          if (data.goalState !== "unavailable" || data.goal) setGoal(data.goal || null);
          setGoalState(data.goalState || "unavailable");
        }
        if (data.state !== "ready") etag = "";
        setState(data.state);
        setControl(sharedAccount ? undefined : data.control);
        setWorking(typeof data.working === "boolean" ? data.working : null);
        setStartupPrompt(sharedAccount ? null : data.startupPrompt || null);
      } catch {
        etag = "";
        if (!disposed) setState("unavailable");
      } finally {
        clearTimeout(timeout);
        inFlight = false;
        if (queued && !disposed && !denied) { queued = false; void load(); }
      }
    };
    const refresh = () => {
      if (disposed || denied || refreshTimer) return;
      refreshTimer = setTimeout(() => { refreshTimer = undefined; void load(); }, 120);
    };
    refreshRef.current = refresh;

    const unconfirmed = () => {
      const id = awaitingRef.current;
      if (!id) return;
      clearTimeout(ackTimer.current);
      awaitingRef.current = null;
      acceptedRef.current = undefined;
      setSending(false);
      setPending((items) => items.map((item) => item.id === id ? { ...item, delivery: "uncertain" } : item));
      setError("Send not confirmed. Check the conversation before sending again.");
    };
    const connect = () => {
      if (disposed || denied) return;
      clearTimeout(retryTimer);
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const socket = new WebSocket(`${protocol}//${window.location.host}/ws?sessionId=${encodeURIComponent(sessionId)}${sharedAccount ? "&multiplayer=1&chat=1" : ""}`);
      socketRef.current = socket;
      lastSignal = Date.now();
      socket.onopen = () => {
        if (disposed || denied || socketRef.current !== socket) return;
        attempts = 0;
        setConnected(!sharedAccount);
        refresh();
      };
      socket.onclose = () => {
        if (disposed || socketRef.current !== socket) return;
        setConnected(false);
        unconfirmed();
        if (!denied) retryTimer = setTimeout(connect, Math.min(500 * 2 ** attempts++, 5000));
      };
      socket.onerror = () => socket.close();
      socket.onmessage = (event) => {
        if (disposed || denied || socketRef.current !== socket) return;
        try {
          const message = JSON.parse(event.data);
          lastSignal = Date.now();
          if (message.type === "heartbeat") return;
          if (sharedAccount && message.type === "ready") setConnected(true);
          if (message.type === "chat-input-error" || message.type === "chat-input-accepted") {
            const id = message.requestId || awaitingRef.current;
            if (id && id === awaitingRef.current) {
              clearTimeout(ackTimer.current);
              awaitingRef.current = null;
              setSending(false);
              const failed = message.type === "chat-input-error";
              const accepted = acceptedRef.current;
              acceptedRef.current = undefined;
              if (!failed) accepted?.();
              setPending((items) => items.map((item) => item.id === id ? { ...item, delivery: failed ? "failed" : "accepted" } : item));
              setError(failed ? message.message || "Message was not sent" : "");
            }
          }
        } catch { /* PTY output is displayed in the terminal. */ }
        refresh();
      };
    };
    const onOnline = () => {
      if (disposed || denied) return;
      // A sleeping phone can leave a socket looking open after it has died.
      if (sharedAccount && socketRef.current && Date.now() - lastSignal > 25000) {
        setConnected(false);
        unconfirmed();
        const stale = socketRef.current; socketRef.current = null; stale.close();
      }
      if (!socketRef.current || socketRef.current.readyState === WebSocket.CLOSED) connect();
      refresh();
    };
    const onOffline = () => { if (sharedAccount) { setConnected(false); socketRef.current?.close(); } };
    const onVisible = () => { if (!document.hidden) onOnline(); };
    connect();
    void load();
    const interval = setInterval(load, 1400);
    const heartbeat = sharedAccount ? setInterval(() => { if (Date.now() - lastSignal > 25000) onOnline(); }, 5000) : undefined;
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      controller?.abort();
      clearInterval(interval);
      clearInterval(heartbeat);
      clearTimeout(retryTimer);
      clearTimeout(refreshTimer);
      clearTimeout(ackTimer.current);
      refreshRef.current = () => {};
      socketRef.current?.close();
      socketRef.current = null;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, sharedAccount, prefix]);

  const send = useCallback((text: string, attachments: ChatAttachment[] = [], onAccepted?: () => void) => {
    const socket = socketRef.current;
    if (awaitingRef.current || !socket || socket.readyState !== WebSocket.OPEN) return false;
    const id = crypto.randomUUID();
    try {
      socket.send(JSON.stringify({ type: "chat-input", data: text, requestId: id, attachments: attachments.map((image) => image.id) }));
    } catch {
      setError("Message was not sent. Your draft is still here.");
      return false;
    }
    awaitingRef.current = id;
    acceptedRef.current = onAccepted;
    setSending(true);
    setError("");
    if (!isNativeMenuCommand(text)) setPending((items) => [...items, { id, role: "user", text, attachments, optimistic: true, delivery: "sending", timestamp: new Date().toISOString(), existingUserIds: messagesRef.current.filter((item) => item.role === "user").map((item) => item.id) }]);
    ackTimer.current = setTimeout(() => {
      if (awaitingRef.current !== id) return;
      awaitingRef.current = null;
      acceptedRef.current = undefined;
      setSending(false);
      setPending((items) => items.map((item) => item.id === id ? { ...item, delivery: "uncertain" } : item));
      setError("Send not confirmed. Check the conversation before sending again.");
    }, 8000);
    return true;
  }, []);

  const answerStartup = (data: "\r" | "\x1b") => {
    if (sharedAccount || socketRef.current?.readyState !== WebSocket.OPEN) return;
    try {
      socketRef.current.send(JSON.stringify({ type: "input", data }));
      setStartupPrompt(null);
      setState("connecting");
      refreshRef.current();
    } catch { setError("Connection lost. Try again when connected."); }
  };

  return { messages, pending, state, control, connected, working, goal, goalState, startupPrompt, error, sending, accessEnded, send, answerStartup,
    retry: () => refreshRef.current(), dismissPending: (id: string) => setPending((items) => items.filter((item) => item.id !== id)) };
}
