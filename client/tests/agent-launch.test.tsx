import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { useStore, type AgentSession } from "../src/stores/useStore";
import { agentShortcut, useAgentShortcuts } from "../src/hooks/useAgentShortcuts";
import { launchAgentChat } from "../src/utils/agentLauncher";

const agents = [
  { id: "claude", name: "Claude Code", command: "claude", description: "", color: "#D97757", icon: "claude" },
  { id: "codex", name: "Codex", command: "codex", description: "", color: "#7A9DFF", icon: "codex" },
  { id: "gemini", name: "Gemini", command: "gemini", description: "", color: "#4796E3", icon: "gemini" },
];
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;
const keyboard = (overrides = {}) => ({ key: "n", code: "KeyN", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: false, ...overrides });

beforeEach(() => {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  useStore.setState({ agents, agentSetups:{}, lastChatAgent:"claude", recentWorkingDirectories:[], sessions: new Map(), nodes: [], launchCwd: "/work/project", selectedNodeId: null,
    launchingAgents: [], agentLaunchError: null, focusedSessionIds: [], workspaceViews: {}, viewMode: "canvas",
    addAgentModalOpen: false, newSessionModalOpen: false, commandPaletteOpen: false, focusPickerOpen: false, newSessionForNodeId: null, deleteSelection: [] });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ sessionId: "real-session", cwd: "/work/project" })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete window.electronAPI; });

describe("quick agent chats", () => {
  it.each(["claude", "codex"] as const)("starts %s in the same chat wrapper without permission-bypass flags", async (id) => {
    const nodeId = await launchAgentChat(id);
    const options = vi.mocked(fetch).mock.calls[0][1]!;
    expect(JSON.parse(String(options.body))).toMatchObject({ agentId: id, command: id, cwd: "/work/project" });
    expect(useStore.getState().sessions.get(nodeId!)?.sessionId).toBe("real-session");
    expect(useStore.getState().workspaceViews[nodeId!]).toBe("chat");
    expect(useStore.getState().viewMode).toBe("focus");
    expect(useStore.getState().focusedSessionIds).toContain(nodeId);
    expect(useStore.getState().launchingAgents).toEqual([]);
  });

  it("uses the current chat's project and keeps already-open chats", async () => {
    const session = { id: "old", sessionId: "old-session", cwd: "/work/worktree", originalCwd: "/work/original", command:"claude", agentId:"claude" } as AgentSession;
    useStore.setState({ sessions: new Map([["old", session]]), selectedNodeId: "old", focusedSessionIds: ["old"] });
    const nodeId = await launchAgentChat("claude");
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body)).cwd).toBe("/work/worktree");
    expect(useStore.getState().focusedSessionIds).toEqual(["old", nodeId]);
  });

  it("prevents duplicate launches while a request is pending", async () => {
    let resolve!: (value: Response) => void;
    vi.mocked(fetch).mockReturnValue(new Promise((done) => { resolve = done; }));
    const first = launchAgentChat("codex");
    expect(await launchAgentChat("codex")).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    resolve(response({ sessionId: "once" }));
    await first;
    expect(useStore.getState().sessions.size).toBe(1);
  });

  it("shows launch failures without an empty or broken chat, then permits retry", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(response({ error: "CLI not installed" }, false));
    expect(await launchAgentChat("claude")).toBeNull();
    expect(useStore.getState().agentLaunchError).toContain("CLI not installed");
    expect(useStore.getState().sessions.size).toBe(0);
    expect(useStore.getState().launchingAgents).toEqual([]);
    expect(await launchAgentChat("claude")).toBeTruthy();
    expect(useStore.getState().agentLaunchError).toBeNull();
  });
});

describe("agent shortcuts", () => {
  it("recognizes shifted digit codes and leaves shell, Alt, and IME keys alone", () => {
    expect(agentShortcut(keyboard())).toBe("choose");
    expect(agentShortcut(keyboard({ key: "!", code: "Digit1", shiftKey: true }))).toBe("claude");
    expect(agentShortcut(keyboard({ key: "@", code: "Digit2", shiftKey: true }))).toBe("codex");
    expect(agentShortcut(keyboard({ metaKey: false, ctrlKey: true }))).toBeNull();
    expect(agentShortcut(keyboard({ altKey: true }))).toBeNull();
    expect(agentShortcut(keyboard({ isComposing: true }))).toBeNull();
    expect(agentShortcut(keyboard({ metaKey: false, ctrlKey: true }), false)).toBe("choose");
  });

  it("captures shortcuts before a terminal sees them and ignores held keys", async () => {
    renderHook(useAgentShortcuts);
    const terminal = document.createElement("textarea"); document.body.append(terminal);
    const shell = vi.fn(); terminal.addEventListener("keydown", shell);
    await act(async () => { fireEvent.keyDown(terminal, { key: "!", code: "Digit1", metaKey: true, shiftKey: true }); });
    await act(async () => { fireEvent.keyDown(terminal, { key: "!", code: "Digit1", metaKey: true, shiftKey: true, repeat: true }); });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(shell).not.toHaveBeenCalled();
    terminal.remove();
  });

  it("opens the chooser without starting an agent or discarding an existing form", async () => {
    renderHook(useAgentShortcuts);
    fireEvent.keyDown(window, { key: "n", metaKey: true });
    expect(useStore.getState().addAgentModalOpen).toBe(true);
    await act(async () => { fireEvent.keyDown(window, { key: "@", code: "Digit2", shiftKey: true, metaKey: true }); });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts native File-menu actions while the embedded browser has focus", async () => {
    let receive: (...args: unknown[]) => void = () => {};
    window.electronAPI = { platform: "darwin", isElectron: true, invoke: vi.fn(), on: vi.fn((_channel, callback) => { receive = callback; }), removeAllListeners: vi.fn() };
    const hook = renderHook(useAgentShortcuts);
    await act(async () => receive("codex"));
    expect(useStore.getState().sessions.size).toBe(1);
    hook.unmount();
    expect(window.electronAPI.removeAllListeners).toHaveBeenCalledWith("pane:new-agent");
  });
});

