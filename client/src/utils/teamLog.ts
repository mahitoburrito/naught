import { useMultiplayerUI } from "../components/MultiplayerCanvas";

/**
 * Decisions and notes are shared with the team; chats are not. This sends the
 * ones written on this computer to the team log, a few at a time, and
 * remembers how far it got. Sending one twice adds it once.
 */
const SENT_KEY = "pane-team-log-sent";
export type TeamEntry = { id: string; kind: "decision" | "note"; text: string; chat: string; agentId: string; project: string; at: number; author: { id: string; name: string } };

/** Signed in to a team: the only time anything leaves this computer. */
export const onTeam = () => Boolean(useMultiplayerUI.getState().name);

let running: Promise<"sent" | "signed-out" | "failed"> | null = null;
export function sendToTeamLog(): Promise<"sent" | "signed-out" | "failed"> {
  if (!onTeam()) return Promise.resolve("signed-out");
  return running ||= (async () => {
    try {
      let since = 0;
      try { since = Number(localStorage.getItem(SENT_KEY)) || 0; } catch { /* Start from the beginning. */ }
      for (let round = 0; round < 40; round++) {
        const local = await fetch(`/api/worklog/notes?since=${since}&limit=8`);
        if (!local.ok) return "failed";
        const { notes } = await local.json() as { notes: { id: string; kind: string; text: string; chat: string; agentId: string; cwd: string; at: number }[] };
        if (!notes.length) return "sent";
        const response = await fetch("/api/multiplayer/log", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entries: notes.map(note => ({ id: note.id, kind: note.kind, text: note.text, chat: note.chat, agentId: note.agentId, project: note.cwd.split(/[\\/]/).filter(Boolean).pop() || "", at: note.at })) }) });
        if (response.status === 401 || response.status === 403) return "signed-out";
        if (!response.ok) return "failed";
        since = notes[notes.length - 1].at;
        try { localStorage.setItem(SENT_KEY, String(since)); } catch { /* It is sent again next time, and added once. */ }
      }
      return "sent";
    } catch { return "failed"; }
    finally { running = null; }
  })();
}

export async function readTeamLog(query: string): Promise<TeamEntry[] | null> {
  if (!onTeam()) return null;
  try {
    const response = await fetch(`/api/multiplayer/log?limit=60${query ? `&q=${encodeURIComponent(query)}` : ""}`);
    if (!response.ok) return null;
    return (await response.json()).entries as TeamEntry[];
  } catch { return null; }
}
