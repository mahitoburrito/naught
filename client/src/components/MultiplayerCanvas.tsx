import { useEffect, useRef } from "react";
import { create } from "zustand";
import { ReactFlow, ReactFlowProvider, Controls, useNodesState, useReactFlow, useNodesInitialized, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AgentNodeCard } from "./AgentNode/AgentNodeCard";
import { useStore } from "../stores/useStore";

export type CanvasArea = "private" | "shared";
export type MultiplayerCanvasSession = { id: string; name: string; agent: string; ownerId: string; ownerName: string; permission: "owner" | "view" | "prompt" | "control"; kind?: "local" | "isolated"; sourceSessionId?: string; status?: string; sharedWith?: Record<string, string>; paused?: boolean; area?: CanvasArea; handoff?: string };
export const SHARED_AREA_ID = "mp-shared-area";
export const isMultiplayerNode = (node: { type?: string }) => node.type === "multiplayer" || node.type === "multiplayerArea";
export const sessionArea = (session: MultiplayerCanvasSession): CanvasArea => session.area || (session.permission !== "owner" || Object.keys(session.sharedWith || {}).length ? "shared" : "private");
export const useMultiplayerUI = create<{
  open: boolean; inboxOpen: boolean; activeId: string | null; name: string | null; count: number; unread: number;
  area: CanvasArea; navigation: number;
  shareTarget: { id: string; name: string; local?: boolean } | null;
  share: (target: { id: string; name: string; local?: boolean }) => void;
  show: () => void; select: (id: string | null) => void; navigate: (area: CanvasArea) => void;
}>(set => ({ open: false, inboxOpen: false, activeId: null, name: null, count: 0, unread: 0, area: "private", navigation: 0,
  shareTarget: null, share: shareTarget => set({ shareTarget, open: true }),
  show: () => set({ open: true, shareTarget: null }), select: activeId => set({ activeId }), navigate: area => set(state => ({ area, navigation: state.navigation + 1 })) }));

