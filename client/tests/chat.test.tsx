import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { ToolActivity } from "../src/components/chat/ToolActivity";
import { ToolCallCard } from "../src/components/chat/ToolCallCard";
import { reconcilePending, isNativeMenuCommand } from "../src/components/chat/chatModel";
import { useChatTransport } from "../src/components/chat/useChatTransport";
import { SessionChat } from "../src/components/SessionChat";
import { useApplyColorScheme, useCodeTheme } from "../src/theme/useColorScheme";
import { useStore } from "../src/stores/useStore";

vi.mock("../src/components/HighlightedMarkdown", () => ({ HighlightedMarkdown: ({ text }: { text: string }) => <div>{text}</div> }));
vi.mock("../src/components/Terminal", () => ({ Terminal: ({ sessionId }: { sessionId: string }) => <div data-testid="live-command-terminal">{sessionId}</div> }));

class Socket {
  static OPEN = 1; static CLOSED = 3; static CONNECTING = 0;
  static instances: Socket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void; onclose?: () => void; onerror?: () => void; onmessage?: (event: { data: string }) => void;
  constructor(public url: string) { Socket.instances.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  close() { this.readyState = 3; this.onclose?.(); }
  send(value: string) { this.sent.push(value); }
  receive(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
}
const ready = (messages: unknown[] = []) => ({ ok: true, json: async () => ({ state: "ready", messages, working: false }) });
async function flush() { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }

beforeEach(() => {
  vi.useFakeTimers();
  Socket.instances = [];
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(ready()));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  sessionStorage.clear(); localStorage.clear();
  useStore.setState({ appearanceMode: "system", diffTheme: "github-dark" });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("tool details", () => {
  it("opens even when a tool has no details yet; keeps its tab when results arrive", () => {
    const message = { id: "a", role: "tool" as const, toolName: "Bash", toolStatus: "running" as const };
    const { rerender } = render(<ToolCallCard message={message} onOpenLink={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    fireEvent.click(screen.getByRole("tab", { name: "Output" }));
    expect(screen.getByText("Waiting for the result…")).toBeTruthy();
    rerender(<ToolCallCard message={{ ...message, toolStatus: "complete", toolOutput: "All checks passed" }} onOpenLink={vi.fn()} />);
    expect(screen.getByRole("tab", { name: "Output" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("All checks passed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Bash/ }));
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });
  it("supports keyboard tabs, clickable output links, and copy failure", async () => {
    const open = vi.fn();
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    render(<ToolCallCard message={{ id: "a", role: "tool", toolName: "search", toolInput: '{"q":"test"}', toolOutput: "https://example.com/results" }} onOpenLink={open} />);
    fireEvent.click(screen.getByRole("button", { name: /search/ }));
    fireEvent.click(screen.getByRole("button", { name: "https://example.com/results" }));
    expect(open).toHaveBeenCalledWith("https://example.com/results");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Output" }), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Input" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy tool input" }));
    await flush();
    expect(screen.getByRole("status").textContent).toContain("Could not copy");
  });
  it("renders untrusted tool text without executing HTML", () => {
    render(<ToolCallCard message={{ id: "x", role: "tool", toolOutput: '<img src=x onerror="alert(1)">' }} onOpenLink={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Tool/ }));
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByRole("tabpanel").textContent).toContain("<img");
  });
});

it("matches repeated prompts one-to-one and ignores old identical prompts", () => {
  const pending = ["p1", "p2"].map((id) => ({ id, role: "user" as const, text: "continue", existingUserIds: ["old"] }));
  const old = { id: "old", role: "user" as const, text: "continue" };
  expect(reconcilePending(pending, [old])).toHaveLength(2);
  const afterFirst = reconcilePending(pending, [old, { ...old, id: "new" }]);
  expect(afterFirst.map((item) => item.id)).toEqual(["p2"]);
  expect(reconcilePending(afterFirst, [old, { ...old, id: "new" }])).toHaveLength(1);
  expect(reconcilePending(afterFirst, [old, { ...old, id: "new" }, { ...old, id: "new2" }])).toHaveLength(0);
});

describe("chat connection", () => {
  it("keeps transcript on failures and reconnects without resending", async () => {
    vi.mocked(fetch).mockResolvedValue(ready([{ id: "old", role: "assistant", text: "Saved answer" }]) as Response);
    const { result } = renderHook(() => useChatTransport("session a"));
    await flush();
    const socket = Socket.instances[0];
    act(() => socket.open());
    act(() => { expect(result.current.send("hello")).toBe(true); });
    act(() => socket.close());
    expect(result.current.pending[0].delivery).toBe("uncertain");
    vi.mocked(fetch).mockRejectedValue(new Error("offline"));
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(Socket.instances.length).toBe(2);
    expect(Socket.instances[1].sent).toEqual([]);
    expect(result.current.messages[0].text).toBe("Saved answer");
    expect(result.current.state).toBe("unavailable");
    expect(socket.url).toContain("session%20a");
  });
  it("allows only one unacknowledged send and correlates replies", async () => {
    const { result } = renderHook(() => useChatTransport("s"));
    await flush(); act(() => Socket.instances[0].open());
    act(() => { expect(result.current.send("one")).toBe(true); expect(result.current.send("two")).toBe(false); });
    const socket = Socket.instances[0];
    const requestId = JSON.parse(socket.sent[0]).requestId;
    act(() => socket.receive({ type: "chat-input-accepted", requestId: "other" }));
    expect(result.current.sending).toBe(true);
    act(() => socket.receive({ type: "chat-input-accepted", requestId }));
    expect(result.current.sending).toBe(false);
    expect(result.current.pending[0].delivery).toBe("accepted");
  });
  it("reports send timeout without replaying the message", async () => {
    const { result } = renderHook(() => useChatTransport("s"));
    await flush(); act(() => Socket.instances[0].open());
    act(() => { result.current.send("one"); });
    await act(async () => { await vi.advanceTimersByTimeAsync(8100); });
    expect(result.current.sending).toBe(false);
    expect(result.current.pending[0].delivery).toBe("uncertain");
    expect(Socket.instances[0].sent).toHaveLength(1);
  });
  it("aborts in-flight loads and stops reconnecting after unmount", async () => {
    const { unmount } = renderHook(() => useChatTransport("s"));
    const signal = vi.mocked(fetch).mock.calls[0][1]?.signal;
    unmount();
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10000);
    expect(Socket.instances).toHaveLength(1);
  });
});

const props = { directory: "/project", statusLabel: "Idle", statusColor: "green", agentId: "codex", agentName: "Codex", agentColor: "blue" };
it("shows live goal changes in local and shared chats, keeps stale progress on disconnect, and clears a removed goal", async () => {
  let goal: any = { objective: "Fix the shared chat", status: "active", tokensUsed: 12000, tokenBudget: 50000, timeUsedSeconds: 125 };
  let goalState = "live";
  vi.mocked(fetch).mockImplementation(async () => ({ ok: true, json: async () => ({ state: "ready", messages: [], working: true, goal, goalState }) }) as Response);
  const view = render(<SessionChat {...props} sessionId="goal" showHeader={false} sharedAccount="mahit" />);
  await flush(); act(() => { Socket.instances[0].open(); Socket.instances[0].receive({ type: "ready" }); });
  expect(screen.getByLabelText("Goal progress").textContent).toContain("Working");
  expect(screen.getByLabelText("Goal progress").textContent).toContain("12K / 50K tokens · 2m");
  expect(screen.getByRole("progressbar", { name: "Token budget used" }).getAttribute("aria-valuenow")).toBe("12000");
  for (const [status, label] of [["paused", "Paused"], ["blocked", "Blocked"], ["usage_limited", "Usage limit reached"], ["budget_limited", "Budget reached"], ["complete", "Done"]]) {
    goal = { ...goal, status, tokensUsed: 18000 }; await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(screen.getByLabelText("Goal progress").textContent).toContain(label);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("18000");
  }
  goal = { ...goal, status: "active", tokenBudget: null }; await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.queryByRole("progressbar")).toBeNull();
  goal = null; goalState = "unavailable"; await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByLabelText("Goal progress").textContent).toContain("Last saved progress");
  expect(screen.getByText("Fix the shared chat")).toBeTruthy();
  goalState = "live"; await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.queryByLabelText("Goal progress")).toBeNull();
  goal = { objective: "Local goal", status: "active", tokensUsed: 1, tokenBudget: null, timeUsedSeconds: 1 };
  view.rerender(<SessionChat {...props} sessionId="local-goal" showHeader={false} />);
  await flush(); act(() => Socket.instances.at(-1)!.open());
  expect(screen.getByText("Local goal")).toBeTruthy();
});
it("erases shared goal progress when access ends", async () => {
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: "ready", messages: [], goalState: "live", goal: { objective: "Private goal", status: "active", tokenBudget: null, tokensUsed: 1, timeUsedSeconds: 1 } }) } as Response);
  render(<SessionChat {...props} sessionId="private-goal" sharedAccount="mahit" />); await flush();
  expect(screen.getByText("Private goal")).toBeTruthy();
  vi.mocked(fetch).mockResolvedValue({ ok: false, status: 403 } as Response);
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.queryByLabelText("Goal progress")).toBeNull();
  expect(screen.queryByText("Private goal")).toBeNull();
});
it("shows permissions in the composer while keeping startup notices out of the conversation", async () => {
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: "ready", working: false, messages: [
    { id: "startup", role: "system", startup: { agentName: "Codex", permissionMode: "Full Access", cwd: "/private/startup-path", notices: [] } },
    { id: "notice", role: "system", text: "Your connection was restored." },
  ], startupPrompt: { id: "trust", title: "Trust this folder?", detail: "Choose whether to continue.", confirmLabel: "Trust folder", cancelLabel: "Cancel" } }) } as Response);
  render(<SessionChat {...props} sessionId="startup" showHeader={false} />);
  await flush();
  expect(screen.queryByLabelText("Session startup")).toBeNull();
  expect(screen.getByRole("button", { name: "Full Access" })).toBeTruthy();
  expect(screen.queryByText("/private/startup-path")).toBeNull();
  expect(screen.getByText("Your connection was restored.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Trust folder" })).toBeTruthy();
});

