import { parseAgentMenu, type AgentMenu } from "./agentMenu";
import { Terminal } from "@xterm/headless";
import type { Session } from "../types";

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
  if (/login expired|not logged in|sign in with|sign in to|select login method|OAuth.*(?:expired|error)/i.test(bottom)) return result("attention", "Sign in to continue", "Sign in from the Terminal tab to continue.");
  if (/loading development channels|local development.*(?:only|use)|trust (?:this|the)|do you trust|would you like to (?:run|approve|allow)|allow this|requires approval|permission required/i.test(bottom)) return result("attention", "The agent needs your choice", "A setup choice is waiting in the Terminal tab. Your draft is saved.");
  if (/enter.*continue.*esc.*skip/i.test(bottom)) return result("attention", "An update is waiting", "An update choice is waiting in the Terminal tab.");
  if (/enter to (?:select|confirm)|select (?:a |your )?(?:model|reasoning|permission)|↑.*↓.*(?:select|navigate)|esc to (?:cancel|go back)/i.test(bottom)) return result("attention", "An agent menu is open", "Finish this choice in the Terminal tab.");
  const nativeId = session.agentId.includes("codex") ? session.codexSessionId : session.claudeSessionId;
  const composer = /(?:^|\n)\s*[›❯>]\s*(?:$|Ask Codex|Try ["“'])/m.test(bottom);
  const loaded = Boolean(nativeId) || /(?:gpt-|opus|sonnet|haiku|model:)/i.test(screen);
  const busy = /esc to (?:interrupt|stop)|esc.*interrupt/i.test(bottom) || session.status === "tool_calling";
  if (busy && loaded) return result("working", "Working", "You can stop the current reply.", composer);
  if (composer && loaded) return result("ready", "Ready", "", true);
  const started = session.chatStartedAt || Date.parse(session.createdAt);
  if (Date.now() - started > 15_000) return result("attention", "Setup needs attention", "Check the Terminal tab to finish setup. Your draft is saved.");
  return result("starting", "Starting the agent…", "Your draft is saved.");
}
export async function readAgentControl(session: Session) {
  if (!session.pty || session.isRestored) return classifyAgentScreen(session, "");
  return classifyAgentScreen(session, await readAgentScreen(session));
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