describe("Gemini, Focus and pane shortcuts", () => {
  const chat = (id: string, agentId = "claude", command = agentId) => ({ id, sessionId: `${id}-session`, agentId, agentName: agentId, command, cwd: "/work/project", color: "#fff", createdAt: "2026-11-30T00:00:00Z", status: "idle" }) as AgentSession;

  it("starts Gemini in its console with the default model, then reuses the last Gemini setup", async () => {
    const first = await launchAgentChat("gemini");
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))).toMatchObject({ agentId: "gemini", command: "gemini", model: "gemini-4-neon", cwd: "/work/project" });
    expect(useStore.getState().workspaceViews[first!]).toBe("terminal");
    expect(useStore.getState().lastChatAgent).toBe("gemini");
    expect(useStore.getState().agentSetups).toEqual({});
    useStore.setState({ sessions: new Map([["g", chat("g", "gemini", "gemini --model gemini-4-carbon --yolo")]]) });
    await launchAgentChat("gemini");
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]!.body))).toMatchObject({ model: "gemini-4-carbon", permissionMode: "yolo" });
  });

  it("maps the new keys without stealing typing shortcuts", () => {
    expect(agentShortcut(keyboard({ key: "#", code: "Digit3", shiftKey: true }))).toBe("gemini");
    expect(agentShortcut(keyboard({ key: "o", code: "KeyO" }))).toBe("focus");
    expect(agentShortcut(keyboard({ key: "w", code: "KeyW" }))).toBe("close-pane");
    expect(agentShortcut(keyboard({ key: "Backspace", code: "Backspace", shiftKey: true }))).toBe("delete-chat");
    // Command-Backspace alone clears a line of text; it must stay with the editor.
    expect(agentShortcut(keyboard({ key: "Backspace", code: "Backspace" }))).toBeNull();
    expect(agentShortcut(keyboard({ key: "o", code: "KeyO", metaKey: false }))).toBeNull();
  });

  it("opens the Add to Focus list, closes the pane in front, and asks before deleting", () => {
    useStore.setState({ sessions: new Map([["a", chat("a")], ["b", chat("b")]]), viewMode: "focus", focusedSessionIds: ["a", "b"], selectedNodeId: "b" });
    renderHook(() => useAgentShortcuts());
    act(() => { fireEvent.keyDown(window, keyboard({ key: "o", code: "KeyO" })); });
    expect(useStore.getState().focusPickerOpen).toBe(true);
    act(() => { fireEvent.keyDown(window, keyboard({ key: "o", code: "KeyO" })); });
    expect(useStore.getState().focusPickerOpen).toBe(false);
    act(() => { fireEvent.keyDown(window, keyboard({ key: "w", code: "KeyW" })); });
    expect(useStore.getState().focusedSessionIds).toEqual(["a"]);
    expect(useStore.getState().selectedNodeId).toBe("a");
    expect(useStore.getState().sessions.size).toBe(2);
    act(() => { fireEvent.keyDown(window, keyboard({ key: "Backspace", code: "Backspace", shiftKey: true })); });
    expect(useStore.getState().deleteSelection).toEqual(["a"]);
    expect(fetch).not.toHaveBeenCalled();
    useStore.setState({ deleteSelection: [] });
    // Closing the last pane leaves the empty workspace; there the key does nothing.
    act(() => { fireEvent.keyDown(window, keyboard({ key: "w", code: "KeyW" })); });
    expect(useStore.getState().viewMode).toBe("focus");
    expect(useStore.getState().focusedSessionIds).toEqual([]);
    act(() => { fireEvent.keyDown(window, keyboard({ key: "w", code: "KeyW" })); });
    expect(useStore.getState().sessions.size).toBe(2);
  });
});
