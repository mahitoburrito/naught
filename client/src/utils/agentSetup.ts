export type ChatAgentId = "claude" | "codex";
/** Agents Pane can start with one keystroke. Gemini runs in the console; it has no chat view yet. */
export type LaunchAgentId = ChatAgentId | "gemini";
export const isChatAgent = (id: unknown): id is ChatAgentId => id === "claude" || id === "codex";
export interface AgentSetup { model?: string; effort?: string; permissionMode?: string; sandboxMode?: string }
export function cleanAgentSetup(value: unknown): AgentSetup {
  const input = value && typeof value === "object" ? value as AgentSetup : {};
  return {
    ...(typeof input.sandboxMode === "string" && ["read-only","workspace-write","danger-full-access"].includes(input.sandboxMode) ? {sandboxMode:input.sandboxMode} : {}),
    ...(typeof input.model === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*(?:\[1m\])?$/.test(input.model) && input.model.length <= 160 ? {model:input.model} : {}),
    ...(typeof input.effort === "string" && /^(none|minimal|low|medium|high|xhigh|max|ultra)$/.test(input.effort) ? {effort:input.effort} : {}),
    ...(typeof input.permissionMode === "string" && ["default","acceptEdits","plan","bypassPermissions","auto","on-request","on-failure","untrusted","never"].includes(input.permissionMode) ? {permissionMode:input.permissionMode} : {}),
  };
}

export function setupFromCommand(command:string, agent:ChatAgentId):AgentSetup {
  const flag=(name:string)=>new RegExp(`(?:^|\\s)${name}(?:=|\\s+)["']?([a-zA-Z0-9._:/\\[\\]-]+)`).exec(command)?.[1];
  const setup:AgentSetup={model:flag("(?:--model|-m)"),effort:flag("--effort"),permissionMode:flag(agent==="claude"?"--permission-mode":"(?:--ask-for-approval|-a)"),sandboxMode:agent==="codex"?flag("(?:--sandbox|-s)"):undefined};
  if(agent==="codex") setup.effort= /model_reasoning_effort\s*=\s*["']?([a-z]+)/.exec(command)?.[1];
  if(agent==="claude" && /(?:^|\s)--dangerously-skip-permissions(?:\s|$)/.test(command)) setup.permissionMode="bypassPermissions";
  if(agent==="codex" && /(?:^|\s)(?:--yolo|--dangerously-bypass-approvals-and-sandbox)(?:\s|$)/.test(command)) {setup.permissionMode="never";setup.sandboxMode="danger-full-access";}
  if(agent==="codex" && /(?:^|\s)--full-auto(?:\s|$)/.test(command)) {setup.permissionMode ||= "on-request";setup.sandboxMode ||= "workspace-write";}
  return cleanAgentSetup(setup);
}
