// Workspace-first shell: panes are home, the canvas and the recorded timeline
// share one side panel, and the chat list says what needs a person first.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SessionListPanel, shortAge } from "../src/components/SessionListPanel";
import { SidePanel } from "../src/components/SidePanel";
import { formatDuration, timelineRows, type TimelineEvent } from "../src/components/SessionTimeline";
import { useMultiplayerUI } from "../src/components/MultiplayerCanvas";
import { useStore, type AgentSession } from "../src/stores/useStore";

const chat = (id: string, name: string, at: number, status: AgentSession["status"] = "idle", extra: Partial<AgentSession> = {}): AgentSession =>
  ({ id, sessionId: `session-${id}`, agentId: "codex", agentName: "Codex", command: "codex", color: "#999", createdAt: "2026-12-01", lastActivityAt: at, cwd: "/projects/probe", status, customName: name, ...extra });
const now = Date.now();
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  useStore.setState({
    sessions: new Map([
      ["idle", chat("idle", "Plan the release", now - 3 * 3600_000)],
      ["busy", chat("busy", "Fix the spinner", now - 60_000, "running", { currentTool: "Edit" })],
      ["ask", chat("ask", "Check model settings", now - 120_000, "waiting_input")],
      ["done", chat("done", "Write the tests", now - 300_000)],
    ]),
    nodes: [], viewMode: "focus", sidebarOpen: false, sessionListOpen: true, selectedNodeId: null, focusedSessionIds: [], pinnedSessionIds: [],
    sessionListGrouping: "status", collapsedSessionGroups: [], sessionReadAt: {}, statusFilter: "all", deleteSelection: [], canvasPanelOpen: false, sidePanelTab: "canvas", canvasPanelWide: true,
    agentActivityEvents: [{ id: "e1", nodeId: "done", sessionId: "session-done", title: "Write the tests", body: "done", status: "idle", color: "#fff", createdAt: now - 1000 }],
  });
  useMultiplayerUI.setState({ shareTarget: null, sendSource: null, open: false });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("chat list grouped by status", () => {
  it("puts what needs a person first, then work in flight, then unread results, then history", () => {
    render(<SessionListPanel />);
    const regions = screen.getAllByRole("region").map(region => region.getAttribute("aria-label"));
    expect(regions).toEqual(["Needs you", "Working", "Done", "Recents"]);
    const titles = (name: string) => within(screen.getByRole("region", { name })).getAllByRole("button").filter(button => button.className === "chat-list-row").map(button => button.querySelector(".chat-list-title")?.textContent);
    expect(titles("Needs you")).toEqual(["Check model settings"]);
    expect(titles("Working")).toEqual(["Fix the spinner"]);
    expect(titles("Done")).toEqual(["Write the tests"]);
    expect(titles("Recents")).toEqual(["Plan the release"]);
    // The second line carries the project and what is happening.
    const working = within(screen.getByRole("region", { name: "Working" }));
    expect(working.getByText("probe")).toBeTruthy();
    expect(working.getByText("Using Edit")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Needs you" })).getByText("Waiting for you")).toBeTruthy();
  });
  it("moves a finished chat to history once it is opened, and keeps pins on top", () => {
    render(<SessionListPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Write the tests Ready" }));
    expect(screen.queryByRole("region", { name: "Done" })).toBeNull();
    expect(useStore.getState().focusedSessionIds).toEqual(["done"]);
    act(() => useStore.getState().togglePinnedSession("ask"));
    expect(screen.getAllByRole("region").map(region => region.getAttribute("aria-label"))[0]).toBe("Pinned");
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  });
  it("offers sharing and adding to a shared chat from a row's menu", () => {
    render(<SessionListPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Options for Plan the release" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Share with a teammate…" }));
    expect(useMultiplayerUI.getState().shareTarget).toEqual({ id: "session-idle", name: "Plan the release", local: true });
    fireEvent.click(screen.getByRole("button", { name: "Options for Plan the release" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Add to a shared chat…" }));
    expect(useMultiplayerUI.getState().sendSource).toEqual({ id: "session-idle", name: "Plan the release" });
    expect(useMultiplayerUI.getState().shareTarget).toBeNull();
  });
  it("writes short ages", () => {
    expect([shortAge(now - 5_000, now), shortAge(now - 6 * 60_000, now), shortAge(now - 2 * 3600_000, now), shortAge(now - 3 * 86_400_000, now), shortAge(0, now)]).toEqual(["now", "6m", "2h", "3d", ""]);
  });
});

describe("side panel", () => {
  it("floats over the workspace, switches between canvas and timeline, and closes without touching panes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ events: [] }) })));
    useStore.setState({ focusedSessionIds: ["idle", "busy"] });
    render(<SidePanel><div>canvas map</div></SidePanel>);
    expect(screen.queryByRole("complementary")).toBeNull();
    act(() => useStore.getState().openSidePanel("canvas"));
    // The canvas opens across the workspace; it can be shrunk to a strip and
    // that choice is kept. The timeline is always a strip.
    expect(screen.getByRole("complementary", { name: "Canvas" }).getAttribute("data-wide")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Shrink to the side" }));
    expect(screen.getByRole("complementary", { name: "Canvas" }).getAttribute("data-wide")).toBe("false");
    expect(JSON.parse(localStorage.getItem("openui-desktop-ui-state")!).canvasPanelWide).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Expand canvas" }));
    expect(screen.getByRole("complementary", { name: "Canvas" })).toBeTruthy();
    expect(screen.getByText("canvas map")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Timeline" }));
    expect(screen.getByRole("complementary", { name: "Timeline" }).getAttribute("data-wide")).toBe("false");
    expect(screen.queryByRole("button", { name: "Shrink to the side" })).toBeNull();
    expect(screen.queryByText("canvas map")).toBeNull();
    expect(await screen.findByText(/Nothing recorded yet/)).toBeTruthy();
    // A full view owns the window; the panel returns with the workspace.
    act(() => useStore.getState().setViewMode("diff"));
    expect(screen.queryByRole("complementary")).toBeNull();
    act(() => useStore.getState().setViewMode("focus"));
    fireEvent.click(screen.getByRole("button", { name: "Close side panel" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(useStore.getState().focusedSessionIds).toEqual(["idle", "busy"]);
    expect(JSON.parse(localStorage.getItem("openui-desktop-ui-state")!).sidePanelTab).toBe("timeline");
  });
  it("resizes from the keyboard within its limits and leaves Escape to a text field", () => {
    useStore.setState({ canvasPanelOpen: true, canvasPanelWidth: 460, canvasPanelWide: false });
    render(<><input aria-label="draft" /><SidePanel><div>canvas map</div></SidePanel></>);
    const handle = screen.getByRole("separator", { name: "Resize side panel" });
    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(useStore.getState().canvasPanelWidth).toBe(492);
    for (let index = 0; index < 40; index++) fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(useStore.getState().canvasPanelWidth).toBe(320);
    const draft = screen.getByLabelText("draft");
    draft.focus();
    fireEvent.keyDown(draft, { key: "Escape" });
    expect(useStore.getState().canvasPanelOpen).toBe(true);
    handle.focus();
    fireEvent.keyDown(handle, { key: "Escape" });
    expect(useStore.getState().canvasPanelOpen).toBe(false);
  });
});

describe("timeline rows", () => {
  const event = (index: number, sessionId: string, type: TimelineEvent["type"], extra: Partial<TimelineEvent> = {}): TimelineEvent => ({ id: `e${index}`, at: 1000 - index, sessionId, type, ...extra });
  it("folds a run of tools into one row and reports how each turn ended", () => {
    const rows = timelineRows([
      event(1, "a", "turn", { durationMs: 95_000, outcome: "needs_input" }),
      event(2, "a", "status", { status: "waiting_input", previous: "running" }),
      event(3, "a", "tool", { tool: "Edit" }),
      event(4, "a", "tool", { tool: "Bash" }),
      event(5, "a", "tool", { tool: "Edit" }),
      event(6, "a", "status", { status: "running", previous: "idle" }),
      event(7, "a", "prompt", { text: "Fix the spinner", source: "chat" }),
      event(8, "b", "turn", { durationMs: 4_000, outcome: "finished" }),
      event(9, "b", "tool", { tool: "Read" }),
      event(10, "b", "prompt", { text: "/review", source: "command" }),
      event(11, "b", "status", { status: "waiting_input", previous: "idle" }),
      event(12, "b", "created"),
    ]);
    expect(rows.map(row => [row.sessionId, row.title, row.detail])).toEqual([
      ["a", "Needs you after 1m 35s", undefined],
      ["a", "Used 3 tools", "Edit, Bash"],
      ["a", "Asked", "Fix the spinner"],
      ["b", "Finished in 4s", undefined],
      ["b", "Used Read", undefined],
      ["b", "Ran a command", "/review"],
      ["b", "Needs you", undefined],
      ["b", "Started", undefined],
    ]);
    expect(rows[0].tone).toBe("attention");
    expect(rows[3].tone).toBe("done");
  });
  it("formats durations", () => {
    expect([formatDuration(900), formatDuration(59_400), formatDuration(61_000), formatDuration(3_720_000)]).toEqual(["1s", "59s", "1m 1s", "1h 2m"]);
  });
});