export function MultiplayerNode({ data, selected }: NodeProps) {
  const session = data.session as MultiplayerCanvasSession;
  const isPrivate = sessionArea(session) === "private";
  const access = session.paused ? "Paused" : session.permission === "owner" ? isPrivate ? "Private · Only you" : "Shared by you" : "Shared by " + session.ownerName;
  const open = () => { useStore.getState().setSidebarOpen(false); useMultiplayerUI.getState().select(session.id); };
  return <div className="multiplayer-card group relative" onDoubleClick={open} title={access + " · Double-click to open"}>
    <AgentNodeCard selected={!!selected} displayColor={session.agent === "claude" ? "#D97757" : "#7A9DFF"} displayName={session.name} agentId={session.agent} status="idle" cwd={access} />
    <button type="button" onClick={open} className="multiplayer-card-open nodrag" aria-label={"Open " + session.name}>↗</button>
  </div>;
}
export function MultiplayerAreaNode({ data }: NodeProps) {
  return <section className="mp-shared-area" aria-label="Shared workspace area">
    <div className="mp-area-heading"><strong>Shared workspace</strong><span>Only sessions you choose to share</span></div>
    {!data.count && <p className="mp-area-empty">Nothing shared yet.<br />Say “send this to Mahit” when you’re ready.</p>}
  </section>;
}
const nodeTypes = { multiplayer: MultiplayerNode, multiplayerArea: MultiplayerAreaNode };
type Layout = Record<string, { x: number; y: number }>;
export function multiplayerNodes(sessions: MultiplayerCanvasSession[], existing: any[], layout: Layout = {}, layoutAreas: Record<string, CanvasArea> = {}) {
  const local = existing.filter(node => !isMultiplayerNode(node));
  const localRight = local.length ? Math.max(...local.map(node => node.position.x + (node.measured?.width || node.width || 240))) : 0;
  const privateSessions = sessions.filter(session => sessionArea(session) === "private");
  const sharedSessions = sessions.filter(session => sessionArea(session) === "shared");
  function card(session: MultiplayerCanvasSession, index: number, area: CanvasArea) {
    const previous = existing.find(node => node.id === session.id);
    const previousArea = previous?.data?.session ? sessionArea(previous.data.session) : undefined;
    const saved = layoutAreas[session.id] === area || (!layoutAreas[session.id] && area === "private") ? layout[session.id] : undefined;
    const position = (previousArea === area ? previous.position : undefined) || saved || (area === "shared"
      ? { x: 32 + (index % 2) * 288, y: 112 + Math.floor(index / 2) * 144 }
      : { x: (localRight ? localRight + 48 : 100) + (index % 2) * 288, y: 100 + Math.floor(index / 2) * 144 });
    return { ...previous, id: session.id, type: "multiplayer", parentId: area === "shared" ? SHARED_AREA_ID : undefined, extent: area === "shared" ? "parent" as const : undefined,
      position: area === "shared" ? { x: Math.max(24, position.x), y: Math.max(96, position.y) } : position,
      deletable: false, data: { session } };
  }
  const privateNodes = privateSessions.map((session, index) => card(session, index, "private"));
  const sharedNodes = sharedSessions.map((session, index) => card(session, index, "shared"));
  const privateRight = Math.max(localRight, ...privateNodes.map(node => node.position.x + 240));
  const area = { ...existing.find(node => node.id === SHARED_AREA_ID), id: SHARED_AREA_ID, type: "multiplayerArea", position: { x: Math.max(720, privateRight + 160), y: 48 },
    style: { width: Math.max(640, ...sharedNodes.map(node => node.position.x + 280)), height: Math.max(360, ...sharedNodes.map(node => node.position.y + 144)) },
    data: { count: sharedNodes.length }, draggable: false, selectable: false, deletable: false, zIndex: -1 };
  return [area, ...privateNodes, ...sharedNodes];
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
  useEffect(() => {
    if (!initialized || !ui.name) return;
    const request = ui.name + ":" + ui.navigation;
    if (lastNavigation.current === request) return;
    const nodes = flow.getNodes().filter(node => ui.area === "shared" ? node.id === SHARED_AREA_ID : node.id !== SHARED_AREA_ID && node.parentId !== SHARED_AREA_ID);
    lastNavigation.current = request;
    if (nodes.length) void flow.fitView({ nodes, padding: .18, maxZoom: 1, duration: 350 });
    else void flow.setCenter(320, 228, { zoom: 1, duration: 350 });
  }, [ui.navigation, ui.area, ui.name, initialized, flow]);
  if (!ui.name) return null;
  return <nav className="mp-area-nav nodrag nopan" aria-label="Canvas areas">
    <button aria-pressed={ui.area === "private"} onClick={() => ui.navigate("private")}>My canvas <span>Private</span></button>
    <button aria-pressed={ui.area === "shared"} onClick={() => ui.navigate("shared")}>Shared</button>
    <button onClick={() => useMultiplayerUI.setState({ inboxOpen: true })} aria-label={"Shared inbox" + (ui.unread ? ", " + ui.unread + " unread" : "")}>Inbox{ui.unread > 0 && <b>{ui.unread}</b>}</button>
  </nav>;
}
function Canvas({ sessions, layout, layoutAreas }: { sessions: MultiplayerCanvasSession[]; layout: Layout; layoutAreas?: Record<string, CanvasArea> }) {
  const [nodes, setNodes, onNodesChange] = useNodesState<any>(multiplayerNodes(sessions, [], layout, layoutAreas));
  useEffect(() => setNodes(previous => multiplayerNodes(sessions, previous, layout, layoutAreas)), [sessions, layout, layoutAreas, setNodes]);
  return <ReactFlow nodes={nodes} edges={[]} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onNodeDragStop={(_event, _node, moved) => saveMultiplayerLayout(nodes.map(node => moved.find(item => item.id === node.id) || node))} minZoom={.3} maxZoom={2} nodesConnectable={false} deleteKeyCode={null} snapToGrid snapGrid={[24, 24]} proOptions={{ hideAttribution: true }}><MultiplayerCanvasNavigation /><Controls showInteractive={false} /></ReactFlow>;
}
export function MultiplayerCanvas(props: { sessions: MultiplayerCanvasSession[]; layout: Layout; layoutAreas?: Record<string, CanvasArea> }) { return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>; }
