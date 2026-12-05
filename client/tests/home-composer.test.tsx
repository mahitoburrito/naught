import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HomeComposer } from "../src/components/HomeComposer";
import { useStore } from "../src/stores/useStore";

const agents = [
  { id: "claude", name: "Claude Code", command: "claude", description: "", color: "#D97757", icon: "claude" },
  { id: "codex", name: "Codex", command: "codex", description: "", color: "#7A9DFF", icon: "codex" },
  { id: "gemini", name: "Gemini", command: "gemini", description: "", color: "#4796E3", icon: "gemini" },
];
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
const sent = () => JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body));
const pick = (name: string) => { fireEvent.click(screen.getByRole("button", { name: /^Agent:/ })); fireEvent.click(screen.getByRole("menuitemradio", { name: new RegExp(name) })); };

beforeEach(() => {
  sessionStorage.clear(); localStorage.clear();
  useStore.setState({ agents, agentSetups: {}, lastChatAgent: "claude", recentWorkingDirectories: [], sessions: new Map(), nodes: [], launchCwd: "/work/project", selectedNodeId: null,
    launchingAgents: [], agentLaunchError: null, focusedSessionIds: [], workspaceViews: {}, viewMode: "focus", canvasPanelOpen: false,
    addAgentModalOpen: false, newSessionModalOpen: false, focusPickerOpen: false, newSessionForNodeId: null });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ sessionId: "new-session", cwd: "/work/project" })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("home is a chat", () => {
  it("starts a chat with the chosen agent and hands it the first message to send", async () => {
    render(<HomeComposer />);
    const input = screen.getByRole("textbox", { name: "Message Claude Code" });
    expect(document.activeElement).toBe(input);
    pick("Codex");
    fireEvent.change(screen.getByRole("textbox", { name: "Message Codex" }), { target: { value: "Fix the login redirect" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Codex" }), { key: "Enter", shiftKey: true });
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Message Codex" }), { key: "Enter" }); await flush();
    expect(sent()).toMatchObject({ agentId: "codex", cwd: "/work/project" });
    expect(sent().initialPrompt).toBeUndefined();
    expect(sessionStorage.getItem("openui-chat-draft:new-session")).toBe("Fix the login redirect");
    expect(sessionStorage.getItem("openui-chat-send:new-session")).toBe("1");
    expect(useStore.getState().focusedSessionIds).toHaveLength(1);
  });

  it("gives Gemini, which has no chat view, its first message through the server", async () => {
    render(<HomeComposer />);
    pick("Gemini");
    fireEvent.change(screen.getByRole("textbox", { name: "Message Gemini" }), { target: { value: "Summarise the README" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to a new Gemini chat" })); await flush();
    expect(sent()).toMatchObject({ agentId: "gemini", initialPrompt: "Summarise the README" });
    expect(sessionStorage.getItem("openui-chat-draft:new-session")).toBeNull();
  });

  it("starts an empty chat on Enter, and opens Canvas, Timeline and the folder options", async () => {
    render(<HomeComposer />);
    expect(screen.queryByRole("button", { name: /Open a chat/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    expect(useStore.getState()).toMatchObject({ canvasPanelOpen: true, sidePanelTab: "canvas" });
    fireEvent.click(screen.getByRole("button", { name: /Timeline/ }));
    expect(useStore.getState().sidePanelTab).toBe("timeline");
    fireEvent.click(screen.getByRole("button", { name: /^Folder: project/ }));
    expect(useStore.getState().addAgentModalOpen).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Start a Claude Code chat" })); await flush();
    expect(sent()).toMatchObject({ agentId: "claude" });
    expect(sessionStorage.getItem("openui-chat-send:new-session")).toBeNull();
  });

  it("only offers agents that are installed", () => {
    useStore.setState({ agents: agents.filter(agent => agent.id !== "claude") });
    render(<HomeComposer />);
    expect(screen.getByRole("textbox", { name: "Message Codex" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
    expect((screen.getByRole("menuitemradio", { name: /Claude Code/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});
