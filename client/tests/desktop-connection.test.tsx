import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { NativeMultiplayer } from "../src/components/NativeMultiplayer";
import { useStore } from "../src/stores/useStore";
import { useMultiplayerUI } from "../src/components/MultiplayerCanvas";
vi.mock("@xterm/xterm", () => ({ Terminal: class { options = {}; parser = { registerOscHandler: () => ({ dispose() {} }) }; loadAddon() {} open() {} onData() { return { dispose() {} }; } dispose() {} } }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as any).electronAPI; useStore.setState({ nodes: [] }); useMultiplayerUI.setState({ open: false, activeId: null, name: null, shareTarget: null }); });

it("opens the shared chat in the installed UI and keeps local cards when the connection changes", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const listeners = new Map<string, (...args: any[]) => void>();
  (window as any).electronAPI = { isElectron: true, on: (name: string, callback: (...args: any[]) => void) => listeners.set(name, callback), removeAllListeners: (name: string) => listeners.delete(name), invoke: vi.fn().mockResolvedValue(null) };
  const local = { id: "local-card", type: "agent", position: { x: 52, y: 73 }, data: { label: "My existing local session" } };
  useStore.setState({ nodes: [local], appearanceMode: "light" });
  useMultiplayerUI.setState({ open: false, activeId: null, shareTarget: null });
  const id = "mp-00000000-0000-0000-0000-000000000000";
  let remote = false;
  let firstSnapshot = true;
  let finishSnapshot: () => void = () => {};
  const connection = () => ({ enabled: true, active: remote ? "remote" : null, item: remote ? id : undefined, connections: [{ id: "remote", origin: "https://shared.example" }] });
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    let data: any = {};
    if (path === "/api/desktop-connections") {
      data = connection();
      if (firstSnapshot) { firstSnapshot = false; return new Promise(resolve => { finishSnapshot = () => resolve({ ok: true, json: async () => data }); }); }
    }
    else if (path.endsWith("/me")) data = { user: { id: remote ? "mahit" : "ash", name: remote ? "Mahit" : "Ash", username: remote ? "mahit" : "ash", role: "owner" }, preferences: { theme: "light", fontSize: 18 }, layout: {} };
    else if (path.endsWith("/sessions")) data = remote ? [{ id, name: "Shared design", agent: "codex", ownerId: "ash", ownerName: "Ash", permission: "view", area: "shared", sharedWith: {} }] : [];
    else if (path.endsWith("/items") || path.endsWith("/members") || path.endsWith("/notifications")) data = [];
    else if (path.endsWith("/messages")) data = { state: "ready", messages: [{ id: "first", role: "user", text: "Keep this exact UI" }], working: false };
    return { ok: true, json: async () => data };
  }));
  await act(async () => { render(<NativeMultiplayer />); });
  await act(async () => { remote = true; listeners.get("desktop:connections")!(connection()); });
  expect(await screen.findByRole("textbox", { name: "Message Codex" })).toBeTruthy();
  expect(screen.getByText("Keep this exact UI")).toBeTruthy();
  await act(async () => finishSnapshot());
  expect(screen.getByRole("textbox", { name: "Message Codex" })).toBeTruthy();
  expect(screen.getByText("Keep this exact UI")).toBeTruthy();
  expect(useStore.getState().nodes.find(node => node.id === local.id)).toEqual(local);
  expect(useStore.getState().appearanceMode).toBe("light");
  expect(useMultiplayerUI.getState().area).toBe("shared");
  expect(screen.queryByRole("dialog", { name: "People and invites" })).toBeNull();
  const composer = screen.getByRole("textbox", { name: "Message Codex" });
  fireEvent.change(composer, { target: { value: "Keep my unsent thought" } });
  await act(async () => listeners.get("desktop:connections")!({ ...connection(), quiet: true }));
  expect(screen.getByRole("textbox", { name: "Message Codex" })).toBe(composer);
  expect((composer as HTMLTextAreaElement).value).toBe("Keep my unsent thought");
  expect(screen.queryByRole("dialog", { name: "People and invites" })).toBeNull();
  await act(async () => { remote = false; listeners.get("desktop:connections")!(connection()); });
  expect(screen.queryByText("Keep this exact UI")).toBeNull();
  expect(useStore.getState().nodes.some(node => node.id === id)).toBe(false);
  expect(useStore.getState().nodes.find(node => node.id === local.id)).toEqual(local);
});
