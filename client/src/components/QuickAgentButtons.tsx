import { useStore } from "../stores/useStore";
import { AgentIcon } from "./AgentIcon";
import { CHAT_AGENTS, agentShortcutLabel, launchAgentChat } from "../utils/agentLauncher";

export function QuickAgentButtons() {
  const launching = useStore((state) => state.launchingAgents);
  const agents = useStore((state) => state.agents);
  return <div className="pane-agent-choices" aria-label="Start a chat">
    {CHAT_AGENTS.map((agent) => <button key={agent.id} type="button" className="pane-agent-choice"
      disabled={launching.includes(agent.id) || !agents.some((item) => item.id === agent.id)}
      aria-label={`New ${agent.name} chat`} onClick={() => void launchAgentChat(agent.id)}>
      <AgentIcon agentId={agent.id} className="h-7 w-7" />
      <span>{launching.includes(agent.id) ? "Starting…" : agent.name}</span>
      <kbd>{agentShortcutLabel(agent.shortcut)}</kbd>
    </button>)}
  </div>;
}

export function AgentLaunchStatus() {
  const error = useStore((state) => state.agentLaunchError);
  const launching = useStore((state) => state.launchingAgents);
  if (!error && !launching.length) return null;
  return <div className="pane-launch-status" role={error ? "alert" : "status"}>
    <span>{error || `Starting ${launching.map((id) => CHAT_AGENTS.find((agent) => agent.id === id)?.name).join(" and ")}…`}</span>
    {error && <button type="button" aria-label="Dismiss agent error" onClick={() => useStore.setState({ agentLaunchError: null })}>Dismiss</button>}
  </div>;
}
