import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { LocalProjectStatus } from "../src/components/LocalProjectStatus";

afterEach(() => { cleanup(); vi.useRealTimers(); delete (window as any).electronAPI; });
it("shows the chosen project and keeps file-sync state separate from chat access", async () => {
  vi.useFakeTimers(); let syncState = "connected";
  (window as any).electronAPI = { isElectron: true, invoke: vi.fn(async () => ({ sessionId: "chat", accountId: "mahit", name: "Shared plan", syncState })) };
  await act(async () => { render(<LocalProjectStatus sessionId="chat" accountId="mahit" />); });
  expect(screen.getByText("Shared plan")).toBeTruthy(); expect(screen.getByText("Live sync · saved edits go both ways")).toBeTruthy();
  syncState = "disconnected"; await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(screen.getByText("Sync stopped · reconnect to send new edits")).toBeTruthy();
  syncState = "unshared"; await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(screen.getByText(/new changes no longer sync/)).toBeTruthy();
  syncState = "local"; await act(async () => vi.advanceTimersByTimeAsync(1500));
  expect(screen.getByText("Local folder")).toBeTruthy(); expect(screen.queryByRole("button")).toBeNull();
});
it("clears another account's project and ignores a late reply after the chat changes", async () => {
  vi.useFakeTimers(); let resolve!: (value: unknown) => void;
  const invoke = vi.fn().mockResolvedValueOnce({ sessionId: "chat", accountId: "ash", name: "Ash private folder", syncState: "connected" }).mockImplementationOnce(() => new Promise(r => { resolve = r; })).mockResolvedValue(null);
  (window as any).electronAPI = { isElectron: true, invoke };
  let view!: ReturnType<typeof render>; await act(async () => { view = render(<LocalProjectStatus sessionId="chat" accountId="mahit" />); });
  expect(screen.queryByRole("status")).toBeNull();
  await act(async () => vi.advanceTimersByTimeAsync(1500));
  await act(async () => { view.rerender(<LocalProjectStatus sessionId="next" accountId="mahit" />); });
  await act(async () => resolve({ sessionId: "chat", accountId: "mahit", name: "Old project", syncState: "connected" }));
  expect(screen.queryByText("Old project")).toBeNull(); expect(screen.queryByText("Ash private folder")).toBeNull();
});
