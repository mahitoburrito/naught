import { useEffect, useMemo, useRef } from "react";
import { create } from "zustand";
import { ReactFlow, ReactFlowProvider, Controls, useNodes, useNodesState, useReactFlow, useNodesInitialized, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AgentNodeCard } from "./AgentNode/AgentNodeCard";
import { useStore } from "../stores/useStore";
import { Codicon } from "./Codicon";
import type { MultiplayerSyncStatus } from "../hooks/useMultiplayerUpdates";

export type CanvasArea = "private" | "shared";
export type MultiplayerCanvasSession = { id: string; name: string; agent: string; ownerId: string; ownerName: string; hostName?: string; runner?: { generation: number; state: string; hostName: string }; permission: "owner" | "view" | "prompt" | "control"; kind?: "local" | "isolated" | "file" | "folder"; sourceSessionId?: string; localMirror?: boolean; status?: string; sharedWith?: Record<string, string>; paused?: boolean; area?: CanvasArea; handoff?: string; preparingShare?: boolean; shareRequestedAt?: number };
export type ShareTarget = { id: string; name: string; local?: boolean; kind?: "file" | "folder"; path?: string };
/** A local chat whose note or context is being sent into a chat shared with a teammate. */
export type SendSource = { id: string; name: string };
export const isSharedItem = (item: MultiplayerCanvasSession) => item.kind === "file" || item.kind === "folder";
export const isMultiplayerNode = (node: { type?: string }) => node.type === "multiplayer" || node.type === "multiplayerArea";
export const sessionArea = (session: MultiplayerCanvasSession): CanvasArea => session.area || (session.permission !== "owner" || Object.keys(session.sharedWith || {}).length ? "shared" : "private");
export const useMultiplayerUI = create<{
  open: boolean; inboxOpen: boolean; activeId: string | null; name: string | null; count: number; unread: number;
  area: CanvasArea; navigation: number;
  syncStatus: MultiplayerSyncStatus;
  shareTarget: ShareTarget | null;
  share: (target: ShareTarget) => void;
  sendSource: SendSource | null;
  sendInto: (source: SendSource) => void;
  // True while a sharing dialog or a shared chat covers part of the window.
  overlay: boolean;
  show: () => void; select: (id: string | null) => void; navigate: (area: CanvasArea) => void;
}>(set => ({ open: false, inboxOpen: false, activeId: null, name: null, count: 0, unread: 0, area: "private", navigation: 0, syncStatus: "connecting",
  shareTarget: null, share: shareTarget => set({ shareTarget, sendSource: null, open: true }),
  sendSource: null, sendInto: sendSource => set({ sendSource, shareTarget: null, open: true }), overlay: false,
  show: () => set({ open: true, shareTarget: null, sendSource: null }), select: activeId => set({ activeId }), navigate: area => set(state => ({ area, navigation: state.navigation + 1 })) }));

