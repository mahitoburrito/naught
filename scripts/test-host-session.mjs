// Pane opened from inside another agent's session must not hand that
// session's settings to the agents it starts.
// Run: npm run build:electron && node --test scripts/test-host-session.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { leaveHostSession } from "../dist/electron/server/services/hostSession.js";

test("an outer agent session's settings are dropped, and nothing else", () => {
  const env = {
    PATH: "/usr/bin", HOME: "/Users/someone", SHELL: "/bin/zsh", ANTHROPIC_API_KEY: "kept", OPENUI_PORT: "6968", GEMINI_API_KEY: "kept",
    CLAUDECODE: "1", CLAUDE_CODE_CHILD_SESSION: "1", CLAUDE_CODE_ENTRYPOINT: "sdk", CLAUDE_CODE_SESSION_ID: "abc", CLAUDE_CODE_MESSAGING_TOKEN: "secret",
    CLAUDE_EFFORT: "xhigh", CLAUDE_AGENT_SDK_VERSION: "1", MCP_CONNECTION_NONBLOCKING: "1", ANTHROPIC_BASE_URL: "http://127.0.0.1:1",
  };
  assert.deepEqual(leaveHostSession(env), ["ANTHROPIC_BASE_URL", "CLAUDECODE", "CLAUDE_AGENT_SDK_VERSION", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_SESSION_ID", "CLAUDE_EFFORT", "MCP_CONNECTION_NONBLOCKING"]);
  assert.deepEqual(env, { PATH: "/usr/bin", HOME: "/Users/someone", SHELL: "/bin/zsh", ANTHROPIC_API_KEY: "kept", OPENUI_PORT: "6968", GEMINI_API_KEY: "kept" });
  assert.deepEqual(leaveHostSession(env), [], "a second look finds nothing to do");
});

test("opened the normal way, a person's own settings are left alone", () => {
  const env = { PATH: "/usr/bin", CLAUDE_CODE_USE_BEDROCK: "1", CLAUDE_CODE_MAX_OUTPUT_TOKENS: "8000", ANTHROPIC_BASE_URL: "https://proxy.example", MCP_TIMEOUT: "30000" };
  const before = { ...env };
  assert.deepEqual(leaveHostSession(env), []);
  assert.deepEqual(env, before);
});
