import { useEffect, useState } from "react";

export function DevicePairing({ requestId, onClose }: { requestId: string; onClose: () => void }) {
  const [request, setRequest] = useState<{ name: string; deviceId: string; approved: boolean } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/multiplayer/device-pairing/${encodeURIComponent(requestId)}`, { signal: controller.signal }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not open this connection");
      if (!controller.signal.aborted) setRequest(data);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [requestId]);
  const approve = async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/multiplayer/device-pairing/${encodeURIComponent(requestId)}/approve`, { method: "POST" });
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not connect");
      setRequest(previous => previous && { ...previous, approved: true });
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="mp-overlay"><section role="dialog" aria-modal="true" aria-label="Connect your computer" className="mp-dialog">
    <h2>{request?.approved ? "Connection approved" : "Connect your computer"}</h2>
    {error && <p role="alert">{error}</p>}
    {request ? request.approved ? <><p>You can return to OpenUI on {request.name}.</p><p className="mp-caption">Example: keep a shared folder there once. Later saved edits sync both ways.</p><button className="mp-primary" onClick={onClose}>Done</button></> : <>
      <p><strong>{request.name}</strong> wants to connect to your account.</p>
      <p>Only items you choose to keep there will sync. Saved edits travel both ways.</p>
      <p className="mp-caption">Connect only if you opened this link from that computer. Computer ID: {request.deviceId.slice(0, 7)}.</p>
      <div className="mp-actions"><button disabled={busy} onClick={onClose}>Cancel</button><button className="mp-primary" disabled={busy} onClick={() => void approve()}>{busy ? "Connecting…" : "Connect"}</button></div>
    </> : <><p>{error ? "Open a fresh link from your desktop." : "Opening connection…"}</p><button onClick={onClose}>Close</button></>}
  </section></div>;
}
