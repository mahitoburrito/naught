import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { canvasNodesForArea, multiplayerNodes, useMultiplayerUI, type MultiplayerCanvasSession } from "../src/components/MultiplayerCanvas";
import { useStore } from "../src/stores/useStore";
import Multiplayer from "../src/Multiplayer";

vi.mock("@xterm/xterm", () => ({ Terminal: class { options = {}; parser = { registerOscHandler: () => ({ dispose() {} }) }; loadAddon() {} open() {} onData() { return { dispose() {} }; } dispose() {} } }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
const privateSession = (id = "private"): MultiplayerCanvasSession => ({ id, name: "My notes", agent: "codex", ownerId: "ash", ownerName: "Ash", permission: "owner", sharedWith: {}, area: "private" });

describe("separate canvas views", () => {
  it("keeps private and local cards out of Shared until an explicit grant, then returns a revoked card to private", () => {
    const local = { id: "local", type: "agent", position: { x: 45, y: 83 }, data: { label: "Existing card" } };
    const before = JSON.stringify(local);
    const mine = privateSession();
    const first = multiplayerNodes([mine], [local]);
    expect(first.find(node => node.id === mine.id)?.parentId).toBeUndefined();
    const shared = { ...mine, area: "shared" as const, sharedWith: { mahit: "view" } };
    const sent = multiplayerNodes([shared], [local, ...first]);
    expect(sent.some(node => node.type === "multiplayerArea")).toBe(false);
    expect(sent.find(node => node.id === mine.id)?.parentId).toBeUndefined();
    const visible = (nodes: any[], area: "private" | "shared") => canvasNodesForArea(nodes, area).filter(node => !node.hidden).map(node => node.id);
    expect(visible([local, ...sent], "private")).toEqual([local.id]);
    expect(visible([local, ...sent], "shared")).toEqual([mine.id]);
    expect(visible([local, ...sent], "private")).toEqual([local.id]);
    const revoked = multiplayerNodes([mine], [local, ...sent]);
    expect(revoked.find(node => node.id === mine.id)?.parentId).toBeUndefined();
    expect(visible([local, ...revoked], "shared")).toEqual([]);
    expect(visible([local, ...revoked], "private")).toEqual([local.id, mine.id]);
    expect(JSON.stringify(local)).toBe(before);
  });
  it("does not reuse private coordinates in Shared and does not change access when cards move", () => {
    const session = { ...privateSession(), area: "shared" as const, sharedWith: { mahit: "view" } };
    const migrated = multiplayerNodes([session], [], { private: { x: 40000, y: 50000 } }, { private: "private" });
    expect(migrated.find(node => node.id === session.id)?.position).toEqual({ x: 100, y: 100 });
    const moved = migrated.map(node => node.id === session.id ? { ...node, position: { x: 200, y: 200 } } : node);
    const refreshed = multiplayerNodes([session], moved);
    expect(refreshed.find(node => node.id === session.id)?.position).toEqual({ x: 200, y: 200 });
    expect(refreshed.find(node => node.id === session.id)?.data.session.sharedWith).toEqual({ mahit: "view" });
  });
});

beforeEach(() => {
  history.replaceState(null, "", location.pathname);
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("WebSocket", class { static OPEN = 1; close() {} });
  useStore.setState({ nodes: [], sessions: new Map(), viewMode: "canvas" });
  useMultiplayerUI.setState({ open: false, inboxOpen: false, activeId: null, shareTarget: null, name: null, unread: 0, area: "private" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); delete (window as any).electronAPI; });
async function flush() { await act(async () => { for (let n = 0; n < 10; n++) await Promise.resolve(); }); }

it("a recipient can Run here from the same chat; local sign-in state never changes another account's pane", async () => {
  const me = { user: { id: "mahit", name: "Mahit", username: "mahit", role: "member" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
  const sent = { ...privateSession("sent"), permission: "view" as const, area: "shared", hostName: "Ash" };
  const listeners = new Map<string, (value: any) => void>();
  const invoke = vi.fn().mockResolvedValue(null);
  (window as any).electronAPI = { isElectron: true, invoke, on: (channel: string, callback: any) => listeners.set(channel, callback), removeAllListeners: (channel: string) => listeners.delete(channel) };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => ({ ok: true, json: async () => path.endsWith("/me") ? me : path.endsWith("/sessions") ? [sent] : path.endsWith("/members") ? [me.user] : path.endsWith("/notifications") || path.endsWith("/items") ? [] : path.endsWith("/messages") ? { state: "ready", messages: [{ id: "original", role: "user", text: "Our original idea" }], working: false } : {} })));
  render(<Multiplayer embedded />); await flush();
  act(() => useMultiplayerUI.getState().select("sent")); await flush();
  expect(screen.getByRole("textbox", { name: "Message Codex" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Session options" }));
  expect(screen.queryByRole("menuitem", { name: "Agent setup" })).toBeNull();
  fireEvent.click(screen.getByRole("menuitem", { name: "Run here" })); await flush();
  expect(invoke).toHaveBeenCalledWith("runner:run-here", { sessionId: "sent", accountId: "mahit" });
  act(() => listeners.get("runner:state")!({ sessionId: "sent", accountId: "ash", phase: "sign-in", message: "Another account's code", userCode: "WRONG-CODE" }));
  expect(screen.queryByText("WRONG-CODE")).toBeNull();
  act(() => listeners.get("runner:state")!({ sessionId: "sent", accountId: "mahit", phase: "sign-in", message: "Sign into Codex for this local chat.", userCode: "ABCD-EFGH" }));
  expect(screen.getByText("ABCD-EFGH")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Sign in", exact: true }));
  expect(invoke).toHaveBeenCalledWith("runner:open-sign-in", { sessionId: "sent", accountId: "mahit" });
  act(() => listeners.get("runner:state")!({ sessionId: "sent", accountId: "mahit", phase: "ready", message: "This chat now runs on this computer." })); await flush();
  expect(screen.queryByText("ABCD-EFGH")).toBeNull();
  expect(screen.getByText("Our original idea")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Message Codex" })).toBeTruthy();
});

it("shows a saved handoff alert, opens that shared session, and drops it when access ends", async () => {
  const sent = { ...privateSession("sent"), name: "Fix login", ownerId: "mahit", ownerName: "Mahit", permission: "view" as const, area: "shared" as const, handoff: "Review the button" };
  let visible = [sent];
  let inbox = [{ id: "notification", sessionId: "sent", sessionName: "Fix login", senderName: "Mahit", kind: "shared", message: "Review the button", createdAt: 1, readAt: undefined as number | undefined, area: "shared" }];
  const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14, instructions: "", model: "" }, publicOrigin: "", layout: {} };
  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    let body: unknown = {};
    if (path.endsWith("/status")) body = { needsSetup: false };
    if (path.endsWith("/me")) body = me;
    if (path.endsWith("/sessions")) body = visible;
    if (path.endsWith("/items")) body = [];
    if (path.endsWith("/members")) body = [me.user];
    if (path.endsWith("/messages")) body = { state: "ready", messages: [{ id: "m1", role: "user", text: "Review the button" }], working: false };
    if (path.endsWith("/health")) body = { ready: true };
    if (path.endsWith("/notifications")) body = inbox;
    if (path.endsWith("/notifications/notification") && options?.method === "PATCH") inbox = inbox.map(item => ({ ...item, readAt: 2 }));
    return { ok: true, json: async () => structuredClone(body) };
  }));
  render(<Multiplayer embedded />); await flush();
  expect(screen.getByText("Mahit sent you a session")).toBeTruthy();
  expect(useMultiplayerUI.getState().unread).toBe(1);
  expect(useMultiplayerUI.getState().area).toBe("private", "alerts do not move the canvas by themselves");
  fireEvent.click(screen.getByRole("button", { name: "Open", exact: true })); await flush();
  expect(useMultiplayerUI.getState().area).toBe("shared");
  expect(useMultiplayerUI.getState().activeId).toBe("sent");
  expect(screen.getByText("Review the button")).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Message Codex" })).toBeTruthy();
  expect(screen.queryByText("Take control")).toBeNull();
  expect(useMultiplayerUI.getState().unread).toBe(0);
  visible = []; inbox = [];
  await act(async () => vi.advanceTimersByTime(2500)); await flush();
  expect(screen.queryByText("Fix login")).toBeNull();
  expect(screen.queryByText("Review the button")).toBeNull();
  expect(useStore.getState().nodes.some(node => node.id === "sent")).toBe(false);
});

it("shares the current chat with one action and no permission picker", async () => {
  const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
  const request = vi.fn(async (path: string) => ({ ok: true, json: async () => path.endsWith("/me") ? me : path.endsWith("/members") ? [me.user, { id: "mahit", name: "Mahit", username: "mahit" }] : path.endsWith("/sessions") || path.endsWith("/notifications") || path.endsWith("/items") ? [] : path.endsWith("/share") ? { recipientName: "Mahit" } : {} }));
  vi.stubGlobal("fetch", request);
  render(<Multiplayer embedded />); await flush();
  act(() => useMultiplayerUI.getState().share({ id: "native-current", name: "Fix login", local: true })); await flush();
  expect(screen.getByRole("dialog", { name: "Share session" })).toBeTruthy();
  expect(screen.getAllByRole("combobox")).toHaveLength(1);
  expect(screen.queryByText("Can watch")).toBeNull();
  expect(request.mock.calls.some(([path]) => path.includes("/local-sessions/"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Share", exact: true })); await flush();
  expect(request).toHaveBeenCalledWith("/api/multiplayer/local-sessions/native-current/share", expect.objectContaining({ method: "POST", body: JSON.stringify({ userId: "mahit" }) }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("adds a note and this chat's conversation to a chat shared with a teammate", async () => {
  const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
  const shared = { id: "mp-1", name: "Launch plan", agent: "codex", ownerId: "mahit", ownerName: "Mahit", permission: "prompt", area: "shared", sharedWith: { ash: "prompt" } };
  const mine = { id: "mp-2", name: "My notes", agent: "codex", ownerId: "ash", ownerName: "Ash", permission: "owner", area: "private", sharedWith: {} };
  const request = vi.fn(async (path: string) => ({ ok: true, json: async () => path.endsWith("/me") ? me : path.endsWith("/members") ? [me.user, { id: "mahit", name: "Mahit", username: "mahit" }] : path.endsWith("/multiplayer/sessions") ? [shared, mine] : path.endsWith("/notifications") || path.endsWith("/items") ? [] : path === "/api/sessions/native-current/messages" ? { messages: [{ role: "user", text: "Why is login slow?" }, { role: "tool", text: "ignored" }, { role: "assistant", text: "The token check runs twice." }] } : {} }));
  vi.stubGlobal("fetch", request);
  render(<Multiplayer embedded />); await flush();
  act(() => useMultiplayerUI.getState().sendInto({ id: "native-current", name: "Fix login" })); await flush();
  const dialog = screen.getByRole("dialog", { name: "Add to a shared chat" });
  // Only chats that are live between two people are offered, never a private one.
  expect(Array.from(dialog.querySelectorAll("option")).map(option => option.textContent)).toEqual(["Launch plan · Mahit"]);
  expect(useMultiplayerUI.getState().overlay).toBe(true);
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Can you look at this?" } });
  fireEvent.click(screen.getByRole("button", { name: "Send", exact: true })); await flush();
  const sent = request.mock.calls.find(([path]) => path === "/api/multiplayer/sessions/mp-1/prompt") as any;
  expect(sent).toBeTruthy();
  const body = JSON.parse(sent[1].body);
  expect(body.attachments).toEqual([]);
  expect(body.text).toBe('From Ash: Can you look at this?\n\nContext from "Fix login":\nUser:\nWhy is login slow?\n\nAssistant:\nThe token check runs twice.');
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(useMultiplayerUI.getState().sendSource).toBeNull();
  expect(useMultiplayerUI.getState().overlay).toBe(false);
  expect(screen.getByRole("status").textContent).toContain("Sent to Launch plan");
});

it("sends a share note only when one was written, and offers sharing when nothing is shared yet", async () => {
  const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
  const request = vi.fn(async (path: string) => ({ ok: true, json: async () => path.endsWith("/me") ? me : path.endsWith("/members") ? [me.user, { id: "mahit", name: "Mahit", username: "mahit" }] : path.endsWith("/sessions") || path.endsWith("/notifications") || path.endsWith("/items") ? [] : path.endsWith("/share") ? { recipientName: "Mahit" } : {} }));
  vi.stubGlobal("fetch", request);
  render(<Multiplayer embedded />); await flush();
  act(() => useMultiplayerUI.getState().sendInto({ id: "native-current", name: "Fix login" })); await flush();
  expect(screen.getByText(/No chat is shared with a teammate yet/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Share this chat instead" })); await flush();
  expect(screen.getByRole("dialog", { name: "Share session" })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "  Draft is ready  " } });
  fireEvent.click(screen.getByRole("button", { name: "Share", exact: true })); await flush();
  expect(request).toHaveBeenCalledWith("/api/multiplayer/local-sessions/native-current/share", expect.objectContaining({ method: "POST", body: JSON.stringify({ userId: "mahit", message: "Draft is ready" }) }));
});

it("opens a new device link in an already-open OpenUI tab", async () => {
  const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => ({ ok: true, json: async () => path.endsWith("/me") ? me : path.includes("/device-pairing/") ? { name: "Mahit’s computer", deviceId: "ABCDEFG-REST", approved: false } : path.endsWith("/sessions") || path.endsWith("/notifications") || path.endsWith("/items") || path.endsWith("/members") ? [] : {} })));
  render(<Multiplayer embedded />); await flush();
  expect(screen.queryByRole("dialog", { name: "Connect your computer" })).toBeNull();
  act(() => { history.replaceState(null, "", "#connect=new-request"); window.dispatchEvent(new HashChangeEvent("hashchange")); });
  await flush();
  expect(screen.getByRole("dialog", { name: "Connect your computer" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Connect", exact: true })).toBeTruthy();
  expect(location.hash).toBe("");
});


it("prepares a local Share once, keeps it private, and resumes the same chat after native setup", async () => {
  const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
  let pending = false, ready = false;
  const listeners = new Map<string, (value: any) => void>();
  const invoke = vi.fn(async () => null);
  (window as any).electronAPI = { isElectron: true, invoke, on: (channel: string, callback: any) => listeners.set(channel, callback), removeAllListeners: (channel: string) => listeners.delete(channel) };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/share")) { pending = true; return { ok: true, status: 202, json: async () => ({ id: "prepared", needsLocalSetup: true, recipientName: "Mahit" }) }; }
    return { ok: true, json: async () => path.endsWith("/me") ? me : path.endsWith("/members") ? [me.user, { id: "mahit", name: "Mahit", username: "mahit" }] : path.endsWith("/sessions") ? pending ? [{ ...privateSession("prepared"), kind: ready ? "isolated" : "local", preparingShare: !ready, shareRequestedAt: 123, sourceSessionId: "native-current", area: ready ? "shared" : "private", sharedWith: ready ? { mahit: "prompt" } : {} }] : [] : path.endsWith("/notifications") || path.endsWith("/items") ? [] : path.endsWith("/messages") ? { state: "ready", messages: [{ id: "old", role: "user", text: "Keep our existing chat" }], working: false } : {} };
  }));
  render(<Multiplayer embedded />); await flush();
  act(() => useMultiplayerUI.getState().share({ id: "native-current", name: "Fix login", local: true })); await flush();
  fireEvent.click(screen.getByRole("button", { name: "Share", exact: true })); await flush();
  expect(invoke.mock.calls.filter(([name]) => name === "runner:run-here")).toHaveLength(1);
  expect(useMultiplayerUI.getState().area).toBe("private");
  expect(screen.queryByText("Shared with Mahit")).toBeNull();
  expect(screen.getByText("Keep our existing chat")).toBeTruthy();
  await act(async () => vi.advanceTimersByTime(2500)); await flush();
  expect(invoke.mock.calls.filter(([name]) => name === "runner:run-here")).toHaveLength(1);
  ready = true;
  act(() => listeners.get("runner:state")!({ sessionId: "prepared", accountId: "ash", phase: "ready", message: "Ready" })); await flush();
  expect(useMultiplayerUI.getState().area).toBe("shared");
  expect(screen.getByRole("textbox", { name: "Message Codex" })).toBeTruthy();
});

it("shows one card while a local chat is preparing and after it moves", () => {
  const local = { id: "native-current", type: "agent", position: { x: 45, y: 83 }, data: { label: "Existing card", sessionId: "native-current" } };
  const pending = { ...privateSession("prepared"), sourceSessionId: local.id, preparingShare: true };
  const nodes = [local, ...multiplayerNodes([pending], [])];
  expect(canvasNodesForArea(nodes as any, "private").filter(node => !node.hidden).map(node => node.id)).toEqual(["prepared"]);
  expect(canvasNodesForArea(nodes as any, "shared").filter(node => !node.hidden)).toEqual([]);
});

it("keeps private mirrored chats on their original desktop cards and shows them on a phone", () => {
  const original = { id: "native-node", type: "agent", position: { x: 24, y: 24 }, data: { label: "My current UI" } };
  const mirror = { ...privateSession("mirror"), localMirror: true, sourceSessionId: "raw-local", kind: "local" as const };
  const before = JSON.stringify(original), native = new Map([[original.id, { sessionId: "raw-local" }]]);
  expect(multiplayerNodes([mirror], [original], {}, {}, native)).toEqual([]);
  expect(canvasNodesForArea([original], "private", true, native)[0].hidden).not.toBe(true);
  expect(multiplayerNodes([mirror], []).map(node => node.id)).toEqual([mirror.id]);
  expect(multiplayerNodes([{ ...mirror, localMirror: undefined, preparingShare: true }], [original], {}, {}, native)).toHaveLength(1);
  expect(JSON.stringify(original)).toBe(before);
});

it("keeps the phone's current chat through a reload and clears its address when closed", async () => {
  const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
  const own = privateSession("phone-chat");
  history.replaceState(null, "", "#session=phone-chat&invite=one-use-code");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => ({ ok: true, json: async () => path.endsWith("/me") ? me : path.endsWith("/sessions") ? [own] : path.endsWith("/members") ? [me.user] : path.endsWith("/items") || path.endsWith("/notifications") ? [] : path.endsWith("/messages") ? { state: "ready", messages: [{ id: "original", role: "user", text: "Same private chat" }], working: false } : {} })));
  const first = render(<Multiplayer />); await flush();
  expect(screen.getByText("Same private chat")).toBeTruthy();
  expect(location.hash).toBe("#session=phone-chat");
  first.unmount();
  act(() => useMultiplayerUI.getState().select(null));
  render(<Multiplayer />); await flush();
  expect(screen.getByText("Same private chat")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close session" })); await flush();
  expect(location.hash).toBe("");
});

it("keeps one fixed address, reflects native setup, and leaves a closed link closed", async () => {
  let me: any = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "", connection: { fixed: false, active: false } };
  const request = vi.fn(async (path: string, options?: RequestInit) => {
    if (path.endsWith("/connection") && options?.method === "DELETE") me = { ...me, publicOrigin: "", connection: { ...me.connection, active: false } };
    if (path.endsWith("/connection") && options?.method === "POST") me = { ...me, publicOrigin: "https://openui.example.com", connection: { ...me.connection, active: true } };
    return { ok: true, json: async () => path.endsWith("/me") ? structuredClone(me) : path.endsWith("/members") ? [me.user] : path.endsWith("/sessions") || path.endsWith("/items") || path.endsWith("/notifications") ? [] : {} };
  });
  vi.stubGlobal("fetch", request); render(<Multiplayer embedded />); await flush();
  act(() => useMultiplayerUI.setState({ open: true })); await flush();
  expect(screen.getByText("Use a fixed address")).toBeTruthy();
  me = { ...me, publicOrigin: "https://openui.example.com", connection: { fixed: true, active: true, address: "https://openui.example.com" } };
  await act(async () => vi.advanceTimersByTime(2000)); await flush();
  expect(screen.queryByText("Use a fixed address")).toBeNull();
  expect((screen.getByLabelText("Workspace link") as HTMLInputElement).value).toBe("https://openui.example.com/multiplayer");
  fireEvent.click(screen.getByRole("button", { name: "Close join link" })); await flush();
  await act(async () => vi.advanceTimersByTime(4000)); await flush();
  expect(screen.getByRole("button", { name: "Open join link" })).toBeTruthy();
  expect(request.mock.calls.filter(([path, options]) => path.endsWith("/connection") && options?.method === "POST")).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Open join link" })); await flush();
  expect((screen.getByLabelText("Workspace link") as HTMLInputElement).value).toBe("https://openui.example.com/multiplayer");
});
