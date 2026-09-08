import React, { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SharedItemView } from "../src/components/SharedItemView";
import { useMultiplayerUI, type MultiplayerCanvasSession } from "../src/components/MultiplayerCanvas";
import { useStore } from "../src/stores/useStore";
import Multiplayer from "../src/Multiplayer";

vi.mock("@xterm/xterm", () => ({ Terminal: class { options = {}; parser = { registerOscHandler: () => ({ dispose() {} }) }; loadAddon() {} open() {} onData() { return { dispose() {} }; } dispose() {} } }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
const item: MultiplayerCanvasSession = { id: "item-example", name: "plan.md", kind: "file", agent: "", ownerId: "ash", ownerName: "Ash", permission: "prompt", area: "shared" };
const me = { user: { id: "ash", name: "Ash", username: "ash", role: "owner" }, preferences: { theme: "light", fontSize: 14 }, publicOrigin: "" };
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ETag: '"test"' } });
async function flush() { await act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); }); }
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("WebSocket", class { static OPEN = 1; close() {} });
  useStore.setState({ nodes: [], sessions: new Map(), viewMode: "canvas" });
  useMultiplayerUI.setState({ open: false, inboxOpen: false, activeId: null, shareTarget: null, name: null, unread: 0, area: "private" });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("uses one Keep in sync link for ongoing copies and leaves one-off download in details", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => response(url.includes("/preview?") ? { name: "plan.md", text: "Shared draft", version: "1", size: 12 } : { entries: [{ path: "plan.md", size: 12 }], state: "ready", exclusions: [], localSync: { origin: "https://work.example.test", scheme: "openui", state: "ready" } })));
  render(<SharedItemView item={item} onAccessEnded={vi.fn()} />); await flush();
  const link = screen.getByRole("link", { name: "Keep in sync" });
  const url = new URL(link.getAttribute("href")!);
  expect(url.protocol).toBe("openui:"); expect(url.hostname).toBe("keep");
  expect(url.searchParams.get("origin")).toBe("https://work.example.test"); expect(url.searchParams.get("item")).toBe(item.id);
  expect(screen.queryByRole("link", { name: "Download", exact: true })).toBeNull();
});

it("sends only the shared ID and gateway to the local desktop bridge", async () => {
  const invoke = vi.fn(async () => ({ accepted: true })); vi.stubGlobal("electronAPI", { isElectron: true, invoke });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => response(url.includes("/preview?") ? { name: "plan.md", text: "Shared draft", version: "1", size: 12 } : { entries: [{ path: "plan.md", size: 12 }], state: "ready", exclusions: [], localSync: { origin: "https://work.example.test", scheme: "openui", state: "ready" } })));
  render(<SharedItemView item={item} onAccessEnded={vi.fn()} />); await flush();
  fireEvent.click(screen.getByRole("link", { name: "Keep in sync" })); await flush();
  expect(invoke).toHaveBeenCalledWith("file-sync:keep", { origin: "https://work.example.test", id: item.id });
});

it("shows ongoing local sync for this account, including reconnect and conflicts", async () => {
  vi.stubGlobal("electronAPI", { isElectron: true, invoke: vi.fn(async () => ({ accepted: true })) });
  const origin = "https://work.example.test";
  let copies = [{ id: item.id, origin, userId: "another-account", syncState: "connected" }];
  vi.stubGlobal("fetch", vi.fn(async (url: string) => response(url === "/api/file-sync" ? { items: copies } : url.includes("/preview?") ? { name: "plan.md", text: "Shared draft", version: "1", size: 12 } : { entries: [{ path: "plan.md" }], state: "ready", exclusions: [], localSync: { origin, scheme: "openui", state: "ready" } })));
  render(<SharedItemView item={{ ...item, permission: "owner" }} accountId="mahit" remote onAccessEnded={vi.fn()} />); await flush();
  expect(screen.getByRole("link", { name: "Keep in sync" })).toBeTruthy();
  copies = [{ id: item.id, origin, userId: "mahit", syncState: "connected" }];
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole("link", { name: "Open local copy" })).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("Live sync · saved edits go both ways");
  copies[0].syncState = "waiting";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole("status").textContent).toContain("Waiting for another copy");
  expect(screen.getByRole("link", { name: "Open local copy" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "Reconnect sync" })).toBeNull();
  copies[0].syncState = "partial";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole("status").textContent).toContain("offline copies catch up");
  copies[0].syncState = "reconnecting";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole("status").textContent).toContain("Reconnecting automatically");
  copies[0].syncState = "conflict";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole("status").textContent).toContain("edits kept for review");
  copies[0].syncState = "disconnected";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByRole("link", { name: "Reconnect sync" })).toBeTruthy();
});

