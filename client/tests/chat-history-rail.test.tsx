import React, { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatHistoryRail } from "../src/components/chat/ChatHistoryRail";
import type { ConversationTurn } from "../src/components/chat/WorkTurn";

let resize: (() => void)[];
const turns: ConversationTurn[] = Array.from({ length: 5 }, (_, i) => ({ id: `turn-${i}`, user: { id: `u-${i}`, role: "user", text: `Question ${i + 1}` }, messages: [] }));
function Harness({ onNavigate }: { onNavigate: () => void }) {
  const scroll = useRef<HTMLDivElement>(null), content = useRef<HTMLElement>(null);
  return <><div data-testid="scroll" ref={scroll}><article ref={content}>{turns.map(turn => <div key={turn.id} data-chat-turn={turn.id}>{turn.user?.text}</div>)}</article></div>
    <ChatHistoryRail turns={turns} scrollRef={scroll} contentRef={content} onNavigate={onNavigate} /></>;
}
beforeEach(() => {
  resize = []; vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resize.push(callback); } observe() {} disconnect() {} });
  vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 16));
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(2000);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const index = this.dataset.chatTurn?.split("-")[1];
    const top = index === undefined ? 50 : 50 + Number(index) * 400 - (screen.getByTestId("scroll").scrollTop || 0);
    return { top, bottom: top + 400, left: 0, right: 800, width: 800, height: 400, x: 0, y: top, toJSON() {} };
  });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it("jumps to a real turn, keeps the reader there on resize, and supports keyboard movement", () => {
  const inspect = vi.fn(); render(<Harness onNavigate={inspect} />);
  const third = screen.getByRole("button", { name: "Go to message 3: Question 3" });
  fireEvent.click(third);
  expect(screen.getByTestId("scroll").scrollTop).toBe(776);
  expect(third.getAttribute("aria-current")).toBe("location");
  expect(inspect).toHaveBeenCalledTimes(1);
  act(() => resize.forEach(callback => callback()));
  expect(screen.getByTestId("scroll").scrollTop).toBe(776);
  expect(inspect).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(third, { key: "ArrowUp" });
  expect(screen.getByTestId("scroll").scrollTop).toBe(376);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Go to message 2: Question 2" }));
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  expect(screen.getByTestId("scroll").scrollTop).toBe(0);
});
it("updates the current mark from scrolling without moving the chat or sending an action", () => {
  const inspect = vi.fn(); render(<Harness onNavigate={inspect} />);
  const scroll = screen.getByTestId("scroll"); scroll.scrollTop = 1200;
  fireEvent.scroll(scroll); act(() => { vi.advanceTimersByTime(16); });
  expect(screen.getByRole("button", { name: "Go to message 4: Question 4" }).getAttribute("aria-current")).toBe("location");
  expect(scroll.scrollTop).toBe(1200); expect(inspect).not.toHaveBeenCalled();
  scroll.scrollTop = 1600; fireEvent.scroll(scroll); act(() => { vi.advanceTimersByTime(16); });
  expect(screen.getByRole("button", { name: "Go to message 5: Question 5" }).tabIndex).toBe(0);
  expect(screen.getAllByRole("button").filter(button => button.tabIndex === 0)).toHaveLength(1);
});
