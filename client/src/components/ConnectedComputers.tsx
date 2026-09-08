import { useEffect, useState } from "react";

export function ConnectedComputers() {
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetch("/api/multiplayer/devices", { signal: controller.signal }).then(async response => {
      const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not load computers");
      if (!Array.isArray(data)) throw new Error("Could not load computers");
      if (!controller.signal.aborted) setDevices(data);
    }).catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [open]);
  const disconnect = async (id: string) => {
    setBusy(id); setError("");
    try {
      const response = await fetch(`/api/multiplayer/devices/${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!response.ok) throw new Error((await response.json()).error || "Could not disconnect");
      setDevices(previous => previous?.filter(device => device.id !== id) || []);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(""); }
  };
  return <details className="mp-connection" onToggle={event => setOpen(event.currentTarget.open)}><summary>My computers</summary>
    {open && <>{error && <p role="alert">{error}</p>}{devices?.map(device => <div className="mp-member" key={device.id}><span>{device.name}</span><button disabled={!!busy} onClick={() => void disconnect(device.id)}>{busy === device.id ? "Disconnecting…" : "Disconnect"}</button></div>)}{devices && !devices.length && <p className="mp-caption">No computers connected for file sync.</p>}<p className="mp-caption">Disconnect stops future sync. Files already saved there stay there.</p></>}
  </details>;
}
