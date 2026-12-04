import { AgentActivityCenter } from "../src/components/AgentActivityCenter";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useStore, type AgentSession } from "../src/stores/useStore";
import { useDesktopNotifications } from "../src/hooks/useDesktopNotifications";
import { deleteSessions, undoDeletedSessions } from "../src/utils/deleteSessions";
import { FocusMode } from "../src/components/FocusMode";
import { BrowserView, normalizeUrl } from "../src/components/BrowserView";
import { DeleteSessionsDialog } from "../src/components/DeleteSessionsDialog";
import { SessionListPanel } from "../src/components/SessionListPanel";
import { focusGrid } from "../src/utils/focusLayout";

vi.mock("../src/components/Terminal", () => ({ Terminal: ({ sessionId }: { sessionId: string }) => <div>Terminal {sessionId}</div>, destroyCachedTerminal: vi.fn() }));
vi.mock("../src/components/ResearchView", () => ({ ResearchView: () => null }));
vi.mock("../src/components/InPaneMarkdown", () => ({ InPaneMarkdown: () => null }));
vi.mock("../src/components/SessionChat", () => ({ SessionChat: ({ sessionId }: { sessionId: string }) => <input aria-label={`Chat ${sessionId}`} defaultValue="" /> }));
function session(id: string, status: AgentSession["status"] = "idle"): AgentSession { return { id, sessionId: id, agentId: "codex", agentName: "Codex", customName: `Chat ${id}`, status, cwd: "/test", command: "codex", color: "#fff", createdAt: "2026-09-06" }; }
const response = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
const finished = () => response({ state: "ready", messages: [{ role: "assistant", text: "Done" }], working: false });
async function flush() { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }

beforeEach(() => {
  localStorage.removeItem("pane-focus-sidebar");
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(finished()));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })));
  Element.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  useStore.setState({ sessions: new Map(), nodes: [], focusedSessionIds: [], workspaceViews: {}, focusLayout: "columns", selectedNodeId: null, completionNotifications: true, agentActivityEvents: [], viewMode: "canvas", deleteSelection: [], deleteToast: null, browserPanelOpen: false, activityCenterOpen: false, addAgentModalOpen: false, newSessionModalOpen: false, commandPaletteOpen: false, sessionListOpen: true, pinnedSessionIds: [], sessionReadAt: {}, sessionListGrouping: "recent", collapsedSessionGroups: [], statusFilter: "all" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); delete window.electronAPI; });

describe("done-only notifications", () => {
  it("stays quiet on startup, tools, waiting, errors and reconnects; rings once after a finished turn", async () => {
    act(() => useStore.setState({ sessions: new Map([["a", session("a")]]) }));
    renderHook(useDesktopNotifications);
    await act(async () => vi.advanceTimersByTime(2000));
    expect(useStore.getState().agentActivityEvents).toHaveLength(0);
    for (const status of ["running", "tool_calling", "waiting_input"] as const) act(() => useStore.getState().updateSession("a", { status }));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(useStore.getState().agentActivityEvents).toHaveLength(0);
    act(() => useStore.getState().updateSession("a", { status: "idle" }));
    await act(async () => vi.advanceTimersByTime(1600)); await flush();
    expect(useStore.getState().agentActivityEvents).toHaveLength(1);
    for (const status of ["idle", "disconnected", "idle", "error", "idle"] as const) act(() => useStore.getState().updateSession("a", { status }));
    await act(async () => vi.advanceTimersByTime(2000));
    expect(useStore.getState().agentActivityEvents).toHaveLength(1);
  });
  it("does not call a still-running transcript done and respects Off", async () => {
    useStore.setState({ sessions: new Map([["a", session("a", "running")]]) });
    renderHook(useDesktopNotifications);
    vi.mocked(fetch).mockResolvedValue(response({ state: "ready", working: true, messages: [{ role: "assistant" }] }));
    act(() => useStore.getState().updateSession("a", { status: "idle" }));
    await act(async () => vi.advanceTimersByTime(1600)); await flush();
    expect(useStore.getState().agentActivityEvents).toHaveLength(0);
    act(() => useStore.getState().setCompletionNotifications(false));
    act(() => useStore.getState().updateSession("a", { status: "running" }));
    act(() => useStore.getState().updateSession("a", { status: "idle" }));
    vi.mocked(fetch).mockResolvedValue(finished());
    await act(async () => vi.advanceTimersByTime(3000));
    expect(useStore.getState().agentActivityEvents).toHaveLength(0);
  });
});