it("opens and closes an image preview without losing the draft or attachment", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  const attachment = { id: "screen", name: "screen.png", url: "/screen.png", filePath: "/screen.png" };
  sessionStorage.setItem("openui-chat-images:preview", JSON.stringify([{ ...attachment, status: "ready", attachment }]));
  sessionStorage.setItem("openui-chat-draft:preview", "Keep this text");
  render(<SessionChat {...props} sessionId="preview" />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Preview screen.png" }));
  expect(screen.getByRole("dialog", { name: "Image preview: screen.png" })).toBeTruthy();
  const workspaceShortcut = vi.fn();
  window.addEventListener("keydown", workspaceShortcut);
  fireEvent.keyDown(screen.getByRole("button", { name: "Close image preview" }), { key: "Escape" });
  expect(workspaceShortcut).not.toHaveBeenCalled();
  window.removeEventListener("keydown", workspaceShortcut);
  fireEvent.click(screen.getByRole("button", { name: "Close image preview" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Keep this text");
  expect(screen.getByRole("button", { name: "Remove screen.png" })).toBeTruthy();
});

it("keeps drafts separate between sessions and supports composing text", async () => {
  const { rerender } = render(<SessionChat {...props} sessionId="a" />);
  await flush(); act(() => Socket.instances[0].open());
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft a" } });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter", isComposing: true, keyCode: 229 });
  expect(Socket.instances[0].sent).toHaveLength(0);
  rerender(<SessionChat {...props} sessionId="b" />);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "draft b" } });
  rerender(<SessionChat {...props} sessionId="a" />);
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("draft a");
});

