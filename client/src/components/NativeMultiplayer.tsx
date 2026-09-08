import { useEffect, useState } from "react";
import Multiplayer from "../Multiplayer";
import { isMultiplayerNode, useMultiplayerUI } from "./MultiplayerCanvas";
import { useStore } from "../stores/useStore";

type Connections = { active: string | null; item?: string; quiet?: boolean; connections: { id: string; origin: string }[] };
export function NativeMultiplayer() {
  const [state, setState] = useState<Connections>({ active: null, connections: [] });
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!window.electronAPI?.isElectron) return;
    let disposed = false, receivedChange = false;
    const update = (next: Connections, open = true) => {
      if (disposed || !Array.isArray(next.connections)) return;
      // The embedded account adopting its own native connection changes no
      // visible workspace. Keep open chats, typed forms and the current canvas.
      if (next.quiet) { setState(next); return; }
      const ui = useMultiplayerUI.getState();
      ui.select(null); useMultiplayerUI.setState({ name: null, unread: 0, open: open || !!next.item, shareTarget: null });
      const store = useStore.getState(); store.setNodes(store.nodes.filter(node => !isMultiplayerNode(node)));
      if (next.item) { store.setViewMode("canvas"); store.setSidebarOpen(false); }
      setState(next); setGeneration(value => value + 1);
    };
    window.electronAPI.on("desktop:connections", next => { receivedChange = true; update(next); });
    void fetch("/api/desktop-connections").then(response => response.json()).then(next => { if (!receivedChange) update(next, false); }).catch(() => {});
    return () => { disposed = true; window.electronAPI?.removeAllListeners("desktop:connections"); };
  }, []);
  const origin = state.connections.find(value => value.id === state.active)?.origin;
  return <Multiplayer key={generation} embedded initialItem={state.item} desktopOrigin={origin} />;
}