export function MultiplayerNode({ data, selected }: NodeProps) {
  const session = data.session as MultiplayerCanvasSession;
  const isPrivate = sessionArea(session) === "private";
  const access = session.paused ? "Paused" : session.permission === "owner" ? isPrivate ? "Private · Only you" : "Shared by you" : "Shared by " + session.ownerName;
  const open = () => { useStore.getState().setSidebarOpen(false); useMultiplayerUI.getState().select(session.id); };
  return <div className="multiplayer-card group relative" onDoubleClick={open} title={access + " · Double-click to open"}>
    {isSharedItem(session) ? <div className={`mp-item-card ${selected ? "mp-item-card-selected" : ""}`}><Codicon name={session.kind === "folder" ? "folder" : "file"} size={20} /><div><strong>{session.name}</strong><span>{access}</span></div></div>
      : <AgentNodeCard selected={!!selected} displayColor={session.agent === "claude" ? "#D97757" : "#7A9DFF"} displayName={session.name} agentId={session.agent} status="idle" cwd={access} />}
    <button type="button" onClick={open} className="multiplayer-card-open nodrag" aria-label={"Open " + session.name}>↗</button>
  </div>;
}
const nodeTypes = { multiplayer: MultiplayerNode };
type Layout = Record<string, { x: number; y: number }>;
export function multiplayerNodes(sessions: MultiplayerCanvasSession[], existing: any[], layout: Layout = {}, layoutAreas: Record<string, CanvasArea> = {}, nativeSessions: ReadonlyMap<string, { sessionId: string }> = new Map()) {
  const local = existing.filter(node => !isMultiplayerNode(node));
  const nativeIds = new Set([...nativeSessions.values()].map(session => session.sessionId));
  for (const node of local) if (node.data?.sessionId) nativeIds.add(node.data.sessionId);
  sessions = sessions.filter(session => !session.localMirror || !session.sourceSessionId || !nativeIds.has(session.sourceSessionId));
  const localRight = local.length ? Math.max(...local.map(node => node.position.x + (node.measured?.width || node.width || 240))) : 0;
  const privateSessions = sessions.filter(session => sessionArea(session) === "private");
  const sharedSessions = sessions.filter(session => sessionArea(session) === "shared");
  function card(session: MultiplayerCanvasSession, index: number, area: CanvasArea) {
    const previous = existing.find(node => node.id === session.id);
    const previousArea = previous?.data?.session ? sessionArea(previous.data.session) : undefined;
    const saved = layoutAreas[session.id] === area || (!layoutAreas[session.id] && area === "private") ? layout[session.id] : undefined;
    const position = (previousArea === area ? previous.position : undefined) || saved || (area === "shared"
      ? { x: 100 + (index % 2) * 288, y: 100 + Math.floor(index / 2) * 144 }
      : { x: (localRight ? localRight + 48 : 100) + (index % 2) * 288, y: 100 + Math.floor(index / 2) * 144 });
    return { ...previous, id: session.id, type: "multiplayer", parentId: undefined, extent: undefined,
      position,
      deletable: false, data: { session } };
  }
  const privateNodes = privateSessions.map((session, index) => card(session, index, "private"));
  const sharedNodes = sharedSessions.map((session, index) => card(session, index, "shared"));
  return [...privateNodes, ...sharedNodes];
}
// View filtering is transient: never overwrite saved cards or change access.
export function canvasNodesForArea<T extends { id: string; type?: string; hidden?: boolean; data: any }>(nodes: T[], area: CanvasArea, enabled = true, nativeSessions: ReadonlyMap<string, { sessionId: string }> = new Map()): T[] {
  if (!enabled) return nodes;
  const sharedSourceIds = new Set(nodes.filter(node => node.type === "multiplayer").map(node => node.data.session.sourceSessionId).filter(Boolean));
  return nodes.map(node => {
    const belongs = node.type === "multiplayer" ? sessionArea(node.data.session) === area : node.type !== "multiplayerArea" && area === "private" && !sharedSourceIds.has(nativeSessions.get(node.id)?.sessionId || node.data.sessionId);
    return belongs ? node : { ...node, hidden: true };
  });
}
export function saveMultiplayerLayout(nodes: any[]) {
  const positions = Object.fromEntries(nodes.filter(node => node.type === "multiplayer").map(node => [node.id, node.position]));
  const areas = Object.fromEntries(nodes.filter(node => node.type === "multiplayer").map(node => [node.id, sessionArea(node.data.session)]));
  if (!Object.keys(positions).length) return;
  void fetch("/api/multiplayer/layout", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ positions, areas }) }).catch(() => {});
}
export function MultiplayerCanvasNavigation() {
  const ui = useMultiplayerUI();
  const flow = useReactFlow();
  const initialized = useNodesInitialized();
  const lastNavigation = useRef("");
  const lastArea = useRef<CanvasArea | null>(null);
  const viewports = useRef<Partial<Record<CanvasArea, { x: number; y: number; zoom: number }>>>({});
  const nodes = useNodes();
  const emptyShared = ui.area === "shared" && !nodes.some(node => node.type === "multiplayer" && sessionArea(node.data.session as MultiplayerCanvasSession) === "shared");
  useEffect(() => {
    if (!ui.name) { lastNavigation.current = ""; lastArea.current = null; viewports.current = {}; return; }
    const nodes = flow.getNodes().filter(node => !node.hidden && node.type !== "multiplayerArea");
    if (nodes.length && !initialized) return;
    const request = ui.name + ":" + ui.navigation + ":" + Boolean(nodes.length);
    if (lastNavigation.current === request) return;
    if (lastArea.current && lastArea.current !== ui.area) viewports.current[lastArea.current] = flow.getViewport();
    const saved = viewports.current[ui.area];
    lastArea.current = ui.area;
    lastNavigation.current = request;
    if (saved) void flow.setViewport(saved, { duration: 0 });
    else if (nodes.length) void flow.fitView({ nodes, padding: .3, maxZoom: 1, duration: 0 });
    else void flow.setCenter(320, 228, { zoom: 1, duration: 0 });
  }, [ui.navigation, ui.area, ui.name, initialized, nodes.length, flow]);
  if (!ui.name) return null;
  const navigate = (area: CanvasArea) => { ui.select(null); useStore.getState().setSidebarOpen(false); useStore.getState().setSelectedNodeId(null); ui.navigate(area); };
  return <><nav className="mp-area-nav nodrag nopan" aria-label="Canvas views">
    <button aria-pressed={ui.area === "private"} onClick={() => navigate("private")}>Mine</button>
    <button aria-pressed={ui.area === "shared"} onClick={() => navigate("shared")}>Shared</button>
    <button className="mp-inbox-toggle" onClick={() => useMultiplayerUI.setState({ inboxOpen: true })} aria-label={"Shared inbox" + (ui.unread ? ", " + ui.unread + " unread" : "")}><Codicon name="inbox" size={15} />{ui.unread > 0 && <b>{ui.unread}</b>}</button>
    {ui.syncStatus === "reconnecting" && <span className="mp-sync-status" role="status" title="Reconnecting automatically. Shared sessions and invites will catch up.">Reconnecting…</span>}
  </nav>{emptyShared && <div className="mp-view-empty"><strong>Nothing shared yet</strong><span>Share a chat, file or folder to work together here.</span></div>}</>;
}
function Canvas({ sessions, layout, layoutAreas }: { sessions: MultiplayerCanvasSession[]; layout: Layout; layoutAreas?: Record<string, CanvasArea> }) {
  const [nodes, setNodes, onNodesChange] = useNodesState<any>(multiplayerNodes(sessions, [], layout, layoutAreas));
  const area = useMultiplayerUI(state => state.area);
  const visibleNodes = useMemo(() => canvasNodesForArea(nodes, area), [nodes, area]);
  useEffect(() => setNodes(previous => multiplayerNodes(sessions, previous, layout, layoutAreas)), [sessions, layout, layoutAreas, setNodes]);
  return <ReactFlow nodes={visibleNodes} edges={[]} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onNodeDragStop={(_event, _node, moved) => saveMultiplayerLayout(nodes.map(node => moved.find(item => item.id === node.id) || node))} minZoom={.3} maxZoom={2} nodesConnectable={false} deleteKeyCode={null} snapToGrid snapGrid={[24, 24]} proOptions={{ hideAttribution: true }}><MultiplayerCanvasNavigation /><Controls showInteractive={false} /></ReactFlow>;
}
export function MultiplayerCanvas(props: { sessions: MultiplayerCanvasSession[]; layout: Layout; layoutAreas?: Record<string, CanvasArea> }) { return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>; }
