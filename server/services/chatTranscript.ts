import { createHash } from "node:crypto";
import { normalizeGoal, type ChatGoal } from "./chatGoal";

function stableId(line: string) { return createHash("sha256").update(line).digest("hex").slice(0, 24); }

function isToolError(output: unknown): boolean {
  if (output && typeof output === "object") {
    const value = output as Record<string, unknown>;
    return value.isError === true || value.is_error === true || value.status === "failed"
      || (typeof value.exit_code === "number" && value.exit_code !== 0);
  }
  return typeof output === "string" && /(^|\n)(error|failed):|(?:Process exited with code|exit_code["']?\s*[:=])\s*[1-9]\d*/i.test(output);
}

type ChatTurn = {
  id: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  status: "working" | "complete" | "interrupted";
};

export type ClaudeChatEntry = {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  text?: string;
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
    sandboxMode?: string;
    notices: string[];
  };
  timestamp?: string;
  phase?: "commentary" | "final";
  turn?: ChatTurn;
};

function trimChatText(value: unknown, maxLength = 24_000): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\r\n/g, "\n").trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}\n… [truncated]` : text;
}

function cleanClaudeUserText(value: unknown): string {
  let text = trimChatText(value);
  if (!text) return "";

  const commandName = text.match(/<command-name>(.*?)<\/command-name>/s)?.[1]?.trim();
  if (commandName) return commandName.startsWith("/") ? commandName : `/${commandName}`;

  if (
    text.startsWith("Base directory for this skill:") ||
    text.startsWith("<local-command-stdout>") ||
    text.startsWith("<local-command-caveat>")
  ) {
    return "";
  }

  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  return text;
}

function summarizeClaudeTool(toolName: string, input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const values = input as Record<string, unknown>;
  const preferredKeys =
    toolName === "Bash"
      ? ["description", "command"]
      : ["title", "description", "file_path", "path", "pattern", "query", "url", "cmd", "command"];

  for (const key of preferredKeys) {
    const value = values[key];
    if (typeof value !== "string" || !value.trim()) continue;
    const firstLine = value.trim().split("\n")[0];
    return firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine;
  }

  return "";
}

function formatClaudeToolDetail(value: unknown, maxLength = 48_000): string {
  if (typeof value === "string") return trimChatText(value, maxLength);
  if (value == null) return "";

  try {
    const rendered = JSON.stringify(value, null, 2);
    return rendered.length > maxLength ? `${rendered.slice(0, maxLength)}\n…` : rendered;
  } catch {
    return trimChatText(String(value), maxLength);
  }
}

// Tool results arrive as text or as blocks. Show the text and name an image
// instead of printing its bytes.
function toolResultText(content: unknown): unknown {
  if (!Array.isArray(content)) return content;
  const parts = content
    .map((block: any) => block?.type === "text" && typeof block.text === "string" ? block.text : block?.type === "image" ? "[image]" : "")
    .filter(Boolean);
  return parts.length ? parts.join("\n") : content;
}

const WINDOW_TURNS = 60;
const WINDOW_ENTRIES = 400;
const FULL_DETAIL_TOOLS = 40;
const OLD_DETAIL_CHARS = 2_000;
const PARSER_KEEP = 3_000;

function shortenDetail(value: string | undefined): string | undefined {
  return value && value.length > OLD_DETAIL_CHARS ? `${value.slice(0, OLD_DETAIL_CHARS)}\n… [shortened in chat history]` : value;
}

/**
 * The newest whole turns that fit. A turn is never cut from the top first: a
 * long run of tool calls must not push out the message that started it.
 */
export function conversationWindow(entries: ClaudeChatEntry[], limit = WINDOW_ENTRIES): ClaudeChatEntry[] {
  const starts: number[] = [];
  entries.forEach((entry, index) => { if (entry.role === "user") starts.push(index); });
  let from = starts.length > WINDOW_TURNS ? starts[starts.length - WINDOW_TURNS] : 0;
  for (const start of starts) {
    if (entries.length - from <= limit) break;
    if (start > from) from = start;
  }
  let window = entries.slice(from);
  if (window.length > limit) {
    window = window[0]?.role === "user" ? [window[0], ...window.slice(-(limit - 1))] : window.slice(-limit);
  }
  // Recent tool calls keep their full input and output. Older ones keep enough
  // to recognise, so one long working turn cannot make every refresh heavy.
  let detailed = 0;
  const result = new Array<ClaudeChatEntry>(window.length);
  for (let index = window.length - 1; index >= 0; index--) {
    const entry = window[index];
    if (entry.role !== "tool" || detailed++ < FULL_DETAIL_TOOLS) { result[index] = entry; continue; }
    result[index] = { ...entry, toolInput: shortenDetail(entry.toolInput), toolOutput: shortenDetail(entry.toolOutput) };
  }
  return result;
}

function pruneParsedEntries(entries: ClaudeChatEntry[], tools: Map<string, ClaudeChatEntry>) {
  if (entries.length <= PARSER_KEEP * 2) return;
  for (const removed of entries.splice(0, entries.length - PARSER_KEEP)) {
    if (removed.role === "tool") tools.delete(removed.id);
  }
}

const CLAUDE_INTERRUPTED = /^\[Request interrupted by user(?: for tool use)?\]$/;

/** Feed one transcript line at a time; `snapshot` is the chat to show now. */
export function createClaudeParser() {
  const entries: ClaudeChatEntry[] = [];
  const toolIndexes = new Map<string, ClaudeChatEntry>();
  const seenMessageIds = new Set<string>();
  const startup = {
    version: undefined as string | undefined,
    model: undefined as string | undefined,
    effort: undefined as string | undefined,
    cwd: undefined as string | undefined,
    permissionMode: undefined as string | undefined,
    sandboxMode: undefined as string | undefined,
    notices: [] as string[],
    timestamp: undefined as string | undefined,
  };
  const startupNotices = new Set<string>();
  let turn: ChatTurn | undefined;

  const addTextEntry = (
    role: "user" | "assistant",
    text: string,
    id: string,
    timestamp?: string,
  ) => {
    if (!text || seenMessageIds.has(id)) return;
    // Escape writes this marker as a user record. It ends the turn; it is not
    // something the user said.
    if (role === "user" && CLAUDE_INTERRUPTED.test(text)) {
      if (turn && turn.status === "working") {
        turn.status = "interrupted";
        turn.completedAt = timestamp;
        const elapsed = Date.parse(timestamp || "") - Date.parse(turn.startedAt || "");
        if (Number.isFinite(elapsed) && elapsed >= 0) turn.durationMs = elapsed;
        for (const entry of entries) if (entry.turn === turn && entry.toolStatus === "running") entry.toolStatus = "interrupted";
      }
      return;
    }
    seenMessageIds.add(id);
    if (role === "user") turn = { id, startedAt: timestamp, status: "working" };
    entries.push({ id, role, text, timestamp, turn });
  };

  const push = (line: string) => {
    if (!line.trim()) return;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }

    // Claude writes compaction recaps and injected context as user records.
    // They belong to the model's context, not the user's conversation. Do not
    // let one create a new turn or relabel the reply that follows it.
    if (record?.isCompactSummary || record?.isMeta || record?.isSidechain
      || record?.promptSource === "system" || record?.origin?.kind === "task-notification") return;

    if (!startup.version && typeof record?.version === "string") startup.version = record.version;
    if (!startup.cwd && typeof record?.cwd === "string") startup.cwd = record.cwd;
    if (typeof record?.effort === "string") startup.effort = record.effort;
    if (!startup.timestamp && typeof record?.timestamp === "string") startup.timestamp = record.timestamp;
    if (record?.type === "permission-mode" && typeof record.permissionMode === "string") {
      startup.permissionMode = record.permissionMode;
    }
    if (record?.type === "assistant" && typeof record?.message?.model === "string") {
      startup.model = record.message.model;
    }
    if (
      record?.type === "attachment" &&
      record?.attachment?.type === "hook_system_message" &&
      record?.attachment?.hookEvent === "SessionStart"
    ) {
      const notice = trimChatText(record.attachment.content, 2_000);
      if (notice && !startupNotices.has(notice)) {
        startupNotices.add(notice);
        startup.notices.push(notice);
      }
    }

    if (record?.type === "system" && record.subtype === "turn_duration" && turn) {
      turn.status = "complete";
      if (typeof record.timestamp === "string") turn.completedAt = record.timestamp;
      if (typeof record.durationMs === "number" && Number.isFinite(record.durationMs) && record.durationMs >= 0) turn.durationMs = record.durationMs;
      const last = entries[entries.length - 1];
      if (last?.role === "assistant") last.phase = "final";
    }
    if (record?.type !== "user" && record?.type !== "assistant") return;
    const message = record.message;
    const messageId = typeof record.uuid === "string" ? record.uuid : `claude-${stableId(line)}`;
    const timestamp = typeof record.timestamp === "string" ? record.timestamp : undefined;
    const content = message?.content;

    if (record.type === "user" && typeof content === "string") {
      addTextEntry("user", cleanClaudeUserText(content), messageId, timestamp);
      return;
    }

    if (!Array.isArray(content)) return;
    const userText: string[] = [];
    const assistantText: string[] = [];

    content.forEach((block: any, blockIndex: number) => {
      if (record.type === "user" && block?.type === "text") {
        const text = cleanClaudeUserText(block.text);
        if (text) userText.push(text);
        return;
      }

      if (record.type === "assistant" && block?.type === "text") {
        const text = trimChatText(block.text);
        if (text) assistantText.push(text);
        return;
      }

      if (record.type === "assistant" && block?.type === "tool_use") {
        if (assistantText.length > 0) {
          addTextEntry("assistant", assistantText.join("\n\n"), `${messageId}-text-${blockIndex}`, timestamp);
          assistantText.length = 0;
        }
        const previous = entries[entries.length - 1];
        if (previous?.role === "assistant") previous.phase = "commentary";
        const toolId = typeof block.id === "string" ? block.id : `${messageId}-tool-${blockIndex}`;
        if (toolIndexes.has(toolId)) return;
        const toolName = typeof block.name === "string" ? block.name : "Tool";
        const tool: ClaudeChatEntry = {
          id: toolId,
          role: "tool",
          toolName,
          toolSummary: summarizeClaudeTool(toolName, block.input),
          toolInput: formatClaudeToolDetail(block.input),
          toolStatus: "running",
          timestamp,
          turn,
        };
        toolIndexes.set(toolId, tool);
        entries.push(tool);
        return;
      }

      if (record.type === "user" && block?.type === "tool_result") {
        const toolId = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
        const tool = toolIndexes.get(toolId);
        if (!tool) return;
        tool.toolStatus = block.is_error ? "error" : "complete";
        tool.toolOutput = formatClaudeToolDetail(toolResultText(block.content));
      }
    });

    if (userText.length > 0) {
      addTextEntry("user", userText.join("\n\n"), messageId, timestamp);
    }
    if (assistantText.length > 0) {
      addTextEntry("assistant", assistantText.join("\n\n"), messageId, timestamp);
    }
    if (record.type === "assistant" && message.stop_reason === "end_turn" && turn) {
      turn.status = "complete";
      turn.completedAt = timestamp;
      const elapsed = Date.parse(timestamp || "") - Date.parse(turn.startedAt || "");
      if (Number.isFinite(elapsed) && elapsed >= 0) turn.durationMs = elapsed;
      const last = entries[entries.length - 1];
      if (last?.role === "assistant") last.phase = "final";
    }
    pruneParsedEntries(entries, toolIndexes);
  };

  const snapshot = (): ClaudeChatEntry[] => {
  const hasStartup = Boolean(
    startup.version ||
    startup.model ||
    startup.cwd ||
    startup.permissionMode ||
    startup.notices.length > 0,
  );
  const conversation = conversationWindow(entries);
  if (!hasStartup) return conversation;

  return [
    {
      id: "claude-session-startup",
      role: "system",
      startup: {
        agentName: "Claude Code",
        version: startup.version,
        model: startup.model,
        effort: startup.effort,
        cwd: startup.cwd,
        permissionMode: startup.permissionMode,
          sandboxMode: startup.sandboxMode,
        notices: startup.notices,
      },
      timestamp: startup.timestamp,
    },
    ...conversation,
  ];
  };

  return { push, snapshot };
}

export function parseClaudeConversation(raw: string): ClaudeChatEntry[] {
  const parser = createClaudeParser();
  for (const line of raw.split("\n")) parser.push(line);
  return parser.snapshot();
}

function extractCodexMessageText(content: unknown): string {
  if (typeof content === "string") return trimChatText(content);
  if (!Array.isArray(content)) return "";

  return trimChatText(
    content
      .map((block: any) => {
        if (!block || typeof block !== "object") return "";
        if (!["input_text", "output_text", "text"].includes(block.type)) return "";
        return typeof block.text === "string" ? block.text : "";
      })
      .filter(Boolean)
      .join("\n\n"),
  );
}

function cleanCodexUserText(content: unknown): string {
  const text = extractCodexMessageText(content);
  if (!text) return "";
  // Automatic goal continuation is control data, not a message the user typed.
  if (/^<codex_internal_context\s+source=["']goal["']>/.test(text)) return "";
  if (
    text.startsWith("# AGENTS.md instructions") ||
    text.startsWith("<skills_instructions>") ||
    text.startsWith("<environment_context>") ||
    text.startsWith("<permissions instructions>")
  ) {
    return "";
  }
  return text;
}

function parseJsonValue(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** Feed one rollout line at a time; `snapshot` is the chat to show now. */
export function createCodexParser() {
  const entries: ClaudeChatEntry[] = [];
  const toolIndexes = new Map<string, ClaudeChatEntry>();
  const seenMessageIds = new Set<string>();
  const startup = {
    version: undefined as string | undefined,
    model: undefined as string | undefined,
    effort: undefined as string | undefined,
    cwd: undefined as string | undefined,
    permissionMode: undefined as string | undefined,
    sandboxMode: undefined as string | undefined,
    timestamp: undefined as string | undefined,
  };
  let working = false;
  let goal: ChatGoal | null = null;
  let threadId: string | undefined;
  let turn: ChatTurn | undefined;
  const turns = new Map<string, ChatTurn>();

  const addTextEntry = (
    role: "user" | "assistant",
    text: string,
    id: string,
    timestamp?: string,
    phase?: "commentary" | "final",
  ) => {
    if (!text || seenMessageIds.has(id)) return;
    seenMessageIds.add(id);
    entries.push({ id, role, text, timestamp, phase, turn });
  };

  const push = (line: string) => {
    if (!line.trim()) return;
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      return;
    }

    const payload = record?.payload || {};
    const timestamp = typeof record?.timestamp === "string" ? record.timestamp : undefined;

    if (record?.type === "session_meta") {
      if (typeof payload.id === "string") threadId = payload.id;
      if (!startup.version && typeof payload.cli_version === "string") startup.version = payload.cli_version;
      if (!startup.cwd && typeof payload.cwd === "string") startup.cwd = payload.cwd;
      if (!startup.timestamp && timestamp) startup.timestamp = timestamp;
    }
    if (record?.type === "turn_context") {
      if (typeof payload.model === "string") startup.model = payload.model;
      if (typeof payload.effort === "string") startup.effort = payload.effort;
      if (typeof payload.approval_policy === "string") startup.permissionMode = payload.approval_policy;
      if (typeof payload.sandbox_policy?.type === "string") startup.sandboxMode = payload.sandbox_policy.type;
    }
    if (record?.type === "event_msg") {
      if (payload.type === "thread_goal_updated" && (!threadId || payload.threadId === threadId)) {
        if (payload.goal === null) goal = null;
        else goal = normalizeGoal(payload.goal, threadId) || goal;
      }
      if (payload.type === "task_started") {
        const id = typeof payload.turn_id === "string" ? payload.turn_id : `turn-${stableId(line)}`;
        turn = { id, startedAt: timestamp, status: "working" };
        turns.set(id, turn);
        working = true;
      }
      if (payload.type === "task_complete" || payload.type === "turn_aborted") {
        const finished = typeof payload.turn_id === "string" ? turns.get(payload.turn_id) : turn;
        if (finished) {
          finished.status = payload.type === "turn_aborted" ? "interrupted" : "complete";
          finished.completedAt = timestamp;
          const elapsed = Date.parse(timestamp || "") - Date.parse(finished.startedAt || "");
          const duration = typeof payload.duration_ms === "number" ? payload.duration_ms : elapsed;
          if (Number.isFinite(duration) && duration >= 0) finished.durationMs = duration;
        }
        if (!finished || finished === turn) working = false;
        for (const entry of entries) {
          if (entry.toolStatus === "running" && (!finished || entry.turn === finished)) entry.toolStatus = "interrupted";
        }
      }
      return;
    }
    if (record?.type !== "response_item") return;

    const itemId = typeof payload.id === "string" ? payload.id : `codex-${stableId(line)}`;
    if (payload.type === "message") {
      if (payload.role === "user") {
        addTextEntry("user", cleanCodexUserText(payload.content), itemId, timestamp);
      } else if (payload.role === "assistant") {
        // Only public assistant messages are shown; reasoning records are ignored.
        if (payload.channel === "analysis") return;
        const phase = payload.phase === "final_answer" || payload.channel === "final" ? "final"
          : payload.phase === "commentary" || payload.channel === "commentary" ? "commentary" : undefined;
        addTextEntry("assistant", extractCodexMessageText(payload.content), itemId, timestamp, phase);
      }
      return;
    }

    if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const toolId = typeof payload.call_id === "string" ? payload.call_id : itemId;
      if (toolIndexes.has(toolId)) return;
      const toolName = typeof payload.name === "string" ? payload.name : "Tool";
      const input = parseJsonValue(payload.arguments ?? payload.input);
      const tool: ClaudeChatEntry = {
        id: toolId,
        role: "tool",
        toolName,
        toolSummary: summarizeClaudeTool(toolName, input),
        toolInput: formatClaudeToolDetail(input),
        toolStatus: payload.status === "failed" ? "error" : "running",
        timestamp,
        turn,
      };
      toolIndexes.set(toolId, tool);
      entries.push(tool);
      pruneParsedEntries(entries, toolIndexes);
      return;
    }

    if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      const toolId = typeof payload.call_id === "string" ? payload.call_id : "";
      const tool = toolIndexes.get(toolId);
      if (!tool) return;
      const output = parseJsonValue(payload.output);
      tool.toolOutput = formatClaudeToolDetail(output);
      tool.toolStatus = isToolError(output) ? "error" : "complete";
    }
  };

  const snapshot = (): { messages: ClaudeChatEntry[]; working: boolean; goal: ChatGoal | null } => {
  const hasStartup = Boolean(
    startup.version || startup.model || startup.cwd || startup.permissionMode,
  );
  const conversation = conversationWindow(entries);
  if (!hasStartup) return { messages: conversation, working, goal };

  return {
    working,
    goal,
    messages: [
      {
        id: "codex-session-startup",
        role: "system",
        startup: {
          agentName: "OpenAI Codex",
          version: startup.version,
          model: startup.model,
          effort: startup.effort,
          cwd: startup.cwd,
          permissionMode: startup.permissionMode,
          sandboxMode: startup.sandboxMode,
          notices: [],
        },
        timestamp: startup.timestamp,
      },
      ...conversation,
    ],
  };
  };

  return { push, snapshot };
}

export function parseCodexConversation(raw: string): { messages: ClaudeChatEntry[]; working: boolean; goal: ChatGoal | null } {
  const parser = createCodexParser();
  for (const line of raw.split("\n")) parser.push(line);
  return parser.snapshot();
}