it("shows later saved versions without another Share and removes cached text after revoke", async () => {
  let text = '<img src=x onerror="bad()">'; let revoked = false;
  const request = vi.fn(async (url: string) => revoked ? response({}, 404) : url.includes("/preview?")
    ? response({ name: "plan.md", text, size: text.length, version: text })
    : response({ state: "ready", entries: [{ path: "plan.md", size: text.length }], exclusions: [] }));
  vi.stubGlobal("fetch", request);
  function Demo() { const [visible, setVisible] = useState(true); return visible ? <SharedItemView item={item} onAccessEnded={() => setVisible(false)} /> : <p>Closed</p>; }
  render(<Demo />); await flush();
  expect(screen.getByText(text)).toBeTruthy(); expect(document.querySelector("img")).toBeNull();
  expect(screen.getByRole("link", { name: "Download" }).getAttribute("href")).toContain("path=plan.md");
  text = "A later saved version";
  await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
  expect(screen.getByText(text)).toBeTruthy();
  revoked = true;
  await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
  expect(screen.getByText("Closed")).toBeTruthy(); expect(screen.queryByText(text)).toBeNull();
  const count = request.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(request).toHaveBeenCalledTimes(count);
});

it("previews only the chosen folder entry and notices later additions", async () => {
  let entries = [{ path: "src/plan.md", size: 1 }];
  const request = vi.fn(async (url: string) => url.includes("/preview?") ? response({ name: "plan.md", text: "Scoped file", size: 11, version: "1" }) : response({ entries, state: "ready", exclusions: [".env*"] }));
  vi.stubGlobal("fetch", request);
  render(<SharedItemView item={{ ...item, kind: "folder", name: "Project" }} onAccessEnded={vi.fn()} />); await flush();
  expect(request.mock.calls.some(([url]) => url.includes("/preview?"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "src/plan.md" })); await flush();
  expect(request).toHaveBeenCalledWith("/api/multiplayer/items/item-example/preview?path=src%2Fplan.md", expect.any(Object));
  expect(screen.getByText("Scoped file")).toBeTruthy();
  entries = [...entries, { path: "new.md", size: 2 }];
  await act(async () => { await vi.advanceTimersByTimeAsync(2600); });
  expect(screen.getByRole("button", { name: "new.md" })).toBeTruthy();
});

it("uses the same small Share dialog for an exact local file", async () => {
  const request = vi.fn(async (url: string) => response(url.endsWith("/me") ? me : url.endsWith("/members") ? [me.user, { id: "mahit", name: "Mahit" }] : ["/sessions", "/items", "/notifications"].some(path => url.endsWith(path)) ? [] : url.endsWith("/publish") ? { recipientName: "Mahit" } : {}));
  vi.stubGlobal("fetch", request);
  render(<Multiplayer embedded />); await flush();
  act(() => useMultiplayerUI.getState().share({ id: "/repo/plan.md", path: "/repo/plan.md", name: "plan.md", local: true, kind: "file" })); await flush();
  expect(screen.getByRole("dialog", { name: "Share file" })).toBeTruthy(); expect(screen.getAllByRole("combobox")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Share", exact: true })); await flush();
  expect(request).toHaveBeenCalledWith("/api/multiplayer/items/publish", expect.objectContaining({ method: "POST", body: JSON.stringify({ userId: "mahit", kind: "file", path: "/repo/plan.md" }) }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("opens an item from the shared inbox without creating an agent chat", async () => {
  const request = vi.fn(async (url: string) => response(url.endsWith("/me") ? me : url.endsWith("/members") ? [me.user] : url.endsWith("/sessions") ? [] : url.endsWith("/items") ? [item] : url.endsWith("/notifications") ? [{ id: "notice", sessionId: item.id, sessionName: item.name, senderName: "Mahit", kind: "item", area: "shared" }] : url.includes("/preview?") ? { name: "plan.md", text: "Shared file text", size: 16, version: "1" } : url.endsWith(item.id) ? { entries: [{ path: item.name }], exclusions: [], state: "ready" } : {}));
  vi.stubGlobal("fetch", request);
  render(<Multiplayer embedded />); await flush();
  fireEvent.click(screen.getByRole("button", { name: "Open", exact: true })); await flush();
  expect(screen.getByText("Shared file text")).toBeTruthy(); expect(useMultiplayerUI.getState().area).toBe("shared");
  expect(screen.queryByRole("textbox", { name: "Message Codex" })).toBeNull();
  expect(request.mock.calls.some(([url]) => url.includes("/messages"))).toBe(false);
});
