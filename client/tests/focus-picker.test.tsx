import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FocusPicker } from "../src/components/FocusPicker";
import { useStore, type AgentSession } from "../src/stores/useStore";

const chat = (id: string, name: string, at: number, agentId = "claude"): AgentSession =>
  ({ id, sessionId: `${id}-session`, agentId, agentName: agentId, customName: name, command: agentId, color: "#fff", cwd: "/work/Probe", createdAt: "2026-11-30", lastActivityAt: at, status: "idle" });
const agents = ["claude", "codex", "gemini"].map(id => ({ id, name: id === "claude" ? "Claude Code" : id === "codex" ? "Codex" : "Gemini", command: id, description: "", color: "#fff", icon: id }));

beforeEach(() => {
  Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
  useStore.setState({ agents, sessions: new Map([["a", chat("a", "Fix checkout spinner", 100)], ["b", chat("b", "Pricing page copy", 300)], ["c", chat("c", "Reward model sweep", 200, "codex")]]),
    nodes: [], viewMode: "focus", focusedSessionIds: ["b"], pinnedSessionIds: [], selectedNodeId: "b", focusPickerOpen: true, launchingAgents: [], agentLaunchError: null,
    addAgentModalOpen: false, newSessionModalOpen: false, launchCwd: "/work/Probe", recentWorkingDirectories: [], agentSetups: {}, sessionReadAt: {} });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ sessionId: "new-session", cwd: "/work/Probe" }) } as Response));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const input = () => screen.getByRole("combobox", { name: "Find a chat or start an agent" });
const titles = () => screen.getAllByRole("option").map(row => row.querySelector("strong")?.textContent);

describe("Add to Focus", () => {
  it("lists chats that are not on screen first and adds the chosen one beside the others", () => {
    render(<FocusPicker />);
    expect(titles()).toEqual(["Reward model sweep", "Fix checkout spinner", "Pricing page copy"]);
    expect(screen.getByRole("option", { name: /Pricing page copy/ }).textContent).toContain("In Focus");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(useStore.getState().focusedSessionIds).toEqual(["b", "c"]);
    expect(useStore.getState().selectedNodeId).toBe("c");
    expect(useStore.getState().focusPickerOpen).toBe(false);
  });

  it("filters as you type, keeps choosing with Shift, and pins with Command", () => {
    render(<FocusPicker />);
    fireEvent.change(input(), { target: { value: "checkout" } });
    expect(titles()).toEqual(["Fix checkout spinner"]);
    fireEvent.keyDown(input(), { key: "Enter", shiftKey: true });
    expect(useStore.getState().focusedSessionIds).toEqual(["b", "a"]);
    expect(useStore.getState().focusPickerOpen).toBe(true);
    fireEvent.change(input(), { target: { value: "sweep" } });
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    expect(useStore.getState().pinnedSessionIds).toEqual(["c"]);
    expect(useStore.getState().focusedSessionIds).toEqual(["b", "a", "c"]);
    expect(useStore.getState().focusPickerOpen).toBe(false);
  });

  it("starts a new agent from the same list, by click or by name", async () => {
    render(<FocusPicker />);
    fireEvent.click(screen.getByRole("button", { name: /^Gemini/ }));
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]!.body))).toMatchObject({ agentId: "gemini" });
    expect(useStore.getState().focusPickerOpen).toBe(false);
    cleanup(); useStore.setState({ focusPickerOpen: true }); render(<FocusPicker />);
    fireEvent.change(input(), { target: { value: "new codex" } });
    expect(titles()).toEqual(["New Codex chat"]);
  });

  it("closes on Escape without changing Focus", () => {
    render(<FocusPicker />);
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(useStore.getState().focusPickerOpen).toBe(false);
    expect(useStore.getState().focusedSessionIds).toEqual(["b"]);
  });
});