it("keeps code and app light even with a saved dark code theme", () => {
  useStore.setState({ appearanceMode: "light", diffTheme: "dracula" });
  const { result } = renderHook(() => { useApplyColorScheme(); return useCodeTheme(); });
  expect(document.documentElement.dataset.theme).toBe("light");
  expect(result.current).toBe("github-light");
  act(() => useStore.setState({ appearanceMode: "dark" }));
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(result.current).toBe("dracula");
});

it("keeps opened tool details stable as a group grows", () => {
  const message = { id: "a", role: "tool" as const, toolName: "Read", toolOutput: "file contents", toolStatus: "complete" as const };
  const inspect = vi.fn();
  const { rerender } = render(<ToolActivity messages={[message]} onOpenLink={vi.fn()} onInspect={inspect} />);
  fireEvent.click(screen.getByRole("button", { name: "Used 1 tool" }));
  fireEvent.click(screen.getByRole("button", { name: "Read Done" }));
  rerender(<ToolActivity messages={[message, { ...message, id: "b", toolName: "Write" }]} onOpenLink={vi.fn()} onInspect={inspect} />);
  expect(screen.getByRole("button", { name: "Used 2 tools" }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("tabpanel").textContent).toContain("file contents");
  expect(inspect).toHaveBeenCalledTimes(2);
});

it("preserves unconfirmed sends when chat is closed and reopened", async () => {
  const first = renderHook(() => useChatTransport("preserved"));
  await flush(); act(() => Socket.instances[0].open());
  act(() => { first.result.current.send("my message"); });
  first.unmount();
  const second = renderHook(() => useChatTransport("preserved"));
  expect(second.result.current.pending[0].text).toBe("my message");
  expect(second.result.current.pending[0].delivery).toBe("uncertain");
});

describe("image drafts", () => {
  it("pastes an image, blocks Send until upload ends, and sends the attachment once", async () => {
    vi.stubGlobal("URL", class extends URL { static createObjectURL() { return "blob:test-image"; } static revokeObjectURL() {} });
    let complete!: (value: unknown) => void;
    vi.mocked(fetch).mockImplementation(async (url) => String(url).includes("upload-image") ? await new Promise((resolve) => { complete = resolve; }) as Response : ready() as Response);
    render(<SessionChat sessionId="images" directory="/repo" statusLabel="Ready" statusColor="green" agentId="codex" agentName="Codex" agentColor="blue" />);
    act(() => Socket.instances[0].open()); await flush();
    const input = screen.getByRole("textbox", { name: "Message Codex" });
    fireEvent.change(input, { target: { value: "Check this screenshot" } });
    fireEvent.paste(input, { clipboardData: { files: [new File(["image"], "screen.png", { type: "image/png" })] } });
    expect(screen.getByText("Uploading…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
    expect(Socket.instances[0].sent).toHaveLength(0);
    const attachment = { id: "img1.png", name: "screen.png", url: "/api/images/img1.png", filePath: "/tmp/img1.png" };
    await act(async () => complete({ ok: true, json: async () => ({ attachment }) }));
    await flush();
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(JSON.parse(Socket.instances[0].sent[0])).toMatchObject({ data: "Check this screenshot", attachments: ["img1.png"] });
    expect(screen.queryByRole("button", { name: "Remove screen.png" })).toBeNull();
    expect(screen.getByRole("img", { name: "screen.png" })).toBeTruthy();
  });
  it("keeps a failed upload visible and does not send it", async () => {
    vi.stubGlobal("URL", class extends URL { static createObjectURL() { return "blob:test"; } static revokeObjectURL() {} });
    vi.mocked(fetch).mockImplementation(async (url) => String(url).includes("upload-image") ? { ok: false, json: async () => ({ error: "Upload failed. Try again." }) } as Response : ready() as Response);
    render(<SessionChat sessionId="failed-image" directory="/repo" statusLabel="Ready" statusColor="green" agentId="codex" agentName="Codex" agentColor="blue" />);
    act(() => Socket.instances[0].open()); await flush();
    fireEvent.change(screen.getByLabelText("Choose files"), { target: { files: [new File(["x"], "one.png", { type: "image/png" })] } });
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Upload failed");
    expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Remove one.png" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("matches identical text only when its images match", () => {
    const attachment = { id: "a", name: "a", url: "/a", filePath: "/a" };
    const pending = [{ id: "pending", role: "user" as const, text: "Look", attachments: [attachment], existingUserIds: [] }];
    expect(reconcilePending(pending, [{ id: "other", role: "user", text: "Look" }])).toHaveLength(1);
    expect(reconcilePending(pending, [{ id: "new", role: "user", text: "Look", attachments: [attachment] }])).toHaveLength(0);
  });
});

it("keeps the conversation when an unchanged transcript returns 304", async () => {
  vi.mocked(fetch).mockResolvedValue({ ...ready([{ id: "one", role: "assistant", text: "Saved answer" }]), headers: new Headers({ ETag: '"version-1"' }) } as Response);
  const { result } = renderHook(() => useChatTransport("cached"));
  await flush();
  vi.mocked(fetch).mockResolvedValue({ ok: false, status: 304 } as Response);
  await act(async () => vi.advanceTimersByTime(1400));
  expect(result.current.state).toBe("ready");
  expect(result.current.messages[0].text).toBe("Saved answer");
  expect(vi.mocked(fetch).mock.calls.at(-1)?.[1]?.headers).toEqual({ "If-None-Match": '"version-1"' });
});

it.each([['claude', 'Claude Code'], ['codex', 'Codex']])('uses the same composer and keyboard behavior for %s', async (agentId, agentName) => {
  render(<SessionChat sessionId={`parity-${agentId}`} directory="/project" statusLabel="Ready" statusColor="green" agentId={agentId} agentName={agentName} agentColor="blue" autoFocus />);
  await flush();
  act(() => Socket.instances.at(-1)!.open());
  const input = screen.getByRole('textbox', { name: `Message ${agentName}` });
  expect(document.activeElement).toBe(input);
  expect(screen.getByRole('heading', { name: 'What would you like to build?' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Attach files' })).toBeTruthy();
  fireEvent.change(input, { target: { value: 'Hello from Pane' } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', metaKey: true });
  expect(Socket.instances.at(-1)!.sent.filter(value => JSON.parse(value).type === 'chat-input')).toHaveLength(0);
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(Socket.instances.at(-1)!.sent.filter(value => JSON.parse(value).type === 'chat-input')).toHaveLength(1);
});

it("blocks a ready transcript while the agent shows a login screen", async () => {
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: "ready", messages: [], control: { phase: "attention", title: "Sign in to continue", detail: "Open the agent to finish signing in.", canSend: false, canResume: false, canStop: false } }) } as Response);
  render(<SessionChat sessionId="login" directory="/repo" statusLabel="Ready" statusColor="green" agentId="claude" agentName="Claude" agentColor="blue" />);
  act(() => Socket.instances[0].open()); await flush();
  fireEvent.change(screen.getByRole("textbox", { name: "Message Claude" }), { target: { value: "Saved draft" } });
  expect(screen.getByText("Sign in to continue", { selector: "strong" })).toBeTruthy();
  expect((screen.getByRole("button", { name: "Send message" }) as HTMLButtonElement).disabled).toBe(true);
  expect(Socket.instances[0].sent).toHaveLength(0);
});
it("shows a stopped chat as one card with its resume button, in place of the composer", async () => {
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: "ready", messages: [], control: { phase: "offline", title: "Session offline", detail: "Your chat is saved. Resume to keep going.", canSend: false, canResume: true, canStop: false } }) } as Response);
  render(<SessionChat sessionId="stopped" directory="/repo" statusLabel="Offline" statusColor="grey" agentId="claude" agentName="Claude" agentColor="blue" />);
  act(() => Socket.instances[0].open()); await flush();
  expect(screen.getAllByText("Your chat is saved. Resume to keep going.")).toHaveLength(1);
  expect(screen.queryByRole("heading", { name: "What would you like to build?" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "Message Claude" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Resume chat" })); await flush();
  expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url) === "/api/sessions/stopped/restart" && init?.method === "POST")).toBe(true);
});
it("sends the first message written on Home once the new agent is connected and ready", async () => {
  const control = (phase: string) => ({ ok: true, json: async () => ({ state: phase === "starting" ? "connecting" : "ready", messages: [], control: { phase, title: phase, detail: "", canSend: phase === "ready", canResume: false, canStop: false } }) }) as Response;
  sessionStorage.setItem("openui-chat-draft:from-home", "Fix the login redirect");
  sessionStorage.setItem("openui-chat-send:from-home", "1");
  // The agent answers "ready" before the chat's own connection is open: the message still waits.
  vi.mocked(fetch).mockResolvedValue(control("ready"));
  render(<SessionChat sessionId="from-home" directory="/repo" statusLabel="Ready" statusColor="green" agentId="claude" agentName="Claude" agentColor="blue" />);
  await flush();
  expect(sessionStorage.getItem("openui-chat-send:from-home")).toBeNull();
  expect(Socket.instances[0].sent.filter(value => JSON.parse(value).type === "chat-input")).toHaveLength(0);
  act(() => Socket.instances[0].open()); await flush();
  const inputs = Socket.instances[0].sent.map(value => JSON.parse(value)).filter(value => value.type === "chat-input");
  expect(inputs).toHaveLength(1);
  expect(inputs[0].data).toBe("Fix the login redirect");
});
it("choosing a command preserves an existing draft and does not send anything", async () => {
  render(<SessionChat sessionId="commands" directory="/repo" statusLabel="Ready" statusColor="green" agentId="codex" agentName="Codex" agentColor="blue" />);
  act(() => Socket.instances[0].open()); await flush();
  const input = screen.getByRole("textbox", { name: "Message Codex" });
  fireEvent.change(input, { target: { value: "My unfinished idea" } });
  fireEvent.click(screen.getByRole("button", { name: "Chat tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Commands /" }));
  fireEvent.click(screen.getByRole("button", { name: "/model Model & effort" }));
  expect((input as HTMLTextAreaElement).value).toBe("My unfinished idea");
  expect(Socket.instances[0].sent).toHaveLength(0);
  fireEvent.change(input, { target: { value: "/mo" } });
  fireEvent.click(screen.getByRole("button", { name: "/model Model & effort" }));
  expect((input as HTMLTextAreaElement).value).toBe("/model ");
});

