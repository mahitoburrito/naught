import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkLog } from "../src/components/WorkLog";
import { useStore, type AgentSession } from "../src/stores/useStore";
import { useMultiplayerUI } from "../src/components/MultiplayerCanvas";

const chat = (id: string, name: string): AgentSession => ({ id, sessionId: `session-${id}`, agentId: "claude", agentName: "Claude Code", customName: name, command: "claude", color: "#fff", cwd: "/work/Probe", createdAt: "2026-12-04", status: "idle" });
const notes = [
  { kind: "decision", sessionId: "session-a", chat: "Design the server mode", agentId: "claude", at: Date.parse("2026-12-03"), text: "Reach the server through an SSH tunnel." },
  { kind: "note", sessionId: "session-gone", chat: "Old release notes", agentId: "codex", at: Date.parse("2026-12-01"), text: "Names come from the first request." },
];
const hits = [{ kind: "answered", sessionId: "session-a", chat: "Design the server mode", agentId: "claude", at: Date.parse("2026-12-03"), text: "…Pane keeps listening only on loopback…" }];
const json = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;
const settle = async (ms = 0) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); }); };

beforeEach(() => {
  localStorage.clear();
  useMultiplayerUI.setState({ name: null });
  useStore.setState({ sessions: new Map([["a", chat("a", "Design the server mode")]]), nodes: [], selectedNodeId: "a", focusedSessionIds: [], pinnedSessionIds: [], viewMode: "focus" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => init?.method === "POST" ? json({}) : json(String(url).includes("/search") ? { hits } : { notes })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("work log", () => {
  it("shows the latest decisions, opens a live chat, and marks a deleted one", async () => {
    render(<WorkLog />); await settle();
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/worklog/notes?limit=60");
    const live = screen.getByRole("button", { name: /Decision.*Design the server mode.*SSH tunnel/ });
    expect(screen.getByText(/Old release notes · chat deleted/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Old release notes/ })).toBeNull();
    fireEvent.click(live);
    expect(useStore.getState().focusedSessionIds).toEqual(["a"]);
  });

  it("searches decisions and past chats as you type", async () => {
    render(<WorkLog />); await settle();
    fireEvent.change(screen.getByRole("textbox", { name: "Search the work log" }), { target: { value: "loopback  only" } }); await settle(220);
    expect(vi.mocked(fetch).mock.calls.at(-1)![0]).toBe("/api/worklog/search?q=loopback%20%20only&limit=40");
    expect(screen.getByRole("list", { name: "Search results" }).textContent).toContain("listening only on loopback");
    fireEvent.click(screen.getByRole("button", { name: "Clear search" })); await settle();
    expect(screen.getByRole("list", { name: "Latest decisions and notes" })).toBeTruthy();
  });

  it("writes a decision against the open chat", async () => {
    render(<WorkLog />); await settle();
    const input = screen.getByRole("textbox", { name: "Write down a decision" });
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "  Ship the tunnel first.  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save" })); await settle();
    const post = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === "POST")!;
    expect(post[0]).toBe("/api/worklog/notes");
    expect(JSON.parse(String(post[1]!.body))).toEqual({ sessionId: "session-a", kind: "decision", text: "Ship the tunnel first." });
    expect((input as HTMLInputElement).value).toBe("");
  });

  it("stays on this computer while signed out", async () => {
    render(<WorkLog />); await settle();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("/api/multiplayer/"))).toBe(false);
    expect(screen.getByText(/Only on this computer/)).toBeTruthy();
  });

  it("signed in, sends my decisions to the team and shows everyone's by name", async () => {
    useMultiplayerUI.setState({ name: "Ash" });
    const mine = { id: "a1", kind: "decision", sessionId: "session-a", chat: "Design the server mode", agentId: "claude", cwd: "/Users/ash/code/pane", at: 2000, text: "Reach the server through an SSH tunnel." };
    const team = [
      { id: "m1", kind: "decision", chat: "Pick a database", agentId: "codex", project: "api", at: 3000, text: "Use Postgres, because the data is relational.", author: { id: "u2", name: "Mahit" } },
      { id: "a1", kind: "decision", chat: "Design the server mode", agentId: "claude", project: "pane", at: 2000, text: "Reach the server through an SSH tunnel.", author: { id: "u1", name: "Ash" } },
    ];
    const posted: unknown[] = [];
    vi.mocked(fetch).mockImplementation(async (url: any, init?: RequestInit) => {
      const path = String(url);
      if (path.startsWith("/api/worklog/notes?since=")) return json({ notes: path.includes("since=0&") ? [mine] : [] });
      if (path === "/api/multiplayer/log" && init?.method === "POST") { posted.push(JSON.parse(String(init.body))); return json({ added: 1 }); }
      if (path.startsWith("/api/multiplayer/log?")) return json({ entries: team });
      return json({ notes: [mine] });
    });
    render(<WorkLog />); await settle(20);
    // Only the folder's name goes up, never the path.
    expect(posted).toEqual([{ entries: [{ id: "a1", kind: "decision", text: mine.text, chat: mine.chat, agentId: "claude", project: "pane", at: 2000 }] }]);
    expect(localStorage.getItem("pane-team-log-sent")).toBe("2000");
    const rows = screen.getByRole("list", { name: "Latest decisions and notes" }).querySelectorAll("li");
    expect([...rows].map(row => row.querySelector(".worklog-chat")?.textContent)).toEqual(["Mahit · Pick a database", "Ash · Design the server mode"]);
    // A teammate's chat lives on their computer: nothing to open, and not called deleted.
    expect(screen.queryByRole("button", { name: /Pick a database/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Design the server mode/ }));
    expect(useStore.getState().focusedSessionIds).toEqual(["a"]);
    expect(screen.getByText(/shared with your team\. Chats stay private/)).toBeTruthy();
    // Nothing new to send the next time round.
    cleanup(); posted.length = 0;
    render(<WorkLog />); await settle(20);
    expect(posted).toEqual([]);
  });

  it("says so when there is nothing yet, and when the log cannot be read", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ notes: [] }));
    render(<WorkLog />); await settle();
    expect(screen.getByText(/No decisions yet/)).toBeTruthy();
    cleanup();
    vi.mocked(fetch).mockResolvedValue(json({}, false));
    render(<WorkLog />); await settle();
    expect(screen.getByRole("alert").textContent).toContain("could not be read");
  });
});
