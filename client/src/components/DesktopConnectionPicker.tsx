import { FormEvent, useEffect, useState } from "react";
type State = { enabled: boolean; active: string | null; connections: { id: string; origin: string }[] };
export function DesktopConnectionPicker() {
  const [state, setState] = useState<State | null>(null), [error, setError] = useState(""), [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;
    let disposed = false;
    void fetch("/api/desktop-connections").then(response => response.json()).then(value => { if (!disposed) setState(value); }).catch(() => {});
    return () => { disposed = true; };
  }, []);
  if (!state?.enabled) return null;
  const active = state.connections.find(value => value.id === state.active);
  const change = async (path: string, method: string, body?: unknown) => {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/desktop-connections${path}`, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      const result = await response.json(); if (!response.ok) throw new Error(result.error || "Could not connect");
      setState(result);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  };
  const open = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault(); const values = new FormData(event.currentTarget);
    void change("/open", "POST", { origin: values.get("origin") });
  };
  return <details className="mp-access-details"><summary>{active ? `OpenUI at ${new URL(active.origin).host}` : "This computer"}</summary>
    {error && <p role="alert">{error}</p>}
    <label>Connection<select aria-label="OpenUI connection" disabled={busy} value={state.active || ""} onChange={event => void change("/select", "POST", { id: event.target.value || null })}><option value="">This computer</option>{state.connections.map(value => <option key={value.id} value={value.id}>{new URL(value.origin).host}</option>)}</select></label>
    <form onSubmit={open}><label>Connect another OpenUI<input name="origin" type="url" required placeholder="https://your-openui-address" /></label><button disabled={busy}>Connect</button></form>
    {active && <><button disabled={busy} onClick={() => void change(`/${active.id}`, "DELETE")}>Forget this sign-in</button><p className="mp-caption">File sync keeps running. Use People → My computers to stop it.</p></>}
    <p className="mp-caption">Your desktop keeps its own look. Only work your login can access appears.</p>
  </details>;
}