it("recognizes custom, namespaced and hyphenated commands without mistaking file paths for commands", () => {
  for (const text of ["/", "/status", "/code-review high 123", "/plugin:my-skill task", "/foo.bar", " /custom_job arg "]) expect(isNativeMenuCommand(text)).toBe(true);
  for (const text of ["/Users/ash/file.md", "https://example.com", "Please run /status", "//comment"]) expect(isNativeMenuCommand(text)).toBe(false);
});

it("completes slash commands with Tab and arrows without sending; Escape dismisses suggestions", async () => {
  render(<SessionChat {...props} sessionId="keyboard-commands" />);
  await flush(); act(() => Socket.instances[0].open());
  const input = screen.getByRole("textbox", { name: "Message Codex" });
  fireEvent.change(input, { target: { value: "/mo" } });
  fireEvent.keyDown(input, { key: "Tab" });
  expect((input as HTMLTextAreaElement).value).toBe("/model ");
  expect(Socket.instances[0].sent).toHaveLength(0);
  fireEvent.change(input, { target: { value: "/" } });
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect((input as HTMLTextAreaElement).value).toBe("/model ");
  expect(Socket.instances[0].sent).toHaveLength(0);
  fireEvent.change(input, { target: { value: "/st" } });
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.queryByLabelText("Agent commands")).toBeNull();
});

