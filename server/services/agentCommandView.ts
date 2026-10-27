import { createHash } from "node:crypto";
import { classifyAgentScreen, readAgentScreen } from "./agentChatControl";
import { parseAgentQuestion } from "./agentQuestion";
import type { Session } from "../types";

/** A presentation of the live CLI, never a second source of command state. */
export function commandView(session: Session, screen: string, command = "") {
  const control = classifyAgentScreen(session, screen);
  const lines = screen.trimEnd().split("\n");
  const prompt = [...screen.matchAll(/^[ \t]*[›❯>][ \t]*(.*)$/gm)].at(-1)?.[1]?.trim() || "";
  const browsing = /^\/[\w.:-]*$/.test(prompt) && !control.menu;
  const commands = browsing ? lines.flatMap(line => {
    const match = line.match(/^\s*(?:[›❯>]\s*)?(\/[a-z][\w.:-]*)\s{2,}(.+)$/i);
    return match ? [{ name: match[1], description: match[2].trim() }] : [];
  }).filter((item, index, items) => items.findIndex(other => other.name === item.name) === index) : [];
  // Limit result text to this invocation when its echoed command is visible.
  // Unknown questions keep their complete visible text, including warnings.
  const token = command.trim().split(/\s/)[0];
  const echo = token.startsWith("/") ? lines.map(line => line.trim().replace(/^[›❯>]\s*/, "") === command.trim()).lastIndexOf(true) : -1;
  let body = echo >= 0 ? lines.slice(echo + 1) : lines;
  const lastPrompt = body.map(line => /^[ \t]*[›❯>][ \t]*(?:$|Ask Codex|Try ["“'])/.test(line)).lastIndexOf(true);
  if (control.canSend && lastPrompt >= 0) body = body.slice(0, lastPrompt);
  const text = body.map(line => line.replace(/^\s*[│┃] ?/, "").replace(/\s*[│┃]\s*$/, "").trimEnd())
    .filter(line => !/^\s*[─━│┃╭╮╰╯┌┐└┘┬┴┼├┤═─\-]{3,}\s*$/.test(line))
    .join("\n").replace(/\n{3,}/g, "\n\n").trim();
  const interactive = control.phase === "attention" && !control.canSend;
  const navigation = interactive && /enter.*(?:select|confirm)|↑|↓|arrow keys|tab.*(?:cycle|switch)|esc.*(?:back|cancel|close)/i.test(screen);
  const form = parseAgentQuestion(body.map(line => line.replace(/^\s*[│┃] ?/, "").replace(/\s*[│┃]\s*$/, "")).join("\n").trim(), session.agentId);
  const options = interactive && !control.menu && !browsing ? form.options : [];
  const question = options.length || form.textEntry || form.review ? form.question : text;
  // A timer, status hook, or cursor repaint must not invalidate an answer.
  // The full question, warnings, choices and process identity still do.
  const identity = options.length ? [question, form.progress, form.multiSelect, form.review,
    options.map(({ selected: _selected, checked: _checked, ...option }) => option)] : screen;
  return {
    version: createHash("sha256").update(JSON.stringify([session.nodeId, session.pty?.pid, session.chatStartedAt, identity, command])).digest("hex").slice(0, 24),
    control, text, question, options, commands, browsing, query: browsing ? prompt : "",
    navigation, submitFocused: form.submitFocused, multiSelect: form.multiSelect, inputMode: options.length ? form.inputMode : undefined,
    progress: form.progress, review: interactive && form.review,
    canReply: interactive && !control.menu && !browsing && form.textEntry,
    canBack: interactive || browsing,
  };
}

export async function readCommandView(session: Session, command = "") {
  return commandView(session, await readAgentScreen(session), command);
}

export function commandInput(view: ReturnType<typeof commandView>, body: { action?: unknown; key?: unknown; text?: unknown }): string[] {
  if (body.action === "search") {
    if (!view.browsing || typeof body.text !== "string" || !/^\/[\w.:-]*$/.test(body.text) || body.text.length > 200) throw new Error("Search the current command list.");
    return ["\x15", `\x1b[200~${body.text}\x1b[201~`];
  }
  if (body.action === "command") {
    if (!view.browsing || typeof body.text !== "string" || !/^\/[a-z][\w.:-]*(?: [^\x00-\x1f\x7f]*)?$/i.test(body.text) || body.text.length > 2000) throw new Error("Choose a command from the current list.");
    return ["\x15", `\x1b[200~${body.text}\x1b[201~`, "\r"];
  }
  if (body.action === "reply") {
    if (!view.canReply || typeof body.text !== "string" || !body.text.trim() || body.text.length > 2000 || /[\x00-\x09\x0b-\x1f\x7f]/.test(body.text)) throw new Error("Enter a reply to the current question.");
    return [`\x1b[200~${body.text}\x1b[201~`, "\r"];
  }
  const keys: Record<string, string> = { up: "\x1b[A", down: "\x1b[B", left: "\x1b[D", right: "\x1b[C", tab: "\t", enter: "\r", escape: "\x1b" };
  if (body.action !== "key" || typeof body.key !== "string" || !Object.hasOwn(keys, body.key)) throw new Error("Choose an available action.");
  if (body.key === "escape" ? !view.canBack : !view.navigation && !view.browsing) throw new Error("This question has finished. Return to chat.");
  // Known settings always use their option IDs and independently verified menu.
  if ((view.control.menu || view.options.length) && body.key !== "escape") throw new Error("Choose one of the listed options.");
  return [keys[body.key]];
}
