// Unit tests for the session/chat title generator. Pure-function coverage
// always runs; the live provider chain (Gemini -> claude CLI) only runs with
// OPENUI_TEST_LIVE_TITLES=1 so the suite stays fast and offline by default.
//
// Usage: npm run build:electron && node scripts/test-title-generator.mjs

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const generator = require("../dist/electron/server/services/titleGenerator.js");

const {
  fallbackSessionTitle,
  fallbackSessionTitleFromHistory,
  slashCommandSessionTitle,
  generateSessionTitle,
  isClaudeTitleAvailable,
  loadTitleGenerationConfig,
} = generator;

let failures = 0;

function check(condition, label, detail) {
  if (condition) {
    console.log(`  ok  ${label}`);
  } else {
    failures += 1;
    console.error(`FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function wordCount(title) {
  return title.split(/\s+/).filter(Boolean).length;
}

// ---- slash-command sessions get deterministic intent titles ----
check(
  slashCommandSessionTitle(["/model", "/model claude-fable-5"]) === "Model Selection",
  "all-command session titles by intent, never raw args",
  JSON.stringify(slashCommandSessionTitle(["/model", "/model claude-fable-5"])),
);
check(
  slashCommandSessionTitle(["/model", "fix the login page"]) === null,
  "mixed command + work sessions fall through to work prompts",
);
check(
  slashCommandSessionTitle([]) === null,
  "empty history yields no command title",
);

// ---- single-prompt fallback ----
check(
  fallbackSessionTitle("") === "Untitled session",
  "empty prompt falls back to Untitled session",
);
const politeTitle = fallbackSessionTitle("please can you fix the Stripe webhook retries");
check(
  !/^please/i.test(politeTitle) && /stripe/i.test(politeTitle),
  "courtesy prefixes are stripped, content kept",
  JSON.stringify(politeTitle),
);
const routedTitle = fallbackSessionTitle("use codex to refactor the billing module");
check(
  !/codex/i.test(routedTitle),
  "agent-routing phrasing is dropped from titles",
  JSON.stringify(routedTitle),
);

// ---- multi-prompt history fallback ----
const historyTitle = fallbackSessionTitleFromHistory("latest", [
  "add retry logic to the stripe webhook handler",
  "the webhook still double-charges on retry",
  "write a regression test for the double charge",
]);
check(
  historyTitle.length > 0 && wordCount(historyTitle) <= 12,
  "history fallback produces a bounded title",
  JSON.stringify(historyTitle),
);
check(
  /stripe|webhook|charge|retry/i.test(historyTitle),
  "history fallback keeps the durable work thread",
  JSON.stringify(historyTitle),
);

// ---- secrets never leak into titles ----
const secretTitle = fallbackSessionTitle(
  "debug auth with api_key=sk-abcdefghijklmnopqrstuvwxyz123456 failing",
);
check(
  !secretTitle.includes("sk-abcdefghijklmnopqrst"),
  "API keys are redacted out of titles",
  JSON.stringify(secretTitle),
);

// ---- config shape ----
const config = loadTitleGenerationConfig();
check(
  typeof config.hasApiKey === "boolean" &&
    typeof config.model === "string" &&
    typeof config.claudeAvailable === "boolean",
  "title config reports gemini and claude availability",
  JSON.stringify(config),
);

// ---- live provider chain (opt-in) ----
if (process.env.OPENUI_TEST_LIVE_TITLES === "1") {
  if (!isClaudeTitleAvailable() && !config.hasApiKey) {
    console.log("  --  live test skipped: no provider available");
  } else {
    const prompt = "fix the stripe checkout spinner bug on the web app";
    const live = await generateSessionTitle({
      prompt,
      promptHistory: [prompt],
      agentName: "Claude Code",
    });
    check(
      live.length > 0 && wordCount(live) <= 12,
      "live title is bounded",
      JSON.stringify(live),
    );
    check(
      live.toLowerCase() !== `fix the stripe checkout spinner bug on the web app`,
      "live title is a real summary, not the prompt echoed back",
      JSON.stringify(live),
    );
  }
} else {
  console.log("  --  live provider test skipped (set OPENUI_TEST_LIVE_TITLES=1 to run)");
}

if (failures > 0) {
  console.error(`\n${failures} title generator test(s) failed`);
  process.exit(1);
}
console.log("\nTitle generator tests passed");
