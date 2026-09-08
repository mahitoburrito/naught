import { resolve } from "node:path";

export type ChatGoal = {
  objective: string;
  status: "active" | "paused" | "blocked" | "usage_limited" | "budget_limited" | "complete";
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt?: number;
  updatedAt?: number;
};
export type GoalSnapshot = { available: boolean; goal: ChatGoal | null };
// Resources ship alongside dist in both the checkout and the packaged app.
const reader = require(resolve(__dirname, "../../../../resources/multiplayer/codex-goal.cjs"));
export const normalizeGoal: (value: unknown, threadId?: string) => ChatGoal | null = reader.normalizeGoal;
export const readCodexGoal: (directory: string, threadId: string) => GoalSnapshot = reader.readGoal;
export function goalFields(snapshot: GoalSnapshot | undefined, fallback: ChatGoal | null = null) {
  return { goal: snapshot?.available ? normalizeGoal(snapshot.goal) : normalizeGoal(snapshot?.goal) || fallback,
    goalState: snapshot?.available ? "live" as const : "unavailable" as const };
}
