import { createHash } from "node:crypto";

export interface AgentMenu {
  version: string;
  kind: "model" | "effort" | "permissions" | "update" | "setup";
  title: string;
  detail?: string;
  options: { id: string; label: string; description: string; selected: boolean }[];
}

// Only known settings menus are mirrored. Unknown approvals and login screens never become generic Enter actions.
// The known development-channel setup prompt keeps its full warning and choices.
export function parseAgentMenu(screen: string): AgentMenu | undefined {
  const lines = screen.trimEnd().split("\n");
  const update = lines.findIndex(line => /^\s*Update available\b/.test(line));
  if (update >= 0 && /enter.*continue.*esc.*skip/i.test(lines.slice(update).join("\n"))) {
    return stamp({ kind: "update", title: "Agent update available", options: [] });
  }
  const setup = lines.findIndex(line => /^\s*WARNING: Loading development channels\s*$/.test(line));
  if (setup >= 0) {
    const body = lines.slice(setup);
    if (/^\s*Enter to confirm\s*[·•]\s*Esc to cancel\s*$/i.test(body.at(-1) || "")) {
      const rows = body.map(line => line.match(/^\s*([›❯>])?\s*(\d+)\.\s+(I am using this for local development|Exit)\s*$/)).filter(Boolean);
      if (rows.length === 2 && rows[0]![2] === "1" && rows[1]![2] === "2" && rows.filter(row => row![1]).length === 1) {
        const firstOption = body.findIndex(line => /^\s*[›❯>]?\s*1\./.test(line));
        return stamp({ kind: "setup", title: "Claude development channel", detail: body.slice(0, firstOption).map(line => line.trim()).filter(line => line && !/^[-─━]+$/.test(line)).join("\n"), options: rows.map(row => ({ id: row![2], label: row![3], description: "", selected: Boolean(row![1]) })) });
      }
    }
    return;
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
