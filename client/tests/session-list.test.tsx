import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionListPanel } from "../src/components/SessionListPanel";
import { useStore, type AgentSession } from "../src/stores/useStore";
function chat(id: string, name: string, at: number, status: AgentSession["status"] = "idle"): AgentSession {
  return { id, sessionId: id, agentId: "codex", agentName: "Codex", customName: name, command: "codex", color: "#fff", cwd: "/work/Probe", createdAt: "2026-10-20", lastActivityAt: at, status };
}
const response = (ok = true) => ({ ok, json: async () => ok ? { success: true } : { error: "offline" } }) as Response;
beforeEach(() => {
  localStorage.clear();
  useStore.setState({ sessions: new Map([["a", chat("a", "Fix checkout spinner", 200)], ["b", chat("b", "Review launch video", 300, "disconnected")]]), nodes: [], viewMode: "canvas", sidebarOpen: false, sessionListOpen: true, selectedNodeId: null, focusedSessionIds: [], pinnedSessionIds: [], sessionListGrouping: "recent", collapsedSessionGroups: [], sessionReadAt: {}, agentActivityEvents: [], statusFilter: "all", deleteSelection: [] });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response()));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function options(title: string) { fireEvent.click(screen.getByRole("button", { name: `Options for ${title}` })); }