it("keeps a rejected command draft and opens real command controls only after acceptance", async () => {
  render(<SessionChat {...props} sessionId="command-result" />);
  await flush(); const socket = Socket.instances[0]; act(() => socket.open());
  const input = screen.getByRole("textbox", { name: "Message Codex" });
  fireEvent.change(input, { target: { value: "/my-plugin:review --help" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect((input as HTMLTextAreaElement).value).toBe("/my-plugin:review --help");
  expect(screen.queryByRole("dialog")).toBeNull();
  act(() => socket.receive({ type: "chat-input-error", requestId: JSON.parse(socket.sent[0]).requestId, message: "Sign in first" }));
  expect((input as HTMLTextAreaElement).value).toBe("/my-plugin:review --help");
  expect(screen.getByRole("alert").textContent).toContain("Sign in first");
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  act(() => socket.receive({ type: "chat-input-accepted", requestId: JSON.parse(socket.sent[1]).requestId }));
  expect((input as HTMLTextAreaElement).value).toBe("");
  expect(screen.getByRole("region", { name: "Codex commands" })).toBeTruthy();
  expect(screen.queryByTestId("live-command-terminal")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
  expect(screen.getByTestId("live-command-terminal").textContent).toBe("command-result");
  expect(screen.queryByText("Sent · syncing…")).toBeNull();
  fireEvent.click(screen.getAllByRole("button", { name: "Hide question or command" })[0]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(socket.sent).toHaveLength(2); // Closing never approves or cancels a CLI choice.
});

it("opens the full installed command list without replacing an unfinished chat draft", async () => {
  render(<SessionChat {...props} sessionId="all-commands" />);
  await flush(); const socket = Socket.instances[0]; act(() => socket.open());
  const input = screen.getByRole("textbox", { name: "Message Codex" });
  fireEvent.change(input, { target: { value: "Keep this draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Chat tools" }));
  fireEvent.click(screen.getByRole("button", { name: "Commands /" }));
  fireEvent.click(screen.getByRole("button", { name: "Browse all commands & skills" }));
  expect(JSON.parse(socket.sent[0]).data).toBe("/");
  act(() => socket.receive({ type: "chat-input-accepted", requestId: JSON.parse(socket.sent[0]).requestId }));
  expect((input as HTMLTextAreaElement).value).toBe("Keep this draft");
  expect(screen.getByRole("region", { name: "Codex commands" })).toBeTruthy();
});

it("reloads the full chat after startup interrupts an ETag snapshot", async () => {
  let phase = "ready";
  vi.mocked(fetch).mockImplementation(async (_url, options) => {
    const conditional = (options?.headers as Record<string, string>)?.["If-None-Match"];
    if (phase === "connecting") return { ok: true, json: async () => ({ state: phase, messages: [], control: { phase: "attention", canSend: false } }) } as Response;
    if (conditional) return { status: 304, ok: false } as Response;
    return { ok: true, headers: new Headers({ ETag: '"same-chat"' }), json: async () => ({ state: "ready", messages: [], control: { phase: "ready", canSend: true } }) } as Response;
  });
  const { result } = renderHook(() => useChatTransport("resume-cache"));
  await flush();
  expect(result.current.state).toBe("ready");
  phase = "connecting";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(result.current.state).toBe("connecting");
  phase = "ready";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(result.current.state).toBe("ready");
  expect(result.current.control?.canSend).toBe(true);
});

it("does not leave native menu commands waiting for a transcript message", async () => {
  const { result } = renderHook(() => useChatTransport("menu-command"));
  await flush(); act(() => Socket.instances[0].open());
  act(() => { expect(result.current.send("/model")).toBe(true); });
  const requestId = JSON.parse(Socket.instances[0].sent[0]).requestId;
  act(() => Socket.instances[0].receive({ type: "chat-input-accepted", requestId }));
  expect(result.current.sending).toBe(false);
  expect(result.current.pending).toHaveLength(0);
});

it("opens the model picker without sending or replacing the unfinished draft", async () => {
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: "ready", messages: [
    { id: "startup", role: "system", startup: { model: "gpt-test", permissionMode: "on-request", notices: [] } },
  ], control: { phase: "ready", canSend: true, canStop: false } }) } as Response);
  render(<SessionChat {...props} sessionId="model-control" />);
  act(() => Socket.instances[0].open()); await flush();
  const input = screen.getByRole("textbox", { name: "Message Codex" });
  fireEvent.change(input, { target: { value: "My unfinished idea" } });
  fireEvent.click(screen.getByRole("button", { name: "Model & effort: GPT-test" }));
  expect((input as HTMLTextAreaElement).value).toBe("My unfinished idea");
  expect(Socket.instances[0].sent).toHaveLength(0);
  expect(screen.getByRole("tab", { name: "Claude" })).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Codex" })).toBeTruthy();
  expect(screen.queryByText("Sent · syncing…")).toBeNull();
});
it("puts Stop in the send position and keeps a waiting draft when stopping", async () => {
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: "ready", messages: [], working: true, control: { phase: "working", canSend: false, canStop: true } }) } as Response);
  render(<SessionChat {...props} sessionId="stop-control" />);
  act(() => Socket.instances[0].open()); await flush();
  const input = screen.getByRole("textbox", { name: "Message Codex" });
  fireEvent.change(input, { target: { value: "My next question" } });
  fireEvent.click(screen.getByRole("button", { name: "Stop response" })); await flush();
  expect(fetch).toHaveBeenCalledWith("/api/sessions/stop-control/stop", { method: "POST" });
  expect((input as HTMLTextAreaElement).value).toBe("My next question");
  expect(Socket.instances[0].sent).toHaveLength(0);
});

