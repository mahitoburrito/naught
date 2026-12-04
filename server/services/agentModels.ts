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
export function agentLaunchCommand(agentId: unknown, setup: {model?: unknown; effort?: unknown; permissionMode?: unknown; sandboxMode?: unknown}): string {
  if (agentId === "gemini") {
    // Gemini has a model and an approval mode; it has no effort or sandbox flag here.
    let command = "gemini";
    if (setup.model !== undefined) {
      if (!validModelId(setup.model)) throw new Error("Choose a valid model.");
      command += ` --model '${setup.model}'`;
    }
    if (setup.permissionMode !== undefined) {
      if (typeof setup.permissionMode !== "string" || !["default", "auto_edit", "yolo", "plan"].includes(setup.permissionMode)) throw new Error("Choose valid permissions for this agent.");
      command += ` --approval-mode ${setup.permissionMode}`;
    }
    if (setup.effort !== undefined || setup.sandboxMode !== undefined) throw new Error("Gemini does not take that setting.");
    return command;
  }
  if (agentId !== "claude" && agentId !== "codex") throw new Error("Choose Claude, Codex or Gemini.");
  let command: string = agentId;
  if (setup.model !== undefined) {
    if (!validModelId(setup.model)) throw new Error("Choose a valid model.");
    command += ` --model '${setup.model}'`;
  }
  if (setup.effort !== undefined) {
    const allowed = agentId === "claude" ? ["low", "medium", "high", "xhigh", "max"] : ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];
    if (typeof setup.effort !== "string" || !allowed.includes(setup.effort)) throw new Error("Choose a valid reasoning effort.");
    command += agentId === "claude" ? ` --effort ${setup.effort}` : ` -c 'model_reasoning_effort="${setup.effort}"'`;
  }
  if (setup.permissionMode !== undefined) {
    const allowed = agentId === "claude" ? ["default", "acceptEdits", "plan", "bypassPermissions", "auto"] : ["on-request", "on-failure", "untrusted", "never"];
    if (typeof setup.permissionMode !== "string" || !allowed.includes(setup.permissionMode)) throw new Error("Choose valid permissions for this agent.");
    command += agentId === "claude" ? ` --permission-mode ${setup.permissionMode}` : ` --ask-for-approval ${setup.permissionMode}`;
  }
  if (setup.sandboxMode !== undefined) {
    if (agentId !== "codex" || !["read-only", "workspace-write", "danger-full-access"].includes(String(setup.sandboxMode))) throw new Error("Choose a valid Codex sandbox.");
    command += ` --sandbox ${setup.sandboxMode}`;
  }
  return command;
}
// Model IDs are data, never arbitrary shell flags or commands.
export function modelLaunchCommand(agentId: unknown, model: unknown): string {
  if ((agentId !== "claude" && agentId !== "codex") || !validModelId(model)) throw new Error("Choose a valid Claude or Codex model.");
  return `${agentId} --model '${model}'`;
}

const shellQuote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export function withPaneBrowser(command:string, agentId:string, executable?:string):string {
  if(!executable || !["claude","codex"].includes(agentId) || !new RegExp(`^${agentId}(?:\\s|$)`).test(command) || command.includes("pane_browser")) return command;
  if(agentId==="claude") return `${command} --mcp-config ${shellQuote(JSON.stringify({mcpServers:{pane_browser:{command:executable}}}))}`;
  return `${command} -c ${shellQuote(`mcp_servers.pane_browser.command=${JSON.stringify(executable)}`)}`;
}
