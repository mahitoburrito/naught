import { useEffect, useRef, useState } from "react";

type State = { sessionId: string; accountId: string; phase: "connecting" | "choosing" | "sign-in" | "waiting" | "moving" | "ready" | "error" | "cancelled"; message: string; userCode?: string };
export function RunHereStatus({ sessionId, accountId, onReady }: { sessionId: string; accountId: string; onReady: () => void }) {
  const [state, setState] = useState<State | null>(null);
  const ready = useRef(onReady); ready.current = onReady;
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.isElectron) return;
    let disposed = false, version = 0;
    const accept = (value: State | null) => {
      if (disposed || !value || value.sessionId !== sessionId || value.accountId !== accountId) return;
      setState(value);
      if (value.phase === "ready") ready.current();
    };
    api.on("runner:state", value => { version++; accept(value); });
    void api.invoke("runner:state", { sessionId, accountId }).then(value => { if (!version) accept(value); }).catch(() => {});
    return () => { disposed = true; api.removeAllListeners("runner:state"); };
  }, [sessionId, accountId]);
  useEffect(() => {
    if (state?.phase !== "ready") return;
    const timer = setTimeout(() => setState(null), 3500); return () => clearTimeout(timer);
  }, [state]);
  if (!state || state.phase === "cancelled") return null;
  const invoke = (channel: string) => void window.electronAPI?.invoke(channel, { sessionId, accountId }).catch(() => setState({ sessionId, accountId, phase: "error", message: "Open the chat again and try Run here." }));
  return <div className="mp-run-here" role="status" aria-live="polite">
    <span>{state.message}{state.userCode && <strong>{state.userCode}</strong>}</span>
    {state.phase === "sign-in" && <button onClick={() => invoke("runner:open-sign-in")}>Sign in</button>}
    {["connecting", "sign-in", "waiting"].includes(state.phase) && <button onClick={() => invoke("runner:cancel")}>Cancel</button>}
    {state.phase === "error" && <button onClick={() => invoke("runner:run-here")}>Try again</button>}
  </div>;
}
