import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkLog } from "../src/components/WorkLog";
import { useStore, type AgentSession } from "../src/stores/useStore";

const chat = (id: string, name: string): AgentSession => ({ id, sessionId: `session-${id}`, agentId: "claude", agentName: "Claude Code", customName: name, command: "claude", color: "#fff", cwd: "/work/Probe", createdAt: "2026-12-04", status: "idle" });
const notes = [
  { kind: "decision", sessionId: "session-a", chat: "Design the server mode", agentId: "claude", at: Date.parse("2026-12-03"), text: "Reach the server through an SSH tunnel." },
  { kind: "note", sessionId: "session-gone", chat: "Old release notes", agentId: "codex", at: Date.parse("2026-12-01"), text: "Names come from the first request." },
];
const hits = [{ kind: "answered", sessionId: "session-a", chat: "Design the server mode", agentId: "claude", at: Date.parse("2026-12-03"), text: "…Pane keeps listening only on loopback…" }];
const json = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;
const settle = async (ms = 0) => { await act(async () => { await new Promise(resolve => setTimeout(resolve, ms)); }); };

beforeEach(() => {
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
