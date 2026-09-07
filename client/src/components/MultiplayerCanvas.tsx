import { useEffect } from "react";
import { create } from "zustand";
import { ReactFlow, ReactFlowProvider, Background, BackgroundVariant, Controls, useNodesState, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { AgentNodeCard } from "./AgentNode/AgentNodeCard";
import { useStore } from "../stores/useStore";

export type MultiplayerCanvasSession = { id: string; name: string; agent: string; ownerId: string; ownerName: string; permission: "owner" | "view" | "control"; sharedWith?: Record<string, string>; paused?: boolean };
export const useMultiplayerUI = create<{
  open: boolean; activeId: string | null; name: string | null; count: number;
  show: () => void; select: (id: string | null) => void;
}>(set => ({ open: false, activeId: null, name: null, count: 0, show: () => set({ open: true }), select: activeId => set({ activeId }) }));

export function MultiplayerNode({ data, selected }: NodeProps) {
  const session = data.session as MultiplayerCanvasSession;
  const isPrivate = session.permission === "owner" && !Object.keys(session.sharedWith || {}).length;
  const access = session.paused ? "Paused" : session.permission === "owner" ? isPrivate ? "Private" : "Shared by you" : `${session.ownerName} · ${session.permission === "view" ? "watch" : "control"}`;
  const open = () => { useStore.getState().setSidebarOpen(false); useMultiplayerUI.getState().select(session.id); };
  return <div className="multiplayer-card group relative" onDoubleClick={open} title={`${access} · Double-click to open`}>
    <AgentNodeCard selected={!!selected} displayColor={session.agent === "claude" ? "#D97757" : "#7A9DFF"} displayName={session.name} agentId={session.agent} status="idle" cwd={access} />
    <button type="button" onClick={open} className="multiplayer-card-open nodrag" aria-label={`Open ${session.name}`}>↗</button>
  </div>;
}
const nodeTypes = { multiplayer: MultiplayerNode };
export function multiplayerNodes(sessions: MultiplayerCanvasSession[], existing: any[], layout: Record<string, { x: number; y: number }> = {}) {
  const local = existing.filter(node => node.type !== "multiplayer");
  const startX = local.length ? Math.max(...local.map(node => node.position.x + (node.measured?.width || node.width || 240))) + 48 : 100;
  return sessions.map((session, index) => {
    const previous = existing.find(node => node.id === session.id);
    return { ...previous, id: session.id, type: "multiplayer", position: previous?.position || layout[session.id] || { x: startX + (index % 4) * 288, y: 100 + Math.floor(index / 4) * 216 }, data: { session } };
  });
}
export function saveMultiplayerLayout(nodes: any[]) {
  const positions = Object.fromEntries(nodes.filter(node => node.type === "multiplayer").map(node => [node.id, node.position]));
  if (!Object.keys(positions).length) return;
  void fetch("/api/multiplayer/layout", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ positions }) });
}
function Canvas({ sessions, layout }: { sessions: MultiplayerCanvasSession[]; layout: Record<string, { x: number; y: number }> }) {
  const [nodes, setNodes, onNodesChange] = useNodesState(multiplayerNodes(sessions, [], layout));
  useEffect(() => setNodes(previous => multiplayerNodes(sessions, previous, layout)), [sessions, layout, setNodes]);
  return <ReactFlow nodes={nodes} edges={[]} nodeTypes={nodeTypes} onNodesChange={onNodesChange} onNodeDragStop={() => saveMultiplayerLayout(nodes)} fitView minZoom={.3} maxZoom={2} nodesConnectable={false} deleteKeyCode={null} snapToGrid snapGrid={[24, 24]} proOptions={{ hideAttribution: true }}><Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#34413c" /><Controls showInteractive={false} /></ReactFlow>;
}
export function MultiplayerCanvas(props: { sessions: MultiplayerCanvasSession[]; layout: Record<string, { x: number; y: number }> }) { return <ReactFlowProvider><Canvas {...props} /></ReactFlowProvider>; }
