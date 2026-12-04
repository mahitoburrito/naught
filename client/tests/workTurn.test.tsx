import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { WorkTurn, conversationTurns, workParts } from "../src/components/chat/WorkTurn";
import type { ChatMessage } from "../src/components/chat/chatModel";
vi.mock("../src/components/HighlightedMarkdown", () => ({ HighlightedMarkdown: ({ text }: { text: string }) => <div>{text}</div> }));
afterEach(() => { cleanup(); vi.useRealTimers(); });
const metadata = { id: "turn-a", startedAt: "2026-10-25T10:00:00Z", status: "complete" as const, durationMs: 65000 };
const messages: ChatMessage[] = [
  { id: "u", role: "user", text: "Read the file", turn: metadata },
  { id: "c", role: "assistant", text: "Reading it now", phase: "commentary", turn: metadata },
  { id: "t", role: "tool", toolName: "Read", toolInput: "sample.txt", toolOutput: "Lavender", toolStatus: "complete", turn: metadata },
  { id: "f", role: "assistant", text: "Lavender", phase: "final", turn: metadata },
];
const renderMessage = (message: ChatMessage) => <p>{message.text}</p>;
it("collapses progress and tools together without hiding the answer", () => {
  const inspect = vi.fn();
  const turn = conversationTurns(messages)[0];
  const { rerender } = render(<WorkTurn turn={turn} active={false} onOpenLink={vi.fn()} onInspect={inspect} renderMessage={renderMessage} />);
  expect(screen.getByText("Lavender")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Read complete/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Worked for 1m 5s" }));
  expect(inspect).toHaveBeenCalled();
  const work = screen.getByRole("region", { name: "Agent work" });
  expect(within(work).getByRole("button", { name: /Read/ })).toBeTruthy();
  fireEvent.click(within(work).getByRole("button", { name: /Read/ }));
  expect(screen.getByRole("tabpanel").textContent).toContain("Lavender");
  rerender(<WorkTurn turn={{ ...turn, messages: [...turn.messages] }} active={false} onOpenLink={vi.fn()} onInspect={inspect} renderMessage={renderMessage} />);
  expect(screen.getByRole("button", { name: "Worked for 1m 5s" }).getAttribute("aria-expanded")).toBe("true");
});
it("ticks only while working and uses the recorded duration when finished", () => {
  vi.useFakeTimers(); vi.setSystemTime(new Date("2026-10-25T10:00:10Z"));
  const activeMessages = messages.slice(0, 3).map(m => ({ ...m, turn: { ...metadata, durationMs: undefined, status: "working" as const } }));
  const { rerender } = render(<WorkTurn turn={conversationTurns(activeMessages)[0]} active onOpenLink={vi.fn()} onInspect={vi.fn()} renderMessage={renderMessage} />);
  expect(screen.getByRole("button", { name: "Working for 10s" })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(2000); });
  expect(screen.getByRole("button", { name: "Working for 12s" })).toBeTruthy();
  rerender(<WorkTurn turn={conversationTurns(messages)[0]} active onOpenLink={vi.fn()} onInspect={vi.fn()} renderMessage={renderMessage} />);
  expect(screen.getByRole("button", { name: "Worked for 1m 5s" })).toBeTruthy();
  act(() => { vi.advanceTimersByTime(10000); });
  expect(screen.getByRole("button", { name: "Worked for 1m 5s" })).toBeTruthy();
});
it("shows each step while the agent works, and keeps a failed step in view afterwards", () => {
  const working = messages.slice(0, 3).map(m => ({ ...m, turn: { ...metadata, durationMs: undefined, status: "working" as const } }));
  const { unmount } = render(<WorkTurn turn={conversationTurns(working)[0]} active onOpenLink={vi.fn()} onInspect={vi.fn()} renderMessage={renderMessage} />);
  // No click needed: the steps are on screen with a line saying what is running.
  const live = screen.getByRole("region", { name: "Agent work" });
  expect(within(live).getByRole("button", { name: /^Working/ }).getAttribute("aria-expanded")).toBe("true");
  expect(within(live).getByRole("button", { name: /Read/ })).toBeTruthy();
  expect(within(live).getByRole("status")).toBeTruthy();
  // Someone who folds it away keeps it folded.
  fireEvent.click(within(live).getByRole("button", { name: /^Working/ }));
  expect(within(live).getByRole("button", { name: /^Working/ }).getAttribute("aria-expanded")).toBe("false");
  unmount();
  const failed = messages.map(m => m.role === "tool" ? { ...m, toolStatus: "error" as const } : m);
  render(<WorkTurn turn={conversationTurns(failed)[0]} active={false} onOpenLink={vi.fn()} onInspect={vi.fn()} renderMessage={renderMessage} />);
  const done = screen.getByRole("region", { name: "Agent work" });
  expect(within(done).getByText("1 failed")).toBeTruthy();
  expect(within(done).getByRole("button", { name: /Worked for/ }).getAttribute("aria-expanded")).toBe("true");
  expect(within(done).getByRole("button", { name: /Read/ })).toBeTruthy();
});
it("shows a long turn's latest steps and any failure, and never calls a finished turn's step Running", () => {
  const tool = (index: number, extra: Partial<ChatMessage> = {}): ChatMessage => ({ id: `t${index}`, role: "tool", toolName: "Bash", toolSummary: `Step ${index}`, toolStatus: "complete", turn: metadata, ...extra });
  const long = [messages[0], ...Array.from({ length: 20 }, (_, index) => tool(index, index === 3 ? { toolStatus: "error" } : index === 19 ? { toolStatus: "running" } : {}))];
  render(<WorkTurn turn={conversationTurns(long)[0]} active={false} onOpenLink={vi.fn()} onInspect={vi.fn()} renderMessage={renderMessage} />);
  const work = screen.getByRole("region", { name: "Agent work" });
  const steps = () => within(work).getAllByRole("button").map(button => button.textContent || "").filter(text => text.includes("Step "));
  // The failed step from early on stays in view with the six most recent.
  expect(steps().map(text => text.match(/Step \d+/)![0])).toEqual(["Step 3", "Step 14", "Step 15", "Step 16", "Step 17", "Step 18", "Step 19"]);
  // The turn is over, so its last step was cut short: it is not still running.
  expect(steps().at(-1)).toContain("Stopped");
  expect(within(work).queryByText("Running")).toBeNull();
  fireEvent.click(within(work).getByRole("button", { name: "Show 13 earlier steps" }));
  expect(steps()).toHaveLength(20);
});
it("keeps old transcripts readable without inventing a duration", () => {
  const old = messages.map(({ turn, phase, ...message }) => message);
  const parts = workParts(old.slice(1), false);
  expect(parts.work.map(m => m.id)).toEqual(["c", "t"]);
  expect(parts.answers.map(m => m.id)).toEqual(["f"]);
  render(<WorkTurn turn={conversationTurns(old)[0]} active={false} onOpenLink={vi.fn()} onInspect={vi.fn()} renderMessage={renderMessage} />);
  expect(screen.getByRole("button", { name: "Work details" })).toBeTruthy();
});
it("splits automatic turns even when there is no new user prompt", () => {
  const turns = conversationTurns([...messages, { id: "next", role: "assistant", text: "Continuing", phase: "commentary", turn: { id: "turn-b", status: "working" } }]);
  expect(turns).toHaveLength(2);
  expect(turns[1].messages.map(m => m.id)).toEqual(["next"]);
});
