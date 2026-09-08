import React from "react";
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MarkdownPane } from "../src/components/MarkdownPane";
vi.mock("../src/components/HighlightedMarkdown", () => ({ HighlightedMarkdown: ({ text }: { text: string }) => <div>{text}</div> }));
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("shows later saved file edits without another open or reload click", async () => {
  vi.useFakeTimers(); let content = "Ash first draft";
  const fetch = vi.fn(async () => ({ json: async () => ({ path: "/kept/plan.md", name: "plan.md", size: content.length, modified: 1, content }) }));
  vi.stubGlobal("fetch", fetch);
  const view = render(<MarkdownPane path="/kept/plan.md" onClose={vi.fn()} />);
  await act(async () => {}); expect(screen.getByText("Ash first draft")).toBeTruthy();
  content = "Mahit continued here";
  await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
  expect(screen.getByText("Mahit continued here")).toBeTruthy();
  expect(screen.queryByText("Ash first draft")).toBeNull();
  view.unmount(); const calls = fetch.mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  expect(fetch).toHaveBeenCalledTimes(calls);
});
