import { useEffect, useState } from "react";
type Notice = { state: string; text: string; key?: string; path?: string };

export function NativeSyncNotice() {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [syncState, setSyncState] = useState("");
  useEffect(() => {
    const api = window.electronAPI; if (!api?.isElectron) return;
    const update = (notice: Notice | null) => setNotice(notice);
    api.on("file-sync:notice", update);
    void api.invoke("file-sync:state").then(update).catch(() => {});
    return () => api.removeAllListeners("file-sync:notice");
  }, []);
  useEffect(() => {
    setSyncState("");
    if (!notice?.path || !notice.key) return;
    let disposed = false, busy = false;
    const controller = new AbortController();
    const refresh = async () => {
      if (busy) return;
      busy = true;
      try {
        const response = await fetch("/api/file-sync", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Disconnected");
        const data = await response.json();
        const item = data.items?.find((item: { key: string; path: string }) => item.key === notice.key && item.path === notice.path);
        if (!disposed) setSyncState(item?.syncState || "disconnected");
      } catch { if (!disposed) setSyncState("reconnecting"); }
      finally { busy = false; }
    };
    void refresh(); const timer = setInterval(refresh, 1500);
    return () => { disposed = true; controller.abort(); clearInterval(timer); };
  }, [notice?.key, notice?.path]);
  if (!notice) return null;
  const labels: Record<string, string> = {
    reconnecting: "Waiting for the connection. Your saved copy stays here.",
    disconnected: "This connection ended. Open Keep here to reconnect.",
    unshared: "Sharing ended. Your saved copy stays here; new changes no longer sync.",
    conflict: "Both copies changed. Your edits are kept for review.",
    blocked: "Some files could not sync. Your saved copy stays here.",
  };
  const needsAttention = notice.state === "error" || ["conflict", "blocked"].includes(syncState);
  return <div className="mp mp-embedded"><div className="mp-handoff-toast" style={{ top: 62, bottom: "auto" }} role={needsAttention ? "alert" : "status"}><div><strong>{needsAttention ? "File sync needs attention" : "Keep on this computer"}</strong><span>{labels[syncState] || notice.text}</span></div><button aria-label="Dismiss file sync notice" onClick={() => setNotice(null)}>×</button></div></div>;
}
