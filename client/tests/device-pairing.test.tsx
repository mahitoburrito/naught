import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DevicePairing } from "../src/components/DevicePairing";
import { ConnectedComputers } from "../src/components/ConnectedComputers";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("waits for one explicit connect click and shows a retryable failure", async () => {
  let fail = true;
  const fetch = vi.fn(async (_url, options) => options?.method === "POST" ? new Response(JSON.stringify(fail ? { error: "Please sign in" } : { ok: true }), { status: fail ? 401 : 200 }) : new Response(JSON.stringify({ name: "Mahit’s Mac", deviceId: "ABCDEFG-REST", approved: false })));
  vi.stubGlobal("fetch", fetch); render(<DevicePairing requestId="test" onClose={vi.fn()} />);
  await screen.findByRole("button", { name: "Connect", exact: true });
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Connect", exact: true }));
  await screen.findByRole("alert"); expect(screen.queryByText("Connection approved")).toBeNull();
  fail = false; fireEvent.click(screen.getByRole("button", { name: "Connect", exact: true }));
  await screen.findByText("Connection approved");
  expect(fetch.mock.calls[2][0]).toBe("/api/multiplayer/device-pairing/test/approve");
});
it("cancel does not grant a computer access", async () => {
  const close = vi.fn(), fetch = vi.fn(async () => new Response(JSON.stringify({ name: "Laptop", deviceId: "ABCDEFG-REST", approved: false })));
  vi.stubGlobal("fetch", fetch); render(<DevicePairing requestId="test" onClose={close} />);
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce()); expect(fetch).toHaveBeenCalledTimes(1);
});
it("disconnect keeps the computer listed until the server accepts revocation", async () => {
  let fail = true;
  const fetch = vi.fn(async (_url, options) => options?.method === "DELETE" ? new Response(JSON.stringify(fail ? { error: "Try again" } : { ok: true }), { status: fail ? 503 : 200 }) : new Response(JSON.stringify([{ id: "device-1", name: "My laptop" }])));
  vi.stubGlobal("fetch", fetch); render(<ConnectedComputers />);
  const details = document.querySelector("details")!; details.open = true; fireEvent(details, new Event("toggle"));
  fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
  await screen.findByRole("alert"); expect(screen.getByText("My laptop")).toBeTruthy();
  fail = false; fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));
  await waitFor(() => expect(screen.queryByText("My laptop")).toBeNull());
  expect(fetch.mock.calls[2][0]).toBe("/api/multiplayer/devices/device-1");
});
