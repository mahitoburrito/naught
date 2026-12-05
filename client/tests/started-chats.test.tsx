import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StartChatsRequest } from "../src/components/StartChatsRequest";
import { SessionListPanel } from "../src/components/SessionListPanel";
import { FocusMode } from "../src/components/FocusMode";
import { useStore, type AgentSession } from "../src/stores/useStore";

const chat = (id: string, name: string, extra: Partial<AgentSession> = {}): AgentSession =>
  ({ id, sessionId: id, agentId: "gemini", agentName: "Gemini", customName: name, command: "gemini", color: "#fff", cwd: "/work/Probe", createdAt: "2026-12-04", lastActivityAt: 1, status: "idle", ...extra });
const response = (ok = true, status = 200) => ({ ok, status, json: async () => ok ? { status: "approved" } : { error: "This question was already answered." } }) as Response;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  localStorage.clear();
  useStore.setState({ sessions: new Map([
    ["lead", chat("lead", "Plan the login fix", { spawnRequest: { id: "ask-1", count: 2, reason: "Compare two fixes" } })],
    ["helper", chat("helper", "Try the first fix", { agentId: "gemini", parentSessionId: "lead" })],
  ]), nodes: [], viewMode: "focus", sidebarOpen: false, sessionListOpen: true, selectedNodeId: "lead", focusedSessionIds: ["lead", "helper"], pinnedSessionIds: [], sessionListGrouping: "recent",
    collapsedSessionGroups: [], sessionReadAt: {}, agentActivityEvents: [], workspaceViews: {}, hideStartedChats: false, focusLayout: "grid", canvasPanelOpen: false, browserPanelOpen: false, deleteSelection: [] });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
  vi.stubGlobal("WebSocket", class { static OPEN = 1; readyState = 0; close() {} send() {} });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("an agent asking to start chats", () => {
  it.each([["Allow 2 chats", true], ["Don’t allow", false]])("%s sends the user's answer and clears the question", async (label, allow) => {
    render(<StartChatsRequest request={{ id: "ask-1", count: 2, reason: "Compare two fixes" }} agentName="Gemini" />);
    expect(screen.getByRole("alertdialog", { name: "Gemini wants to start 2 chats" })).toBeTruthy();
    expect(screen.getByText("Compare two fixes")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: label as string })); await flush();
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/agent-chats/requests/ask-1/answer");
    expect(JSON.parse(String(init!.body))).toEqual({ allow });
    expect(useStore.getState().sessions.get("lead")?.spawnRequest).toBeUndefined();
  });

  it("keeps the question when the answer could not be sent", async () => {
    vi.mocked(fetch).mockResolvedValue(response(false, 500));
    render(<StartChatsRequest request={{ id: "ask-1", count: 1, reason: "" }} agentName="Codex" />);
    fireEvent.click(screen.getByRole("button", { name: "Allow 1 chat" })); await flush();
    expect(screen.getByRole("alert").textContent).toContain("already answered");
    expect(useStore.getState().sessions.get("lead")?.spawnRequest?.id).toBe("ask-1");
  });
});

describe("chats an agent started", () => {
  it("can be hidden from the chat list and shown again", () => {
    render(<SessionListPanel />);
    expect(screen.getByRole("button", { name: "Try the first fix Ready" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Chat list options" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Hide chats started by agents" }));
    expect(useStore.getState().hideStartedChats).toBe(true);
    expect(screen.queryByRole("button", { name: "Try the first fix Ready" })).toBeNull();
    expect(screen.getByRole("button", { name: "Plan the login fix Ready" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Chat list options" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Show chats started by agents" }));
    expect(screen.getByRole("button", { name: "Try the first fix Ready" })).toBeTruthy();
  });

  it("show as panes beside their starter, with one button on it to hide them", async () => {
    // Chat panes, so no console has to be drawn here.
    const sessions = new Map([...useStore.getState().sessions].map(([id, session]) => [id, { ...session, agentId: "codex", agentName: "Codex" }]));
    useStore.setState({ sessions });
    vi.mocked(fetch).mockResolvedValue({ ok: true, status: 200, json: async () => ({ state: "ready", messages: [] }) } as Response);
    render(<FocusMode />); await flush();
    expect(screen.getByRole("region", { name: "Try the first fix focus pane" })).toBeTruthy();
    expect(screen.getByRole("alertdialog", { name: "Codex wants to start 2 chats" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^1 chat started by Plan the login fix\. Hide/ }));
    expect(screen.queryByRole("region", { name: "Try the first fix focus pane" })).toBeNull();
    expect(screen.getByRole("region", { name: "Plan the login fix focus pane" })).toBeTruthy();
    // Still open underneath: showing them brings the pane straight back.
    expect(useStore.getState().focusedSessionIds).toEqual(["lead", "helper"]);
    fireEvent.click(screen.getByRole("button", { name: /^1 chat started by Plan the login fix\. Show/ }));
    expect(screen.getByRole("region", { name: "Try the first fix focus pane" })).toBeTruthy();
  });
});
