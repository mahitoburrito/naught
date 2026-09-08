import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useMultiplayerUpdates } from "../src/hooks/useMultiplayerUpdates";
import { useChatTransport } from "../src/components/chat/useChatTransport";

class Socket {
  static OPEN = 1; static CLOSED = 3;
  static instances: Socket[] = [];
  readyState = 1;
  onopen?: () => void; onclose?: () => void; onerror?: () => void; onmessage?: (event: { data: string }) => void;
  constructor(public url: string) { Socket.instances.push(this); }
  close() { this.readyState = 3; this.onclose?.(); }
  receive(type: string) { this.onmessage?.({ data: JSON.stringify({ type }) }); }
}
async function flush() { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); }
beforeEach(() => { vi.useFakeTimers(); Socket.instances = []; vi.stubGlobal("WebSocket", Socket); sessionStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("refreshes immediately on an invitation and catches up after reconnect without user clicks", async () => {
  let server = "nothing shared";
  const snapshots: string[] = [];
  const refresh = vi.fn(async () => { snapshots.push(server); });
  const { result } = renderHook(() => useMultiplayerUpdates("mahit", refresh, vi.fn()));
  await flush();
  act(() => Socket.instances[0].receive("ready")); await flush();
  expect(result.current).toBe("live");
  server = "Ash shared Fix login";
  act(() => Socket.instances[0].receive("workspace-updated")); await flush();
  expect(snapshots.at(-1)).toBe(server);
  act(() => Socket.instances[0].close());
  expect(result.current).toBe("reconnecting");
  server = "Two more replies";
  await act(async () => { await vi.advanceTimersByTimeAsync(500); });
  act(() => Socket.instances[1].receive("ready")); await flush();
  expect(snapshots.at(-1)).toBe(server); expect(result.current).toBe("live");
});

it("coalesces changes during a slow read and aborts the old account on logout", async () => {
  let finish!: () => void;
  const signals: AbortSignal[] = [];
  const refresh = vi.fn((signal: AbortSignal) => { signals.push(signal); return new Promise<void>(resolve => { finish = resolve; }); });
  const onError = vi.fn();
  const { rerender } = renderHook(({ user }) => useMultiplayerUpdates(user, refresh, onError), { initialProps: { user: "mahit" as string | undefined } });
  act(() => { Socket.instances[0].receive("ready"); Socket.instances[0].receive("workspace-updated"); Socket.instances[0].receive("workspace-updated"); });
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(refresh).toHaveBeenCalledTimes(2, "one catch-up read follows the slow read");
  rerender({ user: undefined });
  expect(signals[1].aborted).toBe(true);
  await act(async () => finish());
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(Socket.instances).toHaveLength(1); expect(refresh).toHaveBeenCalledTimes(2); expect(onError).not.toHaveBeenCalled();
});

it("repairs a socket left open by a sleeping phone and keeps the poll fallback", async () => {
  const refresh = vi.fn(async () => {});
  const { result } = renderHook(() => useMultiplayerUpdates("mahit", refresh, vi.fn()));
  act(() => Socket.instances[0].receive("ready")); await flush();
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(Socket.instances.length).toBeGreaterThan(1);
  expect(Socket.instances[0].readyState).toBe(Socket.CLOSED);
  expect(refresh.mock.calls.length).toBeGreaterThan(5);
  act(() => Socket.instances.at(-1)!.receive("ready")); await flush();
  expect(result.current).toBe("live");
});

it("keeps a ready chat after an unchanged snapshot, then clears it and stops reconnecting on revoke", async () => {
  let response: Response = new Response(JSON.stringify({ state: "ready", messages: [{ id: "a", role: "assistant", text: "A shared answer" }], working: false }), { headers: { ETag: '"one"' } });
  const fetcher = vi.fn(async () => response.clone()); vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(() => useChatTransport("session", "mahit")); await flush();
  act(() => Socket.instances[0].receive("ready"));
  response = new Response(null, { status: 304 });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(result.current.messages[0].text).toBe("A shared answer"); expect(result.current.state).toBe("ready");
  expect(fetcher).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ headers: { "If-None-Match": '"one"' } }));
  response = new Response('{}', { status: 404 });
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(result.current.messages).toEqual([]); expect(result.current.connected).toBe(false); expect(result.current.accessEnded).toBe(true);
  const requests = fetcher.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(Socket.instances).toHaveLength(1); expect(fetcher).toHaveBeenCalledTimes(requests);
});

it("catches replies arriving during a slow chat read without waiting for the next poll", async () => {
  let finish!: (response: Response) => void;
  const snapshot = (text: string) => new Response(JSON.stringify({ state: "ready", messages: [{ id: text, role: "assistant", text }], working: false }));
  const fetcher = vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; })).mockImplementation(async () => snapshot("Mahit's new reply"));
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(() => useChatTransport("session", "mahit"));
  act(() => {
    Socket.instances[0].receive("ready");
    Socket.instances[0].receive("session-updated");
    Socket.instances[0].receive("session-updated");
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(120); });
  expect(fetcher).toHaveBeenCalledTimes(1);
  await act(async () => { finish(snapshot("Earlier reply")); }); await flush();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(result.current.messages.at(-1)?.text).toBe("Mahit's new reply");
});

it("drops a queued chat refresh when access ends during the current read", async () => {
  let finish!: (response: Response) => void;
  const fetcher = vi.fn(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(() => useChatTransport("session", "mahit"));
  act(() => Socket.instances[0].receive("ready"));
  await act(async () => { await vi.advanceTimersByTimeAsync(120); });
  await act(async () => { finish(new Response("{}", { status: 403 })); }); await flush();
  expect(result.current.accessEnded).toBe(true);
  expect(result.current.messages).toEqual([]);
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(Socket.instances).toHaveLength(1);
});
