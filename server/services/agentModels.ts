import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface AgentModel { id: string; label: string; description: string }
export function validModelId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 160 && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[1m\])?$/.test(value);
}
export function parseCodexModels(value: unknown): AgentModel[] {
  const models = Array.isArray(value) ? value : (value as { models?: unknown })?.models;
  if (!Array.isArray(models)) return [];
  const seen = new Set<string>();
  return models.filter(model => model && model.visibility === "list" && validModelId(model.slug) && !seen.has(model.slug) && seen.add(model.slug)).slice(0, 100).map(model => ({ id: model.slug, label: typeof model.display_name === "string" ? model.display_name.slice(0, 120) : model.slug, description: typeof model.description === "string" ? model.description.slice(0, 240) : "" }));
}
// Stable Claude aliases, resolved by the user's installed CLI and account.
// https://code.claude.com/docs/en/model-config#model-aliases
export const claudeModels: AgentModel[] = [
  { id: "default", label: "Default", description: "Your account’s default model" },
  { id: "best", label: "Best available", description: "Fable where available, otherwise Opus" },
  { id: "fable", label: "Fable", description: "Long, demanding work · account access applies" },
  { id: "opus", label: "Opus", description: "Complex reasoning and coding" },
  { id: "sonnet", label: "Sonnet", description: "Everyday coding" },
  { id: "haiku", label: "Haiku", description: "Fast, simple tasks" },
  { id: "opusplan", label: "Opus Plan", description: "Plan with Opus, build with Sonnet" },
  { id: "opus[1m]", label: "Opus · 1M context", description: "Extended context where supported" },
  { id: "sonnet[1m]", label: "Sonnet · 1M context", description: "Extended context where supported" },
];
export function readAgentModels() {
  let codex: AgentModel[] = [];
  try {
    const file = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "models_cache.json");
    if (statSync(file).size <= 8_000_000) codex = parseCodexModels(JSON.parse(readFileSync(file, "utf8")));
  } catch { /* No account catalog yet. The native picker remains available. */ }
  return { claude: claudeModels, codex };
}
// Model IDs are data, never arbitrary shell flags or commands.
export function modelLaunchCommand(agentId: unknown, model: unknown): string {
  if ((agentId !== "claude" && agentId !== "codex") || !validModelId(model)) throw new Error("Choose a valid Claude or Codex model.");
  return `${agentId} --model '${model}'`;
}