it("keeps model choices inside chat and sends a versioned choice", async () => {
  const menu = { version: "model-v1", kind: "model", title: "Select Model and Effort", options: [
    { id: "1", label: "GPT-6.1-Sol", description: "Latest model.", selected: false },
    { id: "2", label: "GPT-6-Astra (current)", description: "Frontier model.", selected: true },
  ] };
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: "ready", messages: [], commands: [], control: { phase: "attention", canSend: false, menu } }) } as Response);
  useStore.setState({ workspaceViews: { "model-test": "chat" } });
  localStorage.setItem("openui-chat-draft:model-test", "Keep my thought");
  render(<SessionChat {...props} sessionId="model-test" />); await flush();
  const input = screen.getByLabelText("Message Codex");
  expect(screen.getByRole("region", { name: "Codex question" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "GPT-6-Astra Frontier model." }));
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => init?.method !== "POST")).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Submit" })); await flush();
  expect(fetch).toHaveBeenCalledWith("/api/sessions/model-test/menu", expect.objectContaining({ body: JSON.stringify({ version: "model-v1", optionId: "2" }) }));
  expect(useStore.getState().workspaceViews["model-test"]).toBe("chat");
  expect((input as HTMLTextAreaElement).value).toBe("Keep my thought");
  expect(screen.queryByRole("button", { name: "Open agent" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name:"Hide question or command" }));
  await act(async () => { await vi.advanceTimersByTimeAsync(900); });
  expect(screen.queryByRole("region", { name:"Codex question" })).toBeNull();
  expect((screen.getByRole("textbox", { name:"Message Codex" }) as HTMLTextAreaElement).value).toBe("Keep my thought");
});
it("restores a draft after the browser session ends", async () => {
  const first = render(<SessionChat {...props} sessionId="saved-across-restart" />); await flush();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Keep this after restart" } });
  first.unmount(); sessionStorage.clear();
  render(<SessionChat {...props} sessionId="saved-across-restart" />); await flush();
  expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("Keep this after restart");
});
it("starts sign-in from the sign-in button while keeping the user's chat draft", async () => {
 vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => ({ state: 'ready', messages: [], control: { phase: 'attention', title: 'Sign in to continue', detail: 'Login expired', canSend: true, canStop: false, canResume: false } }) } as Response);
 render(<SessionChat {...props} sessionId="login-button" />);
 await flush(); const socket = Socket.instances[0]; act(() => socket.open());
 const input = screen.getByRole('textbox', { name: 'Message Codex' });
 fireEvent.change(input, { target: { value: 'Keep my idea' } });
 fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
 expect(JSON.parse(socket.sent[0]).data).toBe('/login');
 expect((input as HTMLTextAreaElement).value).toBe('Keep my idea');
 expect(screen.queryByRole('dialog')).toBeNull();
 act(() => socket.receive({ type: 'chat-input-accepted', requestId: JSON.parse(socket.sent[0]).requestId }));
 expect(screen.getByRole('region', { name: 'Codex commands' })).toBeTruthy();
 expect(screen.queryByTestId('live-command-terminal')).toBeNull();
});