describe("chat history", () => {
  it("keeps offline history reachable and sorts by activity instead of creation", () => {
    useStore.setState({ statusFilter: "running" }); render(<SessionListPanel />);
    const recent = screen.getByRole("region", { name: "Recents" });
    expect(within(recent).getAllByRole("button").filter(x => x.className === "chat-list-row").map(x => x.querySelector(".chat-list-title")?.textContent)).toEqual(["Review launch video", "Fix checkout spinner"]);
    fireEvent.click(screen.getByRole("button", { name: "Review launch video Offline" }));
    expect(useStore.getState().selectedNodeId).toBe("b");
    expect(useStore.getState().sidebarOpen).toBe(true);
    expect(useStore.getState().viewMode).toBe("canvas");
  });
  it("searches title, provider and project, including stopped chats", () => {
    render(<SessionListPanel />);
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "VIDEO codex Probe" } });
    expect(screen.getByRole("button", { name: "Review launch video Offline" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Fix checkout spinner Ready" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Search chats" }), { target: { value: "missing" } });
    expect(screen.getByText("No chats found.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(screen.getByRole("button", { name: "Fix checkout spinner Ready" })).toBeTruthy();
  });
  it("pins durably and adds to Focus without leaving Canvas", () => {
    useStore.setState({ focusedSessionIds: ["b"] }); render(<SessionListPanel />);
    options("Fix checkout spinner"); fireEvent.click(screen.getByRole("menuitem", { name: "Pin chat" }));
    expect(within(screen.getByRole("region", { name: "Pinned" })).getByRole("button", { name: "Fix checkout spinner Ready" })).toBeTruthy();
    expect(useStore.getState().focusedSessionIds).toEqual(["b", "a"]);
    expect(useStore.getState().viewMode).toBe("canvas");
    expect(JSON.parse(localStorage.getItem("openui-desktop-ui-state")!).pinnedSessionIds).toEqual(["a"]);
    options("Fix checkout spinner"); fireEvent.click(screen.getByRole("menuitem", { name: "Unpin chat" }));
    expect(screen.queryByRole("region", { name: "Pinned" })).toBeNull();
  });
  it("saves rename to the server and leaves the old name when saving fails", async () => {
    render(<SessionListPanel />); options("Fix checkout spinner"); fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Chat title" }), { target: { value: "  Fix Stripe checkout  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Fix Stripe checkout Ready" })).toBeTruthy());
    expect(fetch).toHaveBeenCalledWith("/api/sessions/a", expect.objectContaining({ method: "PATCH", body: JSON.stringify({ customName: "Fix Stripe checkout" }) }));
    options("Fix Stripe checkout"); fireEvent.click(screen.getByRole("menuitem", { name: "Rename" }));
    vi.mocked(fetch).mockResolvedValue(response(false));
    fireEvent.change(screen.getByRole("textbox", { name: "Chat title" }), { target: { value: "Unsaved title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save title" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Could not save"));
    expect(useStore.getState().sessions.get("a")?.customName).toBe("Fix Stripe checkout");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Fix Stripe checkout Ready" })).toBeTruthy();
  });
  it("shows project groups on request and keeps pins above them", () => {
    useStore.setState({ pinnedSessionIds: ["a"] }); render(<SessionListPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Chat list options" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Group by project" }));
    expect(screen.getByRole("region", { name: "Pinned" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Probe" })).getByRole("button", { name: "Review launch video Offline" })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("openui-desktop-ui-state")!).sessionListGrouping).toBe("project");
  });
  it("marks a completed reply read when its chat is opened, and marks later replies unread", () => {
    useStore.setState({ agentActivityEvents: [{ id: "done", nodeId: "a", sessionId: "a", title: "Done", body: "", color: "", status: "idle", createdAt: 100 }] });
    render(<SessionListPanel />); expect(screen.getByLabelText("Unread reply")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fix checkout spinner Ready" }));
    expect(screen.queryByLabelText("Unread reply")).toBeNull();
    act(() => useStore.getState().setSidebarOpen(false));
    act(() => useStore.setState({ agentActivityEvents: [{ id: "next", nodeId: "a", sessionId: "a", title: "Done", body: "", color: "", status: "idle", createdAt: Date.now() + 5000 }] }));
    expect(screen.getByLabelText("Unread reply")).toBeTruthy();
  });
  it("opens another Focus chat without discarding existing panels", () => {
    useStore.setState({ viewMode: "focus", focusedSessionIds: ["a"] }); render(<SessionListPanel />);
    expect(screen.getByRole("complementary")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review launch video Offline" }));
    expect(useStore.getState().focusedSessionIds).toEqual(["a", "b"]);
    expect(screen.getByRole("complementary")).toBeTruthy();
    // A chat that already has a pane offers the way out, not a second way in.
    options("Fix checkout spinner");
    expect(screen.queryByRole("menuitem", { name: "Add to Focus" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove from Focus" }));
    expect(useStore.getState().focusedSessionIds).toEqual(["b"]);
    expect(useStore.getState().sessions.has("a")).toBe(true);
  });
  it("adds to Focus and pins from the row itself, and shows which chats are in Focus", () => {
    render(<SessionListPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Add Fix checkout spinner to Focus" }));
    expect(useStore.getState().focusedSessionIds).toEqual(["a"]);
    expect(useStore.getState().viewMode).toBe("focus");
    // The list stays open so a second chat can join the first.
    expect(screen.getByRole("complementary")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pin Review launch video" }));
    expect(useStore.getState().pinnedSessionIds).toEqual(["b"]);
    expect(useStore.getState().focusedSessionIds).toEqual(["a", "b"]);
    expect(screen.getByRole("button", { name: "Review launch video Offline" }).closest(".chat-list-item")?.getAttribute("data-open")).toBe("true");
    // Removing a pinned chat unpins it, or it would return on the next visit.
    fireEvent.click(screen.getByRole("button", { name: "Remove Review launch video from Focus" }));
    expect(useStore.getState().focusedSessionIds).toEqual(["a"]);
    expect(useStore.getState().pinnedSessionIds).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Remove Fix checkout spinner from Focus" }));
    // The workspace is home: closing the last pane leaves it empty, not elsewhere.
    expect(useStore.getState().viewMode).toBe("focus");
    expect(useStore.getState().focusedSessionIds).toEqual([]);
    expect(useStore.getState().sessions.size).toBe(2);
  });
  it("opens the Add to Focus list from the sidebar", () => {
    render(<SessionListPanel />);
    fireEvent.click(within(screen.getByRole("complementary")).getByRole("button", { name: /^Add to Focus/ }));
    expect(useStore.getState().focusPickerOpen).toBe(true);
  });
  it("toggles with Command B and sends deletion through the existing review dialog", () => {
    render(<SessionListPanel />); fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(screen.queryByRole("complementary")).toBeNull();
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    options("Fix checkout spinner"); fireEvent.click(screen.getByRole("menuitem", { name: "Delete chat…" }));
    expect(useStore.getState().deleteSelection).toEqual(["a"]); expect(fetch).not.toHaveBeenCalled();
  });
});

it("remembers a collapsed Focus sidebar and keeps IDs out of its rows", () => {
  useStore.setState({ viewMode:"focus", focusedSessionIds:["a"] });
  const first = render(<SessionListPanel />);
  fireEvent.click(screen.getByRole("button", { name:"Hide chats" }));
  first.unmount(); render(<SessionListPanel />);
  expect(screen.queryByRole("complementary")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name:"Show chats" }));
  fireEvent.doubleClick(screen.getByRole("button", { name:"Fix checkout spinner Ready" }));
  expect((screen.getByRole("textbox", { name:"Chat title" }) as HTMLInputElement).value).toBe("Fix checkout spinner");
});

it("copies the stable chat ID only when asked", async () => {
  const copy=vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator,"clipboard",{configurable:true,value:{writeText:copy}});
  render(<SessionListPanel />);
  expect(copy).not.toHaveBeenCalled();
  options("Review launch video");
  fireEvent.click(screen.getByRole("menuitem",{name:"Copy chat ID"}));
  await waitFor(()=>expect(screen.getByRole("status").textContent).toBe("Chat ID copied"));
  expect(copy).toHaveBeenCalledWith("b");
});

it("collapses and reopens the sidebar; the rail holds only places, with search in the list", () => {
  localStorage.setItem("pane-focus-sidebar", "closed");
  useStore.setState({ viewMode: "focus", selectedNodeId: "a", focusedSessionIds: ["a"] });
  render(<SessionListPanel />);
  expect(screen.queryByRole("textbox", { name: "Search chats" })).toBeNull();
  const rail = screen.getByRole("navigation", { name: "Workspace navigation" });
  // Nothing the chat list already offers is repeated on the rail, and
  // arranging panes only appears once there are two of them.
  expect(within(rail).getAllByRole("button").map(button => button.getAttribute("aria-label"))).toEqual(["Show chats", "Canvas", "Timeline", "Work log", "Web preview", "Code editor", "Model training", "People & shared sessions"]);
  expect(rail.querySelector(".workspace-rail-bottom .workspace-rail-brand")).toBeTruthy();
  // With the chats hidden the rail tucks away too, behind a strip at the left edge.
  expect(rail.getAttribute("data-tucked")).toBe("true");
  expect(document.querySelector(".workspace-rail-edge + .workspace-rail")).toBe(rail);
  fireEvent.click(within(rail).getByRole("button", { name: "Show chats" }));
  expect(screen.getByRole("textbox", { name: "Search chats" })).toBeTruthy();
  expect(rail.hasAttribute("data-tucked")).toBe(false);
  expect(document.querySelector(".workspace-rail-edge")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
  expect(screen.queryByRole("complementary", { name: "Chats" })).toBeNull();
  expect(document.activeElement).toBe(within(rail).getByRole("button", { name: "Show chats" }));
  expect(useStore.getState().focusedSessionIds).toEqual(["a"]);
  expect(useStore.getState().selectedNodeId).toBe("a");
  act(() => useStore.setState({ focusedSessionIds: ["a", "b"] }));
  expect(within(rail).getByRole("button", { name: "Arrange chats" })).toBeTruthy();
});

it("opens Canvas beside the open chats from the rail, and closes it again", () => {
  useStore.setState({ viewMode: "focus", selectedNodeId: "a", focusedSessionIds: ["a", "b"], canvasPanelOpen: false, sidePanelTab: "timeline" });
  render(<SessionListPanel />);
  const rail = screen.getByRole("navigation", { name: "Workspace navigation" });
  fireEvent.click(within(rail).getByRole("button", { name: "Canvas", exact: true }));
  // The canvas is a side panel now: the panes underneath stay as they were.
  expect(useStore.getState().viewMode).toBe("focus");
  expect(useStore.getState().canvasPanelOpen).toBe(true);
  expect(useStore.getState().sidePanelTab).toBe("canvas");
  expect(useStore.getState().focusedSessionIds).toEqual(["a", "b"]);
  expect(within(rail).getByRole("button", { name: "Canvas", exact: true }).getAttribute("aria-current")).toBe("page");
  fireEvent.click(within(rail).getByRole("button", { name: "Timeline" }));
  expect(useStore.getState().sidePanelTab).toBe("timeline");
  expect(within(rail).getByRole("button", { name: "Canvas", exact: true }).getAttribute("aria-current")).toBeNull();
  fireEvent.click(within(rail).getByRole("button", { name: "Timeline" }));
  expect(useStore.getState().canvasPanelOpen).toBe(false);
  expect(useStore.getState().focusedSessionIds).toEqual(["a", "b"]);
  fireEvent.click(within(rail).getByRole("button", { name: "Hide chats" }));
  expect(screen.queryByRole("complementary", { name: "Chats" })).toBeNull();
  expect(screen.getByRole("navigation", { name: "Workspace navigation" })).toBe(rail);
});
