import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NativeSyncNotice } from "../src/components/NativeSyncNotice";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); delete (window as any).electronAPI; });

it("updates a kept copy's notice after unsharing and stays dismissed", async () => {
  vi.useFakeTimers();
  (window as any).electronAPI = { isElectron: true, on: vi.fn(), removeAllListeners: vi.fn(), invoke: vi.fn().mockResolvedValue({ state: "ready", key: "connection", path: "/kept/plan.md", text: "Saved edits sync both ways." }) };
  let syncState = "connected";
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ items: [{ key: "connection", path: "/kept/plan.md", syncState }] }) })));
  await act(async () => { render(<NativeSyncNotice />); });
  expect(screen.getByText("Live sync · saved edits go both ways")).toBeTruthy();
  syncState = "waiting";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByText(/Waiting for another copy/)).toBeTruthy();
  expect(screen.queryByText("Live sync · saved edits go both ways")).toBeNull();
  syncState = "unshared";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByText(/new changes no longer sync/)).toBeTruthy();
  expect(screen.queryByText(/Waiting for another copy/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss file sync notice" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(screen.queryByRole("status")).toBeNull();
});
import React from "react";
