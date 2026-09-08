import { useEffect, useRef, useState } from "react";
import { Codicon } from "./Codicon";
import type { MultiplayerCanvasSession } from "./MultiplayerCanvas";

type Entry = { path: string; size: number; modifiedAt: number };
type Inventory = { entries: Entry[]; version: string; state: "ready" | "unavailable"; error?: string; exclusions: string[]; localSync?: { origin: string; scheme: string; state: string } };
type Preview = { name: string; text: string | null; image?: boolean; version: string; size: number };

export function SharedItemView({ item, accountId, remote = false, onAccessEnded, onShare, onRemove }: { item: MultiplayerCanvasSession; accountId?: string; remote?: boolean; onAccessEnded: () => void; onShare?: () => void; onRemove?: () => void }) {
  const [inventory, setInventory] = useState<Inventory | null>(null);
  const [path, setPath] = useState(item.kind === "file" ? item.name : "");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [localState, setLocalState] = useState<string | null>(null);
  const onEnd = useRef(onAccessEnded); onEnd.current = onAccessEnded;
  const prefix = `/api/multiplayer/items/${encodeURIComponent(item.id)}`;
  const canKeep = !!inventory?.localSync && ["openui", "openui-multiplayer"].includes(inventory.localSync.scheme) && !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) && !(window.electronAPI?.isElectron && !remote && item.permission === "owner");
  const keepLink = inventory?.localSync ? `${inventory.localSync.scheme}://keep?origin=${encodeURIComponent(inventory.localSync.origin)}&item=${encodeURIComponent(item.id)}` : "";
  const localOrigin = inventory?.localSync?.origin;

  useEffect(() => {
    setLocalState(null);
    if (!window.electronAPI?.isElectron || !localOrigin || !accountId) return;
    let disposed = false, busy = false;
    let controller: AbortController | undefined;
    const refresh = async () => {
      if (disposed || busy) return;
      busy = true; const request = new AbortController(); controller = request;
      const timeout = setTimeout(() => request.abort(), 8000);
      try {
        const response = await fetch("/api/file-sync", { signal: request.signal, cache: "no-store" });
        if (!response.ok) throw new Error("Could not check sync");
        const data = await response.json();
        const copy = data.items?.find((copy: { id: string; origin: string; userId: string }) => copy.id === item.id && copy.origin === localOrigin && copy.userId === accountId);
        if (!disposed) setLocalState(copy?.syncState || null);
      } catch { if (!disposed) setLocalState(previous => previous ? "reconnecting" : null); }
      finally { clearTimeout(timeout); busy = false; }
    };
    void refresh(); const timer = setInterval(refresh, 1500);
    return () => { disposed = true; controller?.abort(); clearInterval(timer); };
  }, [localOrigin, accountId, item.id]);

  const localLabels: Record<string, string> = {
    connected: "Saved edits sync both ways",
    reconnecting: "Waiting for the connection · your copy stays here",
    disconnected: "Sync stopped · reconnect to send new edits",
    unshared: "Sharing ended · your copy stays here",
    conflict: "Both copies changed · edits kept for review",
    blocked: "Some files need attention · your copy stays here",
  };

  useEffect(() => {
    let disposed = false, inFlight = false;
    let controller: AbortController | undefined;
    const load = async () => {
      if (disposed || inFlight) return;
      inFlight = true; const request = new AbortController(); controller = request;
      const timeout = setTimeout(() => request.abort(), 8000);
      try {
        const response = await fetch(prefix, { cache: "no-store", signal: request.signal });
        if (disposed || request.signal.aborted) return;
        if ([401, 403, 404].includes(response.status)) { disposed = true; setInventory(null); setPreview(null); onEnd.current(); return; }
        if (!response.ok) throw new Error("Could not refresh");
        const next = await response.json() as Inventory;
        if (disposed || request.signal.aborted) return;
        if (!Array.isArray(next.entries)) throw new Error("Invalid file list");
        setInventory(next); setError(next.state === "ready" ? "" : next.error || "Original item unavailable");
        if (next.state === "ready") setPath(previous => next.entries.some(entry => entry.path === previous) ? previous : "");
      } catch { if (!disposed) setError("Reconnecting… Showing the last file list."); }
      finally { clearTimeout(timeout); inFlight = false; }
    };
    void load(); const timer = setInterval(load, 2500);
    return () => { disposed = true; clearInterval(timer); controller?.abort(); };
  }, [prefix]);

  useEffect(() => {
    setPreview(null); setPreviewError("");
    if (!path) return;
    let disposed = false, inFlight = false, etag = "";
    let controller: AbortController | undefined;
    const load = async () => {
      if (disposed || inFlight) return;
      inFlight = true; const request = new AbortController(); controller = request;
      const timeout = setTimeout(() => request.abort(), 8000);
      try {
        const response = await fetch(`${prefix}/preview?path=${encodeURIComponent(path)}`, { cache: "no-store", signal: request.signal, headers: etag ? { "If-None-Match": etag } : {} });
        if (disposed || request.signal.aborted) return;
        if ([401, 403].includes(response.status)) { disposed = true; setPreview(null); onEnd.current(); return; }
        if (response.status === 304) { setPreviewError(""); return; }
        if (response.status === 404) { setPreview(null); etag = ""; throw new Error("This file was removed or access ended."); }
        if (!response.ok) throw new Error("Could not refresh this file. Retrying…");
        const next = await response.json() as Preview;
        if (disposed || request.signal.aborted) return;
        if (typeof next.name !== "string" || (typeof next.text !== "string" && next.text !== null)) throw new Error("Could not read this file");
        etag = response.headers.get("ETag") || "";
        setPreview(next); setPreviewError("");
      } catch (error) { if (!disposed) setPreviewError((error as Error).message); }
      finally { clearTimeout(timeout); inFlight = false; }
    };
    void load(); const timer = setInterval(load, 1500);
    return () => { disposed = true; clearInterval(timer); controller?.abort(); };
  }, [prefix, path]);

  return <section className="mp-item-view">
    <div className="mp-item-toolbar"><span role="status">{error || previewError || (localState && localLabels[localState]) || (!inventory || (path && !preview) ? "Opening shared item…" : "Saved changes appear automatically")}</span>
      {onShare && <button aria-label="Share item" title="Share this item" onClick={onShare}><Codicon name="link-external" size={16} /></button>}
      {canKeep && <a href={keepLink} title="Keep a copy on this computer. Saved edits sync both ways while connected." onClick={event => {
        if (window.electronAPI?.isElectron) { event.preventDefault(); void window.electronAPI.invoke("file-sync:keep", { origin: inventory!.localSync!.origin, id: item.id }).catch(() => setError("Could not open local sync. Try again.")); }
      }}>{localState === "disconnected" ? "Reconnect sync" : localState ? "Open local copy" : "Keep in sync"}</a>}
      {path && !canKeep && <a href={`${prefix}/content?path=${encodeURIComponent(path)}`} download={preview?.name || path.split("/").pop()}>Download</a>}
    </div>
    <div className="mp-item-body">
      {item.kind === "folder" && <nav className="mp-item-files" aria-label="Shared files">{inventory?.entries.map(entry => <button key={entry.path} aria-pressed={entry.path === path} onClick={() => setPath(entry.path)} title={entry.path}><Codicon name="file" size={14} /><span>{entry.path}</span></button>)}{inventory && !inventory.entries.length && <p>No shared files yet</p>}</nav>}
      <div className="mp-item-preview">{preview ? preview.image ? <img src={`${prefix}/content?path=${encodeURIComponent(path)}&inline=1&v=${preview.version}`} alt={preview.name} /> : preview.text !== null ? <pre>{preview.text}</pre> : <p>Download this file to open it.</p> : <p>{path ? "Opening file…" : "Choose a file to preview."}</p>}</div>
    </div>
    <details className="mp-item-scope"><summary>{item.kind === "folder" ? "What’s shared" : "Only this file is shared"}</summary><p>{item.kind === "folder" ? "Eligible files in this folder, including later additions. Shortcuts, logins and these paths stay out:" : "The parent folder and other files stay private. A download is a separate copy."}</p>{canKeep && <p>Keep in sync saves a copy on this computer. Connect once; edits you save travel both ways while connected.</p>}{path && canKeep && <a href={`${prefix}/content?path=${encodeURIComponent(path)}`} download={preview?.name || path.split("/").pop()}>Download a separate copy</a>}{item.kind === "folder" && <p>{inventory?.exclusions.join(", ")}</p>}{onRemove && <button className="mp-item-remove" onClick={onRemove} title="Stop sharing and remove this card. The original files stay on disk.">Remove from OpenUI</button>}</details>
  </section>;
}