describe("open chats together", () => {
  it("fits four and five chats in balanced rows, and adapts to a narrow workspace", () => {
    expect(focusGrid(4, 1400)).toEqual({ rows: 2, spans: [3, 3, 3, 3] });
    expect(focusGrid(5, 1400)).toEqual({ rows: 2, spans: [2, 2, 2, 3, 3] });
    expect(focusGrid(5, 800)).toEqual({ rows: 3, spans: [3, 3, 3, 3, 6] });
    expect(focusGrid(5, 350)).toEqual({ rows: 5, spans: [6, 6, 6, 6, 6] });
  });
  it("adds a fifth chat from the rail and keeps all drafts through layout changes", () => {
    useStore.setState({ sessions: new Map(["a", "b", "c", "d", "e"].map(id => [id, session(id)])) });
    useStore.getState().openSessionsInFocus(["a", "b", "c", "d"]);
    render(<><SessionListPanel /><FocusMode /></>);
    fireEvent.change(screen.getByRole("textbox", { name: "Chat a" }), { target: { value: "Unsent draft" } });
    fireEvent.click(screen.getByRole("button", { name: "Arrange chats" }));
    fireEvent.click(screen.getByRole("button", { name: "Choose several chats" }));
    expect(screen.getByText("4 selected")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete selected" })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Chat e" }));
    fireEvent.click(screen.getByRole("button", { name: "Open together" }));
    expect(useStore.getState().focusedSessionIds).toEqual(["a", "b", "c", "d", "e"]);
    expect(screen.getAllByRole("region", { name: /focus pane$/ })).toHaveLength(5);
    for (const name of ["Chat columns", "Chat rows", "Tile chats"]) {
      fireEvent.click(screen.getByRole("button", { name: "Arrange chats" }));
      fireEvent.click(screen.getByRole("button", { name }));
      expect((screen.getByRole("textbox", { name: "Chat a" }) as HTMLInputElement).value).toBe("Unsent draft");
      expect(screen.getAllByRole("region", { name: /focus pane$/ })).toHaveLength(5);
    }
  });
  it("opens pinned chats on returning to Focus, while closing or unpinning keeps chat data", () => {
    useStore.setState({ sessions: new Map([["a", session("a")], ["b", session("b")]]) });
    const store = useStore.getState();
    store.togglePinnedSession("b");
    store.openSessionInFocus("a");
    store.removeFocusedSession("b");
    expect(useStore.getState().pinnedSessionIds).toEqual(["b"]);
    // "canvas" is the old name for home and no longer leaves the workspace.
    store.setViewMode("canvas");
    expect(useStore.getState().viewMode).toBe("focus");
    expect(useStore.getState().focusedSessionIds).toEqual(["a"]);
    store.setViewMode("research");
    store.setViewMode("focus");
    expect(useStore.getState().focusedSessionIds).toEqual(["a", "b"]);
    store.togglePinnedSession("b");
    expect(useStore.getState().focusedSessionIds).toEqual(["a", "b"]);
    expect(useStore.getState().sessions.size).toBe(2);
  });
  it("keeps one set of chat controls without the title badge or appearance palette", () => {
    useStore.setState({ sessions: new Map([["a", session("a")]]) });
    useStore.getState().openSessionsInFocus(["a"]);
    render(<FocusMode />);
    expect(screen.getByRole("button", { name: "Chat a: Terminal", exact: true }).closest("details")?.open).toBe(false);
    fireEvent.click(screen.getByLabelText("Chat a: View options"));
    expect(screen.getAllByRole("button", { name: "Chat a: Terminal", exact: true })).toHaveLength(1);
    expect(document.querySelector(".focus-toolbar")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Chat layout" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch chats" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Appearance" })).toBeNull();
  });

  it("keeps Chats open after a focus-mode click and pointer movement, then opens the chosen chat", async () => {
    useStore.setState({ sessions: new Map([["a", session("a")], ["b", session("b")]]) });
    useStore.getState().openSessionsInFocus(["a"]);
    render(<><SessionListPanel /><FocusMode /></>);
    const toggle = screen.getByRole("button", { name: "Hide chats", exact: true });
    fireEvent.focus(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const panel = screen.getByRole("complementary", { name: "Chats" });
    fireEvent.pointerLeave(toggle);
    fireEvent.pointerLeave(panel);
    await act(async () => vi.advanceTimersByTime(1000));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Chat b Ready" }));
    expect(useStore.getState().selectedNodeId).toBe("b");
    expect(useStore.getState().focusedSessionIds).toEqual(["a", "b"]);
    expect(screen.getByRole("textbox", { name: "Chat b" })).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens stopped chat history in focus even when the canvas was filtered to running sessions", () => {
    useStore.setState({ sessions: new Map([["a", session("a", "disconnected")], ["b", session("b", "disconnected")]]), statusFilter: "running" });
    useStore.getState().openSessionsInFocus(["a"]);
    render(<><SessionListPanel /><FocusMode /></>);
    expect(screen.queryByText("No online sessions")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Chat b Offline" }));
    expect(useStore.getState().selectedNodeId).toBe("b");
    expect(screen.getByRole("textbox", { name: "Chat b" })).toBeTruthy();
  });

  it("toggles Chats and dismisses with Escape while desktop chat clicks keep the rail open", () => {
    useStore.setState({ sessions: new Map([["a", session("a")]]) });
    useStore.getState().openSessionsInFocus(["a"]);
    render(<SessionListPanel />);
    const toggle = screen.getByRole("button", { name: "Hide chats", exact: true });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    expect(useStore.getState().viewMode).toBe("focus");
    fireEvent.click(toggle);
    fireEvent.pointerDown(document.body);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens every selected chat once, including more than 16; adding one preserves the others", () => {
    useStore.setState({ sessions: new Map(Array.from({ length: 20 }, (_, i) => [String(i), session(String(i))])) });
    useStore.getState().openSessionsInFocus([...useStore.getState().sessions.keys(), "0", "missing"]);
    expect(useStore.getState().focusedSessionIds).toHaveLength(20);
    useStore.getState().openSessionInFocus("0");
    expect(useStore.getState().focusedSessionIds).toHaveLength(20);
  });
  it("changes one pane to Terminal while keeping both chats and their drafts mounted", () => {
    useStore.setState({ sessions: new Map([["a", session("a")], ["b", session("b")]]) });
    useStore.getState().openSessionsInFocus(["a", "b"]);
    render(<><SessionListPanel /><FocusMode /></>);
    fireEvent.change(screen.getByRole("textbox", { name: "Chat a" }), { target: { value: "Keep my draft" } });
    fireEvent.click(screen.getByLabelText("Chat a: View options"));
    fireEvent.click(screen.getByRole("button", { name: "Chat a: Terminal" }));
    expect(screen.getByText("Terminal a")).toBeTruthy();
    expect(screen.queryByText("Terminal b")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Chat b" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Chat a: View options"));
    fireEvent.click(screen.getByRole("button", { name: "Chat a: Chat" }));
    expect((screen.getByRole("textbox", { name: "Chat a" }) as HTMLInputElement).value).toBe("Keep my draft");
    fireEvent.click(screen.getByRole("button", { name: "Arrange chats" }));
    fireEvent.click(screen.getByRole("button", { name: "Tile chats" }));
    expect(useStore.getState().focusLayout).toBe("grid");
  });
  it("selects all rows and opens them together from the list", () => {
    useStore.setState({ sessions: new Map([["a", session("a")], ["b", session("b", "disconnected")]]) });
    render(<SessionListPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Chat list options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Select chats" }));
    fireEvent.click(screen.getByRole("button", { name: "Select all", exact: true }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open together" }));
    expect(useStore.getState().focusedSessionIds.sort()).toEqual(["a", "b"]);
  });
});

describe("batch delete and undo", () => {
  it("leaves failed deletes in place and restores successful ones without a reload", async () => {
    useStore.setState({ sessions: new Map([["a", session("a")], ["b", session("b")]]), nodes: [{ id: "a", position: { x: 0, y: 0 }, data: {} }, { id: "b", position: { x: 1, y: 1 }, data: {} }], focusedSessionIds: ["a", "b"] });
    vi.mocked(fetch).mockImplementation(async (url) => response({ expiresAt: Date.now() + 10_000 }, !String(url).includes("/b/")));
    expect(await deleteSessions(["a", "b"])).toEqual(["b"]);
    expect(useStore.getState().sessions.has("a")).toBe(false);
    expect(useStore.getState().sessions.has("b")).toBe(true);
    const items = useStore.getState().deleteToast!.items!;
    expect(await undoDeletedSessions(items)).toEqual([]);
    expect(useStore.getState().sessions.has("a")).toBe(true);
    expect(useStore.getState().nodes.map((node) => node.id).sort()).toEqual(["a", "b"]);
    expect(useStore.getState().focusedSessionIds.sort()).toEqual(["a", "b"]);
  });
  it("requires the review button before deleting, and Keep chats cancels", () => {
    useStore.setState({ sessions: new Map([["a", session("a", "running")]]), deleteSelection: ["a"] });
    render(<DeleteSessionsDialog />);
    expect(screen.getByRole("dialog").textContent).toContain("still working");
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Keep chats" }));
    expect(useStore.getState().deleteSelection).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("browser recovery", () => {
  it("does not replay an old page event over an agent navigation and reopens the current page", async () => {
    const listeners = new Map<string, (...args: any[]) => void>();
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI = { isElectron: true, invoke, on: (name: string, fn: (...args: any[]) => void) => listeners.set(name, fn), removeAllListeners: (name: string) => listeners.delete(name) } as any;
    useStore.setState({ browserPanelOpen: false, browserUrl: "https://old.example/" });
    render(<BrowserView />); await flush();
    act(() => listeners.get("browser:agent-open")?.("https://new.example/")); await flush();
    expect(invoke).toHaveBeenCalledWith("browser:open", "https://new.example/");
    invoke.mockClear();
    act(() => listeners.get("browser:state")?.({ url: "https://old.example/", error: "ERR_CONNECTION_REFUSED", loading: false })); await flush();
    expect(invoke).not.toHaveBeenCalledWith("browser:open", "https://old.example/");
    expect(invoke).not.toHaveBeenCalledWith("browser:hide");
    act(() => listeners.get("browser:state")?.({ url: "https://new.example/redirected", title: "New page", loading: false })); await flush();
    expect((screen.getByRole("combobox", { name: "Web address" }) as HTMLInputElement).value).toBe("https://new.example/redirected");
    expect(invoke).not.toHaveBeenCalledWith("browser:open", "https://new.example/redirected");
    act(() => useStore.getState().setBrowserPanelOpen(false)); await flush();
    act(() => useStore.getState().setBrowserPanelOpen(true)); await flush();
    expect(invoke).toHaveBeenLastCalledWith("browser:open", "https://new.example/redirected");
  });
  it("normalizes local previews and rejects unsafe addresses", () => {
    expect(normalizeUrl("localhost:3000/path?q=1")).toBe("http://localhost:3000/path?q=1");
    expect(normalizeUrl("[::1]:3000")).toBe("http://[::1]:3000/");
    expect(normalizeUrl("example.com")).toBe("https://example.com/");
    for (const url of ["javascript:alert(1)", "file:///etc/passwd", "https://user:pass@example.com", "data:text/html,test"]) expect(normalizeUrl(url)).toBe("");
  });
  it("shows native load failures with a retry and preserves an address being typed", async () => {
    const listeners = new Map<string, (...args: any[]) => void>();
    const invoke = vi.fn().mockResolvedValue({ ok: true });
    window.electronAPI = { isElectron: true, invoke, on: (name: string, fn: (...args: any[]) => void) => listeners.set(name, fn), removeAllListeners: vi.fn() } as any;
    useStore.setState({ browserPanelOpen: true, browserUrl: "http://localhost:3000/" });
    render(<BrowserView />); await flush();
    const input = screen.getByRole("combobox", { name: "Web address" });
    fireEvent.focus(input); fireEvent.change(input, { target: { value: "localhost:4321" } });
    act(() => listeners.get("browser:state")?.({ url: "http://localhost:3000/", title: "", error: "ERR_CONNECTION_REFUSED", loading: false }));
    expect((input as HTMLInputElement).value).toBe("localhost:4321");
    expect(screen.getByRole("alert").textContent).toContain("ERR_CONNECTION_REFUSED");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(invoke).toHaveBeenCalledWith("browser:reload");
    act(() => useStore.getState().requestDeleteSessions(["a"]));
    expect(invoke).toHaveBeenCalledWith("browser:hide");
  });
});

 it("exposes Done only and Off in the notification panel", () => {
  useStore.setState({ activityCenterOpen: true });
  render(<AgentActivityCenter />);
  const toggle = screen.getByRole("switch", { name: "Notify when done" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(useStore.getState().completionNotifications).toBe(false);
  expect(toggle.textContent).toBe("Off");
});
