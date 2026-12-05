import { useStore } from "../stores/useStore";
import { CHAT_AGENTS } from "../utils/agentLauncher";

export function AgentLaunchStatus() {
  const error = useStore((state) => state.agentLaunchError);
  const launching = useStore((state) => state.launchingAgents);
  if (!error && !launching.length) return null;
  return <div className="pane-launch-status" role={error ? "alert" : "status"}>
    <span>{error || `Starting ${launching.map((id) => CHAT_AGENTS.find((agent) => agent.id === id)?.name).join(" and ")}…`}</span>
    {error && <button type="button" aria-label="Dismiss agent error" onClick={() => useStore.setState({ agentLaunchError: null })}>Dismiss</button>}
  </div>;
}
