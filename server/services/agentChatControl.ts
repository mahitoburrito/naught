import { parseAgentMenu, type AgentMenu } from "./agentMenu";
import { Terminal } from "@xterm/headless";
import type { AgentStatus, Session } from "../types";

// Read the actual screen, not old warning text left in terminal scrollback.
const screens = new WeakMap<Session, Terminal>();
export function recordAgentOutput(session: Session, data: string) { screens.get(session)?.write(data); }
export function resetAgentScreen(session: Session) { screens.get(session)?.dispose(); screens.delete(session); }
export function resizeAgentScreen(session: Session, cols: number, rows: number) { screens.get(session)?.resize(cols, rows); }
export async function readAgentScreen(session: Session): Promise<string> {
  let terminal = screens.get(session);
  if (!terminal) {
    terminal = new Terminal({ cols: session.pty?.cols || 80, rows: session.pty?.rows || 24, scrollback: 0, allowProposedApi: true });
    screens.set(session, terminal);
    terminal.write(session.outputBuffer.join("").slice(-512_000));
  }
  await new Promise<void>(resolve => terminal!.write("", resolve));
  const buffer = terminal.buffer.active;
  return Array.from({ length: terminal.rows }, (_, i) => buffer.getLine(buffer.viewportY + i)?.translateToString(true) || "").join("\n");
}

export interface AgentChatControl {
  phase: "starting" | "ready" | "working" | "attention" | "offline";
  title: string;
  detail: string;
  canSend: boolean;
  canStop: boolean;
  canResume: boolean;
  menu?: AgentMenu;
}
export function classifyAgentScreen(session: Session, screen: string): AgentChatControl {
  const result = (phase: AgentChatControl["phase"], title: string, detail: string, canSend = false): AgentChatControl => ({ phase, title, detail, canSend, canStop: phase === "working", canResume: phase === "offline" });
  if (!session.pty || session.isRestored) return result("offline", "Session offline", "Your chat is saved. Resume to keep going.");
  const menu = parseAgentMenu(screen);
  if (menu) return { ...result("attention", menu.title, menu.kind === "update" ? "You can keep working and update later." : "Choose a setting below."), menu };
  const bottom = screen.trimEnd().split("\n").slice(-14).join("\n");
  const promptMatch = [...bottom.matchAll(/^[ \t]*[›❯>][ \t]*(.*)$/gm)].at(-1);
  const prompt = promptMatch?.[1]?.trim();
  const composer = prompt !== undefined && /^(?:$|Ask Codex|Try ["“'])/.test(prompt);
  // Login warnings can return to the normal prompt. Let /login run there;
  // actual sign-in choices still block the composer until the user finishes.
  const loginWarning = [...bottom.matchAll(/(?:login expired|not logged in)[^\n]*(?:run|use)\s*\/login/gi)].at(-1);
  if (loginWarning && composer && (promptMatch?.index ?? -1) > (loginWarning.index ?? -1) && !/enter to (?:confirm|select)|select login method/i.test(bottom)) return result("attention", "Sign in to continue", "Type /login, or choose Continue to sign in.", true);
  if (/login expired|not logged in|sign in with|sign in to|select login method|OAuth.*(?:expired|error)/i.test(bottom)) return result("attention", "Sign in to continue", "Choose Continue to finish signing in. Your draft is saved.");
  if (/loading development channels|local development.*(?:only|use)|trust (?:this|the)|do you trust|would you like to (?:run|approve|allow)|allow this|requires approval|permission required/i.test(bottom)) return result("attention", "The agent needs your choice", "Open the question to choose or write an answer. Your draft is saved.");
  if (/enter.*continue.*esc.*skip/i.test(bottom)) return result("attention", "An update is waiting", "Choose Continue to review the update.");
  if (/enter (?:to )?(?:select|confirm|submit)|select (?:a |your )?(?:model|reasoning|permission)|↑.*↓.*(?:select|navigate)|esc to (?:cancel|go back)|Question \d+\/\d+|Ready to submit your answers\?/i.test(bottom)) return result("attention", "An agent menu is open", "Open the question to review your choices.");
  const nativeId = session.agentId.includes("codex") ? session.codexSessionId : session.claudeSessionId;
  // Only the last prompt counts. Older empty prompts must not let a new chat
  // message append to a half-entered slash command in the native composer.
  if (prompt?.startsWith("/")) return result("attention", "Finish your command", "Choose Continue to pick a command or clear the agent's input.");
  const loaded = Boolean(nativeId) || /(?:gpt-|opus|sonnet|haiku|model:)/i.test(screen);
  // Claude can omit its Escape hint while a tool runs. Its animated work line
  // still includes an ellipsis and elapsed time; completed “... for 13s” lines
  // do not. Keep real approval/menu checks above this work-only fallback.
  const claudeWorking = session.agentId.includes("claude") && /^\s*[·✢✳✶✻✽*]\s+[^\n]+(?:…|\.{3})\s*\(\d+(?:\.\d+)?[smh]\b[^\n]*\)\s*$/m.test(bottom);
  const busy = claudeWorking || /esc to (?:interrupt|stop)|esc.*interrupt/i.test(bottom) || session.status === "tool_calling";
  if (busy && loaded) return result("working", "Working", "You can stop the current reply.", composer);
  if (composer && loaded) return result("ready", "Ready", "", true);
  const started = session.chatStartedAt || Date.parse(session.createdAt);
  if (Date.now() - started > 15_000) return result("attention", "The agent needs attention", "Open details to see what is waiting. Your draft is saved.");
  return result("starting", "Starting the agent…", "Your draft is saved.");
}
export async function readAgentControl(session: Session) {
  if (!session.pty || session.isRestored) return classifyAgentScreen(session, "");
  return classifyAgentScreen(session, await readAgentScreen(session));
}

/** A running CLI process can be idle or waiting for a login. */
export async function readAgentDisplayStatus(session: Session): Promise<AgentStatus | "creating"> {
  if (!/codex|claude/i.test(session.agentId)) return session.status;
  const control = await readAgentControl(session);
  switch (control.phase) {
    case "ready": return "idle";
    case "attention": return "waiting_input";
    case "starting": return "creating";
    case "offline": return "disconnected";
    case "working": return session.status === "tool_calling" ? "tool_calling" : "running";
  }
}

// Resume the exact native conversation. Never interpret an ID as shell code.
export function resumeAgentCommand(session: Session): string {
  const id = session.agentId.includes("codex") ? session.codexSessionId : session.claudeSessionId;
  if (!id) return session.command;
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw new Error("This chat has an invalid saved session ID.");
  if (session.agentId.includes("codex")) return `codex resume ${id}`;
  if (session.agentId.includes("claude")) return `claude --resume ${id}`;
  return session.command;
}
