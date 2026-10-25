import { it, expect, vi } from "vitest";
import { fitVisibleTerminal } from "../src/utils/terminalViewport";
it("keeps the agent viewport when chat hides the terminal and fits when shown again", () => {
  const pane = document.createElement("div");
  let visible = true;
  pane.getBoundingClientRect = () => ({ width: visible ? 800 : 0, height: visible ? 400 : 0 }) as DOMRect;
  const addon = { fit: vi.fn() };
  expect(fitVisibleTerminal(pane, addon)).toBe(true);
  visible = false;
  expect(fitVisibleTerminal(pane, addon)).toBe(false);
  expect(addon.fit).toHaveBeenCalledTimes(1);
  visible = true;
  expect(fitVisibleTerminal(pane, addon)).toBe(true);
  expect(addon.fit).toHaveBeenCalledTimes(2);
});
