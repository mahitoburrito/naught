import { setupFromCommand } from "./agentSetup";
import { getAgentAccentColor } from "../components/AgentIcon";
import { useStore } from "../stores/useStore";

import type { ChatAgentId, AgentSetup } from "./agentSetup";
export type { ChatAgentId } from "./agentSetup";
export const CHAT_AGENTS = [
  { id: "claude" as const, name: "Claude Code", shortcut: "1" },
  { id: "codex" as const, name: "Codex", shortcut: "2" },
];
export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
export const agentShortcutLabel = (digit: string) => isMac() ? `⌘⇧${digit}` : `Ctrl+Shift+${digit}`;
export const newAgentShortcutLabel = () => isMac() ? "⌘N" : "Ctrl+N";
export const repeatAgentShortcutLabel = () => isMac() ? "⌘⇧N" : "Ctrl+Shift+N";
export function lastAgentId(): ChatAgentId {
  const store = useStore.getState();
  const selected = store.selectedNodeId ? store.sessions.get(store.selectedNodeId) : undefined;
  return selected?.agentId === "codex" || selected?.agentId === "claude" ? selected.agentId : store.lastChatAgent;
}
export function agentWorkingDirectory(): string {
  const store = useStore.getState();
  const selected = store.selectedNodeId ? store.sessions.get(store.selectedNodeId) : undefined;
  return selected?.cwd || selected?.originalCwd || store.recentWorkingDirectories[0] || store.launchCwd;
}

export function openNewAgentDialog() {
  const store = useStore.getState();
  // Do not replace a form the user is already filling out.
  if (store.addAgentModalOpen || store.newSessionModalOpen) return;
  store.setNewSessionForNodeId(null);
  store.setAddAgentModalOpen(true);
}

export async function launchAgentChat(agentId: ChatAgentId, options: AgentSetup & { draft?: string; cwd?: string; replaceNodeId?: string } = {}): Promise<string | null> {
  const store = useStore.getState();
  if (store.launchingAgents.includes(agentId)) return null;
  const agent = store.agents.find((item) => item.id === agentId);
  if (!agent) {
    useStore.setState({ agentLaunchError: "Agents are still loading. Try again in a moment." });
    return null;
  }
  const cwd = options.cwd || agentWorkingDirectory();
  const selected = store.sessions.get(store.selectedNodeId || "");
  const setup = {...setupFromCommand(selected?.agentId===agentId?selected.command:agent.command,agentId), ...store.agentSetups[agentId], ...Object.fromEntries(Object.entries(options).filter(([key,value]) => ["model","effort","permissionMode","sandboxMode"].includes(key) && value !== undefined))};
  const nodeId = `node-${crypto.randomUUID()}`;
  useStore.setState((state) => ({ launchingAgents: [...state.launchingAgents, agentId], agentLaunchError: null }));
  try {
    // Use the installed agent's normal permissions and login. No extra flags.
    const response = await fetch("/api/sessions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ agentId, agentName: agent.name, command: agent.command, cwd, nodeId, reuseSetup:true, ...setup }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The agent could not start.");
    if (typeof data.sessionId !== "string" || !data.sessionId) throw new Error("The agent did not return a session.");
    if (options.draft) {
      const key = `openui-chat-draft:${data.sessionId}`;
      try { sessionStorage.setItem(key, options.draft); localStorage.setItem(key, options.draft); } catch { /* The original chat still has the draft. */ }
    }
    const current = useStore.getState();
    const color = getAgentAccentColor(agentId, agent.color);
    const last = current.nodes.at(-1);
    current.addNode({ id: nodeId, type: "agent", position: { x: last ? last.position.x + 260 : 0, y: last?.position.y || 0 },
      data: { label: agent.name, agentId, color, icon: agent.icon, sessionId: data.sessionId } });
    current.addSession(nodeId, { id: nodeId, sessionId: data.sessionId, agentId, agentName: agent.name,
      command: data.command || agent.command, color, cwd: data.cwd || cwd || "", originalCwd: cwd,
      createdAt: new Date().toISOString(), status: "idle", gitBranch: data.gitBranch, launchCheckpoint: data.launchCheckpoint });
    if (data.cwd || cwd) current.rememberWorkingDirectory(data.cwd || cwd);
    current.rememberAgentSetup(agentId, setup);
    useStore.setState({lastChatAgent:agentId});
    current.setWorkspaceView(nodeId, "chat");
    current.openSessionInFocus(nodeId);
    if (options.replaceNodeId) current.setFocusedSessions(useStore.getState().focusedSessionIds.filter(id => id !== options.replaceNodeId));
    return nodeId;
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Please try again.";
    useStore.setState({ agentLaunchError: `Could not start ${agent.name}. ${detail}` });
    return null;
  } finally {
    useStore.setState((state) => ({ launchingAgents: state.launchingAgents.filter((id) => id !== agentId) }));
  }
}