it('keeps a generic attention screen from taking over the chat composer', async () => {
 vi.mocked(fetch).mockResolvedValue({ ok:true, json:async () => ({ state:'ready', messages:[{id:'answer',role:'assistant',text:'Saved reply'}], control:{phase:'attention',title:'The agent needs attention',detail:'Open details to see what is waiting. Your draft is saved.',canSend:false,canStop:false,canResume:false} }) } as Response);
 localStorage.setItem('openui-chat-draft:unknown-screen','Keep my next idea');
 render(<SessionChat {...props} sessionId="unknown-screen" />); await flush();
 expect(screen.queryByRole('region', {name:'Codex commands'})).toBeNull();
 expect(screen.getByText('Saved reply')).toBeTruthy();
 expect((screen.getByRole('textbox', {name:'Message Codex'}) as HTMLTextAreaElement).value).toBe('Keep my next idea');
 expect(screen.getByRole('button', {name:'Open details'})).toBeTruthy();
 expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
});

it("a message written while the agent starts sends itself once the agent is ready", async () => {
  const control = (phase: string, canSend: boolean) => ({ ok: true, json: async () => ({ state: phase === "starting" ? "connecting" : "ready", available: canSend, messages: [], control: { phase, title: phase === "starting" ? "Starting the agent…" : "Ready", detail: "", canSend, canResume: false, canStop: false } }) }) as Response;
  vi.mocked(fetch).mockResolvedValue(control("starting", false));
  render(<SessionChat sessionId="starting" directory="/repo" statusLabel="Creating…" statusColor="blue" agentId="claude" agentName="Claude" agentColor="blue" />);
  act(() => Socket.instances[0].open()); await flush();
  const input = screen.getByRole("textbox", { name: "Message Claude" });
  fireEvent.change(input, { target: { value: "Fix the login bug" } });
  fireEvent.keyDown(input, { key: "Enter" });
  // Nothing is typed into a half-started agent; the words stay in the composer.
  expect(Socket.instances[0].sent.filter(value => JSON.parse(value).type === "chat-input")).toHaveLength(0);
  expect((input as HTMLTextAreaElement).value).toBe("Fix the login bug");
  expect(screen.getByText(/sends as soon as it is ready/)).toBeTruthy();
  vi.mocked(fetch).mockResolvedValue(control("ready", true));
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); }); await flush();
  const sent = Socket.instances[0].sent.map(value => JSON.parse(value)).filter(message => message.type === "chat-input");
  expect(sent).toHaveLength(1);
  expect(sent[0].data).toBe("Fix the login bug");
  expect((input as HTMLTextAreaElement).value).toBe("");
});

