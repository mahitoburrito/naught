import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ReactFlowProvider } from "@xyflow/react";
import { useStore } from "../src/stores/useStore";
import { NewSessionModal } from "../src/components/NewSessionModal";
import { DEFAULT_GEMINI_MODEL, GEMINI_MODELS, geminiModelFromArgs, withGeminiModel } from "../src/utils/geminiModels";

describe("Gemini model arguments", () => {
  it("reads the model from each flag form", () => {
    expect(geminiModelFromArgs("--model gemini-4-carbon")).toBe("gemini-4-carbon");
    expect(geminiModelFromArgs("--yolo --model=gemini-4-neon")).toBe("gemini-4-neon");
    expect(geminiModelFromArgs("-m 'gemini-4-neon' --yolo")).toBe("gemini-4-neon");
    expect(geminiModelFromArgs("gemini --model gemini-4-carbon")).toBe("gemini-4-carbon");
    expect(geminiModelFromArgs("--yolo")).toBeNull();
    expect(geminiModelFromArgs("--modelx gemini-4-neon")).toBeNull();
  });

  it("sets the model and keeps every other flag", () => {
    expect(withGeminiModel("", "gemini-4-neon")).toBe("--model gemini-4-neon");
    expect(withGeminiModel("--yolo", "gemini-4-carbon")).toBe("--model gemini-4-carbon --yolo");
    expect(withGeminiModel("--yolo --model gemini-4-neon --debug", "gemini-4-carbon")).toBe("--yolo --model gemini-4-carbon --debug");
    expect(withGeminiModel("-m=gemini-4-carbon", "gemini-4-neon")).toBe("--model gemini-4-neon");
  });

  it("offers Neon first and Carbon second", () => {
    expect(GEMINI_MODELS.map(model => model.id)).toEqual(["gemini-4-neon", "gemini-4-carbon"]);
    expect(DEFAULT_GEMINI_MODEL).toBe("gemini-4-neon");
  });
});

const agents = [
  { id: "claude", name: "Claude Code", command: "claude", description: "Anthropic's official CLI for Claude", color: "#D97757", icon: "claude" },
  { id: "codex", name: "Codex", command: "codex", description: "OpenAI's coding agent CLI", color: "#7A9DFF", icon: "codex" },
  { id: "gemini", name: "Gemini", command: "gemini", description: "Google's Gemini CLI", color: "#4796E3", icon: "gemini" },
];
const response = (data: unknown, ok = true) => ({ ok, json: async () => data }) as Response;

describe("new-agent picker with Gemini", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === "/api/sessions" && init?.method === "POST") return response({ sessionId: "gemini-session", cwd: "/tmp/project" });
      return response({});
    });
    vi.stubGlobal("fetch", fetchMock);
    useStore.setState({ agents, nodes: [], sessions: new Map(), launchCwd: "/tmp/project", workspaceViews: {} });
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  const open = () => render(<ReactFlowProvider><NewSessionModal open onClose={() => {}} /></ReactFlowProvider>);
  const argsInput = () => screen.getByPlaceholderText("e.g. --model opus or --resume") as HTMLInputElement;

  it("shows the model pane only for Gemini, starting on Neon", () => {
    open();
    expect(screen.queryByRole("radiogroup", { name: "Gemini model" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Codex:/ }));
    expect(screen.queryByRole("radiogroup", { name: "Gemini model" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Gemini:/ }));
    expect(screen.getByRole("radiogroup", { name: "Gemini model" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Neon/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: /Carbon/ }).getAttribute("aria-checked")).toBe("false");
    expect(argsInput().value).toBe("--model gemini-4-neon");
  });

  it("follows a model typed by hand", () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /^Gemini:/ }));
    fireEvent.change(argsInput(), { target: { value: "--yolo --model gemini-4-carbon" } });
    expect(screen.getByRole("radio", { name: /Carbon/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: /Neon/ }));
    expect(argsInput().value).toBe("--yolo --model gemini-4-neon");
  });

  it("starts Carbon in Terminal", async () => {
    open();
    fireEvent.click(screen.getByRole("button", { name: /^Gemini:/ }));
    fireEvent.click(screen.getByRole("radio", { name: /Carbon/ }));
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Create" })); });
    const post = fetchMock.mock.calls.find(([url, init]) => url === "/api/sessions" && init?.method === "POST");
    expect(post).toBeTruthy();
    const body = JSON.parse(String(post![1]!.body));
    expect(body).toMatchObject({ agentId: "gemini", agentName: "Gemini", command: "gemini --model gemini-4-carbon" });
    await vi.waitFor(() => expect(Object.values(useStore.getState().workspaceViews)).toEqual(["terminal"]));
  });
});
