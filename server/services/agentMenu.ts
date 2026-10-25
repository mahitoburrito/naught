import { createHash } from "node:crypto";

export interface AgentMenu {
  version: string;
  kind: "model" | "effort" | "permissions" | "update";
  title: string;
  detail?: string;
  options: { id: string; label: string; description: string; selected: boolean }[];
}

// Only known settings menus are mirrored. Approval prompts and login screens
// must never become a generic "press Enter" action in the chat UI.
export function parseAgentMenu(screen: string): AgentMenu | undefined {
  const lines = screen.trimEnd().split("\n");
  const update = lines.findIndex(line => /^\s*Update available\b/.test(line));
  if (update >= 0 && /enter.*continue.*esc.*skip/i.test(lines.slice(update).join("\n"))) {
    return stamp({ kind: "update", title: "Agent update available", options: [] });
  }
  const start = lines.findIndex(line => /^\s*(Select Model(?: and Effort)?|Select Reasoning (?:Level|Effort)(?: for .+)?|Update Model Permissions|Advanced Reasoning|Select (?:a )?model)\s*$/i.test(line));
  if (start < 0) return;
  const body = lines.slice(start);
  if (/(?:^|\n)\s*[›❯>]\s*(?:Ask Codex|Try ["“']|$)/m.test(body.join("\n"))) return;
  if (!/\besc\b.*(?:back|cancel|exit)/i.test(body.slice(-5).join("\n"))) return;
  if (/(?:would you like to|do you trust|allow this|approve this|login|sign in)/i.test(body.join("\n"))) return;
  const title = body[0].trim();
  const kind = /permissions/i.test(title) ? "permissions" : /reasoning/i.test(title) ? "effort" : "model";
  const options: AgentMenu["options"] = [];
  const detail: string[] = [];
  for (const line of body.slice(1)) {
    if (/^\s*(?:enter|press enter|for default|esc|↑|↓)/i.test(line)) break;
    const match = line.match(/^\s*([›❯>])?\s*(\d+)[.)]\s+(.+)$/);
    if (match) {
      const [label, ...description] = match[3].trim().split(/\s{2,}/);
      options.push({ id: match[2], label, description: description.join(" "), selected: Boolean(match[1]) });
    } else if (line.trim() && options.length) {
      options[options.length - 1].description += ` ${line.trim()}`;
    } else if (line.trim()) detail.push(line.trim());
  }
  if (options.length < 2 || options.length > 20 || options.filter(option => option.selected).length !== 1 || new Set(options.map(option => option.id)).size !== options.length) return;
  return stamp({ kind, title, options, ...(detail.length ? { detail: detail.join(" ") } : {}) });
}
function stamp(menu: Omit<AgentMenu, "version">): AgentMenu {
  return { ...menu, version: createHash("sha256").update(JSON.stringify(menu)).digest("hex").slice(0, 24) };
}