it("a waiting message is not sent into a login or question that appears instead", async () => {
  const response = (control: object, state = "ready") => ({ ok: true, json: async () => ({ state, messages: [], control: { detail: "", canResume: false, canStop: false, ...control } }) }) as Response;
  vi.mocked(fetch).mockResolvedValue(response({ phase: "starting", title: "Starting the agent…", canSend: false }, "connecting"));
  render(<SessionChat sessionId="trust" directory="/repo" statusLabel="Creating…" statusColor="blue" agentId="claude" agentName="Claude" agentColor="blue" />);
  act(() => Socket.instances[0].open()); await flush();
  const input = screen.getByRole("textbox", { name: "Message Claude" });
  fireEvent.change(input, { target: { value: "Ship it" } });
  fireEvent.keyDown(input, { key: "Enter" });
  vi.mocked(fetch).mockResolvedValue(response({ phase: "attention", title: "The agent needs your choice", canSend: false }));
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); }); await flush();
  vi.mocked(fetch).mockResolvedValue(response({ phase: "ready", title: "Ready", canSend: true }));
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); }); await flush();
  expect(Socket.instances[0].sent.filter(value => JSON.parse(value).type === "chat-input")).toHaveLength(0);
  expect((input as HTMLTextAreaElement).value).toBe("Ship it");
});
