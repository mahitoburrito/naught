export interface ChatAttachment { id: string; name: string; url: string; filePath: string; kind?: "image" | "file" }

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  text?: string;
  attachments?: ChatAttachment[];
  toolName?: string;
  toolSummary?: string;
  toolInput?: string;
  toolOutput?: string;
  toolStatus?: "running" | "complete" | "error" | "interrupted";
  startup?: {
    agentName?: string;
    version?: string;
    model?: string;
    effort?: string;
    cwd?: string;
    permissionMode?: string;
    notices: string[];
  };
  timestamp?: string;
  phase?: "commentary" | "final";
  turn?: { id: string; startedAt?: string; completedAt?: string; durationMs?: number; status: "working" | "complete" | "interrupted" };
  optimistic?: boolean;
  delivery?: "sending" | "accepted" | "uncertain" | "failed";
}

export interface ChatGoal {
  objective: string;
  status: "active" | "paused" | "blocked" | "usage_limited" | "budget_limited" | "complete";
  tokenBudget: number | null;
  tokensUsed: number;
  timeUsedSeconds: number;
  createdAt?: number;
  updatedAt?: number;
}

export interface ChatResponse {
  control?: { menu?: { version: string; kind: "model" | "effort" | "permissions" | "update" | "setup"; title: string; detail?: string; options: { id: string; label: string; description: string; selected: boolean }[] }; phase: "starting" | "ready" | "working" | "attention" | "offline"; title: string; detail: string; canSend: boolean; canStop: boolean; canResume: boolean };
  available: boolean;
  state: "connecting" | "ready" | "unsupported" | "unavailable";
  messages: ChatMessage[];
  working?: boolean;
  goal?: ChatGoal | null;
  goalState?: "live" | "unavailable";
  startupPrompt?: {
    id: string;
    title: string;
    detail: string;
    confirmLabel: string;
    cancelLabel: string;
  } | null;
}


export interface PendingMessage extends ChatMessage {
  existingUserIds: string[];
}

// Match one new transcript entry to one sent message. Old identical prompts
// must not swallow a new optimistic message.
export function reconcilePending(pending: PendingMessage[], messages: ChatMessage[]): PendingMessage[] {
  const used = new Set<string>();
  const remaining = pending.filter((item) => {
    if (item.delivery === "failed") return true;
    const match = messages.find((message) => message.role === "user"
      && message.text?.trim() === item.text?.trim()
      && (item.attachments || []).every((image) => message.attachments?.some((other) => other.id === image.id))
      && !item.existingUserIds.includes(message.id) && !used.has(message.id));
    if (!match) return true;
    used.add(match.id);
    return false;
  });
  return remaining.map((item) => ({ ...item, existingUserIds: [...new Set([...item.existingUserIds, ...used])] }));
}

export function formatToolValue(value: string | undefined): string {
  if (!value) return "";
  try { return JSON.stringify(JSON.parse(value), null, 2); } catch { return value; }
}

export function friendlyToolName(name = "Tool"): string {
  const label = ({ exec: "Run code", exec_command: "Run command", js: "Desktop action", write_stdin: "Check command", apply_patch: "Edit files" } as Record<string, string>)[name];
  if (label) return label;
  return name.replace(/^mcp__/, "").replace(/__/g, " · ").replace(/[_-]+/g, " ");
}

// Native menus are controls; they may never appear in a model transcript.
export const isNativeMenuCommand = (text: string) => /^\/(?:model|effort|permissions|plan|status|usage|context|mcp|skills|agents?|tasks|resume|fork|rewind|diff|compact|login|help)(?:\s|$)/i.test(text);
