import { setupFromCommand, isChatAgent } from "./agentSetup";
import { DEFAULT_GEMINI_MODEL, geminiModelFromArgs } from "./geminiModels";
import { getAgentAccentColor } from "../components/AgentIcon";
import { useStore } from "../stores/useStore";

import type { LaunchAgentId, AgentSetup } from "./agentSetup";
export type { ChatAgentId, LaunchAgentId } from "./agentSetup";
export const CHAT_AGENTS: { id: LaunchAgentId; name: string; shortcut: string }[] = [
  { id: "claude", name: "Claude Code", shortcut: "1" },
  { id: "codex", name: "Codex", shortcut: "2" },
  { id: "gemini", name: "Gemini", shortcut: "3" },
];
export const isLaunchAgent = (id: unknown): id is LaunchAgentId => CHAT_AGENTS.some(agent => agent.id === id);
export const focusPickerShortcutLabel = () => isMac() ? "⌘O" : "Ctrl+O";
export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);
export const agentShortcutLabel = (digit: string) => isMac() ? `⌘⇧${digit}` : `Ctrl+Shift+${digit}`;
export const newAgentShortcutLabel = () => isMac() ? "⌘N" : "Ctrl+N";
export const repeatAgentShortcutLabel = () => isMac() ? "⌘⇧N" : "Ctrl+Shift+N";
export function lastAgentId(): LaunchAgentId {
  const store = useStore.getState();
  const selected = store.selectedNodeId ? store.sessions.get(store.selectedNodeId) : undefined;
  return isLaunchAgent(selected?.agentId) ? selected.agentId : store.lastChatAgent;
}
// Gemini keeps the model and approval mode of the newest Gemini chat.
function geminiSetup(): AgentSetup {
  const newest = [...useStore.getState().sessions.values()].filter(session => session.agentId === "gemini")
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0]?.command || "";
  const mode = /(?:^|\s)(?:--yolo|-y)(?:\s|$)/.test(newest) ? "yolo" : /--approval-mode(?:=|\s+)([a-z_]+)/.exec(newest)?.[1];
  return { model: geminiModelFromArgs(newest) || DEFAULT_GEMINI_MODEL, ...(mode && ["default", "auto_edit", "yolo", "plan"].includes(mode) ? { permissionMode: mode } : {}) };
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

export async function launchAgentChat(agentId: LaunchAgentId, options: AgentSetup & { draft?: string; /** Send the draft as soon as the new agent is ready. */ send?: boolean; cwd?: string; replaceNodeId?: string } = {}): Promise<string | null> {
  const store = useStore.getState();
  if (store.launchingAgents.includes(agentId)) return null;
  const agent = store.agents.find((item) => item.id === agentId);
  if (!agent) {
    useStore.setState({ agentLaunchError: "Agents are still loading. Try again in a moment." });
    return null;
  }
  const cwd = options.cwd || agentWorkingDirectory();
  const selected = store.sessions.get(store.selectedNodeId || "");
  const chosen = Object.fromEntries(Object.entries(options).filter(([key,value]) => ["model","effort","permissionMode","sandboxMode"].includes(key) && value !== undefined));
  const setup: AgentSetup = isChatAgent(agentId)
    ? {...setupFromCommand(selected?.agentId===agentId?selected.command:agent.command,agentId), ...store.agentSetups[agentId], ...chosen}
    : {...geminiSetup(), ...(typeof chosen.model === "string" ? { model: chosen.model } : {})};
  const nodeId = `node-${crypto.randomUUID()}`;
  useStore.setState((state) => ({ launchingAgents: [...state.launchingAgents, agentId], agentLaunchError: null }));
  try {
    // Use the installed agent's normal permissions and login. No extra flags.
    const response = await fetch("/api/sessions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      // An agent without a chat view takes its first message from the server, typed in once it is up.
      body: JSON.stringify({ agentId, agentName: agent.name, command: agent.command, cwd, nodeId, reuseSetup:true, ...setup, ...(options.send && options.draft && !isChatAgent(agentId) ? { initialPrompt: options.draft } : {}) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "The agent could not start.");
    if (typeof data.sessionId !== "string" || !data.sessionId) throw new Error("The agent did not return a session.");
    if (options.draft && (isChatAgent(agentId) || !options.send)) {
      const key = `openui-chat-draft:${data.sessionId}`;
      try {
        sessionStorage.setItem(key, options.draft); localStorage.setItem(key, options.draft);
        // The new chat's composer sends it the moment the agent can take it.
        if (options.send) sessionStorage.setItem(`openui-chat-send:${data.sessionId}`, "1");
      } catch { /* The original chat still has the draft. */ }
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
    if (isChatAgent(agentId)) current.rememberAgentSetup(agentId, setup);
    useStore.setState({lastChatAgent:agentId});
    current.setWorkspaceView(nodeId, isChatAgent(agentId) ? "chat" : "terminal");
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
