import type { ChatGoal } from "./chatModel";

const labels = { active: "Active", paused: "Paused", blocked: "Blocked", usage_limited: "Usage limit reached", budget_limited: "Budget reached", complete: "Done" };
const tokens = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
function duration(seconds: number) {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
export function GoalProgress({ goal, fresh, working }: { goal: ChatGoal; fresh: boolean; working: boolean }) {
  const running = fresh && goal.status === "active" && working;
  const label = !fresh ? "Last saved progress" : running ? "Working" : labels[goal.status];
  return <section className="chat-goal" aria-label="Goal progress">
    <div className="chat-goal-heading"><strong>Goal</strong><span className="chat-goal-state" aria-live="polite"><span aria-hidden="true" className={`chat-goal-dot${running ? " chat-goal-running" : ""}`} />{label}</span>
      <span className="chat-goal-usage" title={`${goal.tokensUsed.toLocaleString()} tokens used${goal.tokenBudget ? ` of ${goal.tokenBudget.toLocaleString()}` : ""}`}>
        {tokens.format(goal.tokensUsed)}{goal.tokenBudget ? ` / ${tokens.format(goal.tokenBudget)}` : ""} tokens · {duration(goal.timeUsedSeconds)}
      </span>
    </div>
    <p className="chat-goal-objective" title={goal.objective}>{goal.objective}</p>
    {goal.tokenBudget != null && <div className="chat-goal-budget" role="progressbar" aria-label="Token budget used" aria-valuemin={0} aria-valuemax={goal.tokenBudget} aria-valuenow={Math.min(goal.tokensUsed, goal.tokenBudget)} aria-valuetext={`${goal.tokensUsed.toLocaleString()} of ${goal.tokenBudget.toLocaleString()} tokens used`}>
      <span style={{ width: `${Math.min(100, goal.tokensUsed / goal.tokenBudget * 100)}%` }} />
    </div>}
  </section>;
}
